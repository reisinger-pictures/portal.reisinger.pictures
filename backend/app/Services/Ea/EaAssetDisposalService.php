<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * EAR · Ausscheiden eines Anlageguts mit Stichtag (#348, Owner 2026-12-07).
 *
 * Der Stamm behält die bereits vorhandenen Felder `status`, `disposed_on` und
 * `disposal_proceeds_cents`; es gibt kein eigenes Abgangsmodell und keine
 * Migration. Bis einschließlich Ausscheidungsjahr bleibt der AfA-Plan stehen —
 * das letzte Nutzungsjahr trägt die nach der Halbjahresregel gekürzte AfA und
 * den Restbuchwert danach. Nur *ungebuchte* Folgezeilen entfallen; gebuchte
 * Jahre bleiben byte-identisch. `EaAssetCarryOver` legt für ein ausgeschiedenes
 * Gut ohnehin keine neuen Zeilen mehr an.
 *
 * Buchungen entstehen ausschließlich im Betriebsvermögen: Erlös auf 9060 und
 * Restbuchwert auf 9210. Die fachliche Identität ist `ea_entries.external_id`
 * (pro Brand eindeutig), zusätzlich wird der Stamm in der Transaktion gesperrt;
 * ein Replay erzeugt daher keine zweite Buchung. Eine Nutzungseinlage Scheidet
 * nur aus und bucht nichts.
 *
 * Geldbeträge sind ausschließlich ganze Cent.
 */
final class EaAssetDisposalService
{
    public const EXTERNAL_PREFIX = 'ea_disposal:';

    public const E1A_PROCEEDS = '9060';

    public const E1A_RESIDUAL = '9210';

    public const KIND_PROCEEDS = 'Verkauf Anlagegüter';

    public const KIND_RESIDUAL = 'Restbuchwert verkaufter Anlagegüter';

    public function __construct(
        private readonly EaAssetCreationService $creationService,
        private readonly DepreciationCalculator $calculator = new DepreciationCalculator(new RuleValues),
        private readonly EaMonthLockService $locks = new EaMonthLockService,
    ) {}

    /**
     * @param  array{disposed_on: string, disposal_proceeds_cents?: int|null, reason?: string|null}  $data
     * @return array{asset: EaAsset, entries: list<EaEntry>, already_booked: bool, final_year: int, final_depreciation_cents: int, residual_book_value_cents: int, removed_years: int}
     */
    public function dispose(EaAsset $asset, array $data): array
    {
        $date = Carbon::parse((string) $data['disposed_on']);
        $year = (int) $date->format('Y');
        $proceeds = max(0, (int) ($data['disposal_proceeds_cents'] ?? 0));
        $reason = isset($data['reason']) ? trim((string) $data['reason']) : '';

        try {
            EaYear::assertBookable($year);
        } catch (InvalidArgumentException $exception) {
            throw new InvalidArgumentException($exception->getMessage(), 0, $exception);
        }

        if ($asset->disposed_on !== null) {
            // Replay: der Stichtag bleibt der fachliche Schlüssel. Es wird weder
            // eine zweite Buchung noch ein zweiter Audit-Eintrag geschrieben.
            return $this->replay($asset);
        }

        return DB::transaction(function () use ($asset, $date, $year, $proceeds, $reason): array {
            $locked = EaAsset::forCurrentBrand()
                ->whereKey($asset->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->disposed_on !== null) {
                return $this->replay($locked);
            }

            $month = (int) $date->format('n');
            $finalRow = $locked->years()->where('year', $year)->first();
            // Die gespeicherten AfA-Werte früherer Jahre sind maßgeblich — der
            // Plan kann dort bereits gebucht oder degressiv sein.
            $priorDepreciation = (int) $locked->years()
                ->where('year', '<', $year)
                ->sum('depreciation_cents');
            $opening = max(0, (int) $locked->cost_cents - $priorDepreciation);

            $finalDepreciation = 0;
            if ($finalRow instanceof EaAssetYear && ! $this->isBooked($finalRow)) {
                $finalDepreciation = min(
                    $this->calculator->finalYearDepreciationCents((int) $finalRow->depreciation_cents, $month),
                    $opening,
                );
                $residual = max(0, $opening - $finalDepreciation);
                $this->shortenFinalYear($locked, $finalRow, $finalDepreciation, $residual);
            } else {
                $residual = $finalRow instanceof EaAssetYear
                    ? max(0, (int) $finalRow->book_value_cents)
                    : $opening;
            }

            $removedYears = (int) $locked->years()
                ->where('year', '>', $year)
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked')
                ->delete();

            $locked->forceFill([
                'status' => 'disposed',
                'disposed_on' => $date->toDateString(),
                'disposal_proceeds_cents' => $proceeds,
            ])->save();

            $entries = [];
            if ($locked->resolvedScope() === 'business') {
                $entries = $this->bookBusiness($locked, $date, $year, $proceeds, $residual, $reason);
            }

            EaAuditLog::create([
                'brand' => $locked->brand,
                'user_id' => auth('api')->id(),
                'action' => 'disposed',
                'subject_type' => 'ea_asset',
                'subject_id' => $locked->getKey(),
                'payload' => [
                    'disposed_on' => $date->toDateString(),
                    'disposal_proceeds_cents' => $proceeds,
                    'final_year' => $year,
                    'final_depreciation_cents' => $finalDepreciation,
                    'residual_book_value_cents' => $residual,
                    'removed_years' => $removedYears,
                    'entry_ids' => array_map(static fn (EaEntry $entry): int => (int) $entry->getKey(), $entries),
                    'reason' => $reason !== '' ? $reason : null,
                ],
            ]);

            return [
                'asset' => $locked,
                'entries' => $entries,
                'already_booked' => $entries !== [] && $this->allPreExisting($entries),
                'final_year' => $year,
                'final_depreciation_cents' => $finalDepreciation,
                'residual_book_value_cents' => $residual,
                'removed_years' => $removedYears,
            ];
        });
    }

    /**
     * Rücknahme nur im offenen Ausscheidungsjahr. Nach Abschluss/Signatur des
     * Stichtagsmonats — oder wenn eine Jahreszeile des Ausscheidungsjahres
     * bereits gebucht ist — bleibt nur der bestehende Korrekturbeleg-Pfad.
     * Das endgültige Löschen ist weiterhin `DELETE /assets/{id}`.
     *
     * @return array{asset: EaAsset, removed_entries: int, restored_years: int}
     */
    public function undo(EaAsset $asset): array
    {
        if ($asset->disposed_on === null) {
            throw new InvalidArgumentException('Für dieses Anlagegut ist keine Ausscheidung erfasst.');
        }

        $date = Carbon::parse($asset->disposed_on->toDateString());
        $year = (int) $date->format('Y');
        $this->assertUndoable($asset, $year, (int) $date->format('n'));

        return DB::transaction(function () use ($asset, $year): array {
            $locked = EaAsset::forCurrentBrand()
                ->whereKey($asset->getKey())
                ->lockForUpdate()
                ->firstOrFail();
            $date = Carbon::parse($locked->disposed_on->toDateString());
            $this->assertUndoable($locked, $year, (int) $date->format('n'));

            $removed = 0;
            foreach ($this->externalIds($locked, $year) as $externalId) {
                $entry = EaEntry::withTrashed()->forCurrentBrand()
                    ->where('external_id', $externalId)
                    ->first();
                if ($entry instanceof EaEntry && ! $entry->trashed()) {
                    $entry->deleteBy(auth('api')->user());
                    $removed++;
                }
            }

            $locked->forceFill([
                'status' => 'active',
                'disposed_on' => null,
                'disposal_proceeds_cents' => null,
            ])->save();

            // Nur offene Zeilen weichen; die vorhandenen (gebuchten) Jahre
            // bleiben final. Der offene Plan wird über denselben Anlagepfad wie
            // bei einer Korrektur neu geschrieben.
            $deletedRows = (int) $locked->years()
                ->where('year', '>=', $year)
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked')
                ->delete();
            $this->creationService->writePlan(
                $locked,
                $this->calculator,
                (int) $locked->purchase_date->format('n'),
            );

            EaAuditLog::create([
                'brand' => $locked->brand,
                'user_id' => auth('api')->id(),
                'action' => 'disposal_undone',
                'subject_type' => 'ea_asset',
                'subject_id' => $locked->getKey(),
                'payload' => [
                    'disposed_on' => $date->toDateString(),
                    'removed_entries' => $removed,
                    'restored_years' => $deletedRows,
                ],
            ]);

            return ['asset' => $locked, 'removed_entries' => $removed, 'restored_years' => $deletedRows];
        });
    }

    /**
     * UI-Gate: zeigt an, ob die Rücknahme noch im offenen Jahr möglich ist.
     * Kein Schreibpfad — die Transaktion in {@see undo()} prüft erneut.
     */
    public function canUndo(EaAsset $asset): bool
    {
        if ($asset->disposed_on === null) {
            return false;
        }

        $date = Carbon::parse($asset->disposed_on->toDateString());

        try {
            $this->assertUndoable($asset, (int) $date->format('Y'), (int) $date->format('n'));
        } catch (EaDisposalLockedException) {
            return false;
        }

        return true;
    }

    private function assertUndoable(EaAsset $asset, int $year, int $month): void
    {
        $lockReason = $this->locks->lockReason($year, $month);
        $bookedYear = $asset->years()
            ->where('year', '>=', $year)
            ->where(static function ($query): void {
                $query->whereNotNull('ea_entry_id')->orWhere('status', 'booked');
            })
            ->exists();

        if ($lockReason !== null || $bookedYear) {
            throw new EaDisposalLockedException(
                'Die Ausscheidung dieses Anlageguts ist nach dem Jahresabschluss nicht mehr zurücknehmbar. '
                .'Korrekturen erfolgen über einen Korrekturbeleg.',
            );
        }
    }

    private function isBooked(EaAssetYear $year): bool
    {
        return $year->ea_entry_id !== null || $year->status === 'booked';
    }

    private function shortenFinalYear(
        EaAsset $asset,
        EaAssetYear $row,
        int $depreciation,
        int $residual,
    ): void {
        $share = 100 - $asset->effectiveBusinessShare();
        $privateCents = Share::apply($depreciation, $share);
        $fields = [
            'depreciation_cents' => $depreciation,
            'book_value_cents' => $residual,
            'private_use_percent' => $share,
            'private_use_cents' => $privateCents,
            'business_use_cents' => $depreciation - $privateCents,
        ];

        // Ein schon dokumentierter Beleg der Nutzungseinlage folgt der
        // gekürzten AfA; Nummer und Zeitpunkt bleiben unverändert.
        if ($row->nutzungseinlage_beleg_created_at !== null || $row->nutzungseinlage_beleg_no !== null) {
            $usage = $row->usage_percent === null ? 100 - $share : (int) $row->usage_percent;
            $fields['theoretical_depreciation_cents'] = $depreciation;
            $fields['nutzungseinlage_beleg_cents'] = Share::apply($depreciation, $usage);
        }

        $row->forceFill($fields)->save();
    }

    /**
     * @return list<EaEntry>
     */
    private function bookBusiness(
        EaAsset $asset,
        Carbon $date,
        int $year,
        int $proceeds,
        int $residual,
        string $reason,
    ): array {
        $parts = [
            [
                'suffix' => 'proceeds',
                'direction' => 'income',
                'kind' => self::KIND_PROCEEDS,
                'code' => self::E1A_PROCEEDS,
                'amount' => $proceeds,
                'receipt' => 'VK-'.$asset->getKey().'-'.$year,
            ],
            [
                'suffix' => 'residual',
                'direction' => 'expense',
                'kind' => self::KIND_RESIDUAL,
                'code' => self::E1A_RESIDUAL,
                'amount' => $residual,
                'receipt' => 'RB-'.$asset->getKey().'-'.$year,
            ],
        ];

        $entries = [];
        foreach ($parts as $part) {
            if ((int) $part['amount'] <= 0) {
                continue;
            }

            $externalId = self::EXTERNAL_PREFIX.$asset->getKey().':'.$year.':'.$part['suffix'];
            $entry = EaEntry::withTrashed()->forCurrentBrand()
                ->where('external_id', $externalId)
                ->first();

            if ($entry instanceof EaEntry) {
                if ($entry->trashed()) {
                    $entry->restoreBy(auth('api')->user());
                }
                $entry->forceFill(['amount_cents' => $part['amount'], 'business_amount_cents' => $part['amount']])->save();
                $entries[] = $entry;

                continue;
            }

            $entries[] = EaEntry::create([
                'brand' => $asset->brand,
                'year' => $year,
                'month' => (int) $date->format('n'),
                'day' => (int) $date->format('j'),
                'direction' => $part['direction'],
                'kind_type' => $part['kind'],
                'category' => $part['kind'],
                'description' => $asset->name.' — '.(string) $part['kind'],
                'e1a_code' => $part['code'],
                'business_share' => 100,
                'amount_cents' => $part['amount'],
                'business_amount_cents' => $part['amount'],
                'receipt_no' => $part['receipt'],
                'external_id' => $externalId,
                'note' => $reason !== ''
                    ? $reason
                    : 'Automatische Buchung aus der Ausscheidung von '.$asset->name.' am '.$date->toDateString().'.',
            ]);
        }

        return $entries;
    }

    /**
     * @param  list<EaEntry>  $entries
     */
    private function allPreExisting(array $entries): bool
    {
        foreach ($entries as $entry) {
            if ($entry->wasRecentlyCreated) {
                return false;
            }
        }

        return $entries !== [];
    }

    /**
     * @return list<string>
     */
    private function externalIds(EaAsset $asset, int $year): array
    {
        return [
            self::EXTERNAL_PREFIX.$asset->getKey().':'.$year.':proceeds',
            self::EXTERNAL_PREFIX.$asset->getKey().':'.$year.':residual',
        ];
    }

    /**
     * @return array{asset: EaAsset, entries: list<EaEntry>, already_booked: bool, final_year: int, final_depreciation_cents: int, residual_book_value_cents: int, removed_years: int}
     */
    private function replay(EaAsset $asset): array
    {
        $date = Carbon::parse($asset->disposed_on->toDateString());
        $year = (int) $date->format('Y');
        $entries = [];
        if ($asset->resolvedScope() === 'business') {
            foreach ($this->externalIds($asset, $year) as $externalId) {
                $entry = EaEntry::forCurrentBrand()->where('external_id', $externalId)->first();
                if ($entry instanceof EaEntry) {
                    $entries[] = $entry;
                }
            }
        }

        $finalRow = $asset->years()->where('year', $year)->first();
        $residual = $finalRow instanceof EaAssetYear ? (int) $finalRow->book_value_cents : 0;
        $finalDepreciation = $finalRow instanceof EaAssetYear ? (int) $finalRow->depreciation_cents : 0;

        return [
            'asset' => $asset,
            'entries' => $entries,
            'already_booked' => true,
            'final_year' => $year,
            'final_depreciation_cents' => $finalDepreciation,
            'residual_book_value_cents' => $residual,
            'removed_years' => 0,
        ];
    }
}

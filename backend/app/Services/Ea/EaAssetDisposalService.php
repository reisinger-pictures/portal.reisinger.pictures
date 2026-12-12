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
 * den Restbuchwert danach. Nur *ungebuchte* Folgezeilen ohne ausgestellten
 * Beleg der Nutzungseinlage entfallen; gebuchte Jahre und Zeilen mit einer
 * bereits vergebenen `nutzungseinlage_beleg_no` bleiben byte-identisch, weil
 * ihre Nummer ein Dokument ist und keinen neuen Zähler verbrauchen darf
 * (D-129/D-131). Die Rücknahme stellt eine stehen gebliebene, gekürzte
 * Stichtagszeile aus dem Ausscheidungs-Audit wieder her, statt sie über
 * `writePlan()` neu zu nummerieren. `EaAssetCarryOver` legt für ein
 * ausgeschiedenes Gut ohnehin keine neuen Zeilen mehr an.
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

    /**
     * #464 redo MEDIUM1: audit payload keys are a shared contract owned here.
     * Both disposal writers (interactive disposal and the NE auto-disposal in
     * the booking transaction) write them; the undo readers below read them.
     */
    public const PAYLOAD_FINAL_YEAR = 'final_year';

    public const PAYLOAD_FINAL_ROW_ORIGINAL = 'final_row_original';

    public const PAYLOAD_AUTO_DISPOSAL = 'auto_disposal';

    public const PAYLOAD_AUTO_CONSUMED = 'auto_consumed';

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
        // #441: das Feld wird für eine Nutzungseinlage wiederverwendet und ist
        // dort immer 0 — eine Nutzungseinlage erzielt keinen Verkaufserlös.
        $proceeds = $asset->resolvedScope() === 'nutzungseinlage'
            ? 0
            : max(0, (int) ($data['disposal_proceeds_cents'] ?? 0));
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
                // Vor dem Kürzen sichern: die Rücknahme stellt die Zeile
                // byte-identisch wieder her, wenn sie wegen ihres bereits
                // ausgestellten Belegs der Nutzungseinlage stehen bleiben muss.
                $finalRowOriginal = $this->planSnapshot($finalRow);
                $finalDepreciation = min(
                    $this->calculator->finalYearDepreciationCents((int) $finalRow->depreciation_cents, $month),
                    $opening,
                );
                $residual = max(0, $opening - $finalDepreciation);
                $this->shortenFinalYear($locked, $finalRow, $finalDepreciation, $residual);
            } else {
                $finalRowOriginal = null;
                $residual = $finalRow instanceof EaAssetYear
                    ? max(0, (int) $finalRow->book_value_cents)
                    : $opening;
            }

            // Folgejahre entfallen nur, solange sie reine Projektion sind. Ein
            // bereits vergebener Beleg der Nutzungseinlage ist ein ausgestelltes
            // Dokument: Nummer und Zeitpunkt bleiben byte-identisch, die Zeile
            // bleibt stehen (D-129/D-131).
            $removedYears = (int) $locked->years()
                ->where('year', '>', $year)
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked')
                ->whereNull('nutzungseinlage_beleg_no')
                ->whereNull('nutzungseinlage_beleg_created_at')
                ->delete();

            $entries = [];
            if ($locked->resolvedScope() === 'business') {
                $entries = $this->bookBusiness($locked, $date, $year, $proceeds, $residual, $reason);
            }

            $this->recordDisposal($locked, $date, $proceeds, [
                'disposed_on' => $date->toDateString(),
                'disposal_proceeds_cents' => $proceeds,
                self::PAYLOAD_FINAL_YEAR => $year,
                'final_depreciation_cents' => $finalDepreciation,
                'residual_book_value_cents' => $residual,
                'removed_years' => $removedYears,
                'entry_ids' => array_map(static fn (EaEntry $entry): int => (int) $entry->getKey(), $entries),
                'reason' => $reason !== '' ? $reason : null,
                self::PAYLOAD_FINAL_ROW_ORIGINAL => $finalRowOriginal,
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
     * #464 redo MEDIUM: the single writer of a disposal record. Both the
     * interactive disposal and the NE auto-disposal (booking transaction)
     * route their status/audit write through here. The caller owns the
     * transaction and already holds the asset lock — this writer never
     * locks, commits, or decides eligibility.
     *
     * @param  array<string, mixed>  $auditPayload
     */
    public function recordDisposal(EaAsset $asset, Carbon $disposedOn, ?int $proceedsCents, array $auditPayload): void
    {
        $asset->forceFill([
            'status' => 'disposed',
            'disposed_on' => $disposedOn->toDateString(),
            'disposal_proceeds_cents' => $proceedsCents,
        ])->save();

        EaAuditLog::create([
            'brand' => $asset->brand,
            'user_id' => auth('api')->id(),
            'action' => 'disposed',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->getKey(),
            'payload' => $auditPayload,
        ]);
    }

    /**
     * Rücknahme nur im offenen Ausscheidungsjahr. Nach Abschluss/Signatur des
     * Stichtagsmonats — oder wenn eine Jahreszeile des Ausscheidungsjahres
     * bereits gebucht ist — bleibt nur der bestehende Korrekturbeleg-Pfad.
     * #464 Finding 6: die automatisch verbrauchsbedingt ausgeschiedene
     * Schlusszeile ist die einzige gebuchte Ausnahme; ihre Buchung bleibt
     * bei der Rücknahme erhalten.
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
            // bei einer Korrektur neu geschrieben. Zeilen mit einem bereits
            // vergebenen Beleg der Nutzungseinlage bleiben stehen: ihre Nummer
            // ist ein ausgestelltes Dokument, kein neu berechneter Planwert.
            $original = $this->restorableFinalRow($locked);
            $deletedRows = (int) $locked->years()
                ->where('year', '>=', $year)
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked')
                ->whereNull('nutzungseinlage_beleg_no')
                ->whereNull('nutzungseinlage_beleg_created_at')
                ->delete();

            // Steht die gekürzte Stichtagszeile wegen ihres Belegs noch, wird
            // sie aus dem Ausscheidungs-Audit byte-identisch zurückgestellt —
            // ohne neue Nummer und ohne neuen Zählerverbrauch.
            $finalRow = $locked->years()->where('year', $year)->first();
            if ($finalRow instanceof EaAssetYear && $original !== null) {
                $finalRow->forceFill($original)->save();
            }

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

        if ($lockReason !== null || ($bookedYear && ! $this->isAutoConsumedDisposal($asset, $year))) {
            throw new EaDisposalLockedException(
                'Die Ausscheidung dieses Anlageguts ist nach dem Jahresabschluss nicht mehr zurücknehmbar. '
                .'Korrekturen erfolgen über einen Korrekturbeleg.',
            );
        }
    }

    /**
     * #464 Finding 6: the waiver in assertUndoable() rests solely on the
     * latest disposed audit carrying this year's final_year plus an auto
     * flag — booked rows are NOT counted here. The final-row booking of an
     * auto-disposal is retained by that undo.
     */
    private function isAutoConsumedDisposal(EaAsset $asset, int $year): bool
    {
        $log = EaAuditLog::forCurrentBrand()
            ->where('action', 'disposed')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->getKey())
            ->latest('created_at')
            ->first();

        if (! $log instanceof EaAuditLog || ! is_array($log->payload)) {
            return false;
        }

        return (int) ($log->payload[self::PAYLOAD_FINAL_YEAR] ?? 0) === $year
            && (($log->payload[self::PAYLOAD_AUTO_DISPOSAL] ?? false) === true
                || ($log->payload[self::PAYLOAD_AUTO_CONSUMED] ?? false) === true);
    }

    private function isBooked(EaAssetYear $year): bool
    {
        return $year->ea_entry_id !== null || $year->status === 'booked';
    }

    /**
     * Die Planwerte einer Jahreszeile, ohne die Identität ihres Belegs der
     * Nutzungseinlage. Die Rücknahme schreibt genau diese Felder zurück.
     *
     * @return array<string, int|string|null>
     */
    private function planSnapshot(EaAssetYear $row): array
    {
        return [
            'method' => $row->method,
            'depreciation_cents' => (int) $row->depreciation_cents,
            'book_value_cents' => (int) $row->book_value_cents,
            'private_use_percent' => $row->private_use_percent === null ? null : (int) $row->private_use_percent,
            'private_use_cents' => $row->private_use_cents === null ? null : (int) $row->private_use_cents,
            'business_use_cents' => $row->business_use_cents === null ? null : (int) $row->business_use_cents,
            'status' => $row->status,
            'theoretical_depreciation_cents' => $row->theoretical_depreciation_cents === null
                ? null
                : (int) $row->theoretical_depreciation_cents,
            'usage_percent' => $row->usage_percent === null ? null : (int) $row->usage_percent,
            'nutzungseinlage_beleg_cents' => $row->nutzungseinlage_beleg_cents === null
                ? null
                : (int) $row->nutzungseinlage_beleg_cents,
        ];
    }

    /**
     * Der Planstand der Stichtagszeile aus dem letzten Ausscheidungs-Audit.
     *
     * @return array<string, int|string|null>|null
     */
    private function restorableFinalRow(EaAsset $asset): ?array
    {
        $log = EaAuditLog::forCurrentBrand()
            ->where('action', 'disposed')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->getKey())
            ->latest('created_at')
            ->first();

        $payload = $log instanceof EaAuditLog && is_array($log->payload) ? $log->payload : [];
        $original = $payload[self::PAYLOAD_FINAL_ROW_ORIGINAL] ?? null;

        if (! is_array($original)) {
            return null;
        }

        // Nur die Planfelder: eine manipulierte Zeile darf keine Identität,
        // Marke oder Buchungsreferenz übernehmen.
        $allowed = [
            'method', 'depreciation_cents', 'book_value_cents', 'private_use_percent',
            'private_use_cents', 'business_use_cents', 'status',
            'theoretical_depreciation_cents', 'usage_percent', 'nutzungseinlage_beleg_cents',
        ];

        return array_intersect_key($original, array_flip($allowed));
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

<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use App\Support\PersistedMoney;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * EAR · Jahresabschlussbuchung der Nutzungseinlage (D-133, #302).
 *
 * Der Beleg der Nutzungseinlage bleibt zusätzlich bestehen und dokumentiert die
 * fiktive AfA; die Buchung ist ihre steuerliche Wirkung am 31.12. des Jahres.
 * Betrag ist ausschließlich `nutzungseinlage_beleg_cents` (der gekappte
 * Betriebsanteil, D-130), nie `business_use_cents`. Bei 0 Cent entsteht keine
 * Buchung. Alle Beträge sind ganze Cent.
 *
 * Idempotenz: die Jahreszeile wird in einer Transaktion gesperrt und neu
 * gelesen; ein vorhandener `ea_entry_id` liefert die bestehende Buchung zurück,
 * ohne eine zweite `EaEntry` oder einen zweiten Audit-Eintrag zu schreiben.
 * Private Gruppen buchen genau eine Zeile je Gruppe und Jahr (V091).
 *
 * #464 Finding 6: sind nach einer neuen Buchung alle Verbrauchszeilen eines
 * Einzelguts gebucht und erreichen die gebuchten Belege die Anschaffungs-
 * kosten, wird es in derselben Transaktion automatisch ausgeschieden
 * (Stichtag 31.12. des letzten Verbrauchsjahrs, Erlös 0; reihenfolgen-
 * unabhängig, #464 redo MEDIUM B). Gruppen sind in v1 ausgenommen.
 */
final class EaNutzungseinlageBookingService
{
    /** #377: eigener, race-sicherer Kreis für Änderungsbelege (`NEÄ-…`). */
    public const AMENDMENT_CIRCLE = 'nea';

    /** #377: stabiler Replay-Schlüssel je Anteilsschritt, ohne neues Schema. */
    public const AMENDMENT_EXTERNAL_PREFIX = 'nutzungseinlage-aenderung:';

    public function __construct(
        private readonly EaNutzungseinlageBelegService $belege = new EaNutzungseinlageBelegService,
        private readonly EaMonthLockService $locks = new EaMonthLockService,
        private readonly EaNumberSequenceService $sequences = new EaNumberSequenceService,
        private readonly ?EaAssetDisposalService $disposals = null,
    ) {}

    /**
     * @return array{entry: EaEntry|null, already_booked: bool, nutzungseinlage_beleg: array<string, mixed>, already_created: bool}
     */
    public function bookAsset(EaAsset $asset, int $year): array
    {
        $plan = $asset->years()->where('year', $year)->firstOrFail();
        $beleg = $this->belege->createForYear($asset, $plan);

        if (! $beleg['already_created']) {
            $this->auditBeleg($asset, $year, $beleg['nutzungseinlage_beleg']);
        }

        $booking = DB::transaction(function () use ($asset, $plan, $year): array {
            $locked = EaAssetYear::forCurrentBrand()
                ->whereKey($plan->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->ea_entry_id !== null) {
                return [
                    'entry' => EaEntry::forCurrentBrand()->findOrFail($locked->ea_entry_id),
                    'already_booked' => true,
                ];
            }

            // #383: genau 0 % ist rein privat. Auch eine Altzeile mit noch
            // positiven Beleg-Cents (etwa nach einer 40 %→0 %-Änderung) wird
            // dann nicht gebucht; es entsteht keine Buchung und kein Audit.
            if ($asset->effectiveBusinessShare() === 0) {
                return ['entry' => null, 'already_booked' => false];
            }

            $cents = (int) $locked->nutzungseinlage_beleg_cents;
            if ($cents <= 0) {
                return ['entry' => null, 'already_booked' => false];
            }

            // #384: die Nummer stammt aus dem Beleg; vor der Vorbereitung ist
            // sie leer und die Buchung bleibt ohne Belegnummer.
            $belegNo = $locked->nutzungseinlage_beleg_no !== null && $locked->nutzungseinlage_beleg_no !== ''
                ? (string) $locked->nutzungseinlage_beleg_no
                : null;

            $entry = EaEntry::create([
                'brand' => $asset->brand,
                'year' => $year,
                'month' => 12,
                'day' => 31,
                'direction' => 'expense',
                'kind_type' => 'AfA',
                'category' => 'AfA',
                'description' => 'Jahresabschluss '.$asset->name.' (Nutzungseinlage)',
                'e1a_code' => '9130',
                'business_share' => 100,
                'amount_cents' => $cents,
                'business_amount_cents' => $cents,
                'receipt_no' => $belegNo,
                'note' => 'Automatische AfA-Buchung der Nutzungseinlage '.$asset->name
                    .' aus dem Beleg '.($belegNo ?? 'der Nutzungseinlage').'.',
            ]);

            $locked->forceFill([
                'ea_entry_id' => $entry->id,
                'booked_at' => now(),
                'status' => 'booked',
            ])->save();
            $this->auditBooking('ea_asset', (int) $asset->id, $year, $entry, $belegNo);
            $this->disposeSingleAssetIfFullyConsumed($asset, $locked, $year, $entry, $belegNo);

            return ['entry' => $entry, 'already_booked' => false];
        });

        return [
            'entry' => $booking['entry'],
            'already_booked' => $booking['already_booked'],
            'nutzungseinlage_beleg' => $beleg['nutzungseinlage_beleg'],
            'already_created' => $beleg['already_created'],
        ];
    }

    /**
     * #464 Finding 6: auto-disposal only on the newly created booking of a
     * fully consumed single-asset Nutzungseinlage. Replays return earlier in
     * `bookAsset()` and therefore never re-trigger this transition. Groups
     * are intentionally excluded in v1; group auto-disposal is a follow-up.
     */
    private function disposeSingleAssetIfFullyConsumed(
        EaAsset $asset,
        EaAssetYear $lockedRow,
        int $year,
        EaEntry $entry,
        mixed $belegNo,
    ): void {
        if ($asset->ea_asset_group_id !== null || ! $asset->isNutzungseinlage()) {
            return;
        }

        $lockedAsset = EaAsset::forCurrentBrand()
            ->whereKey($asset->getKey())
            ->lockForUpdate()
            ->firstOrFail();

        if ($lockedAsset->ea_asset_group_id !== null
            || ! $lockedAsset->isNutzungseinlage()
            || $lockedAsset->disposed_on !== null
            || $lockedAsset->status === 'disposed'
            || $lockedAsset->effectiveBusinessShare() === 0) {
            return;
        }

        $consumptionOf = static fn (EaAssetYear $row): int => (int) ($row->nutzungseinlage_beleg_cents ?? $row->business_use_cents ?? 0);

        // #464 redo MEDIUM B: order-independent completion — every consuming
        // row booked and booked consumption == cost, regardless of booking
        // order. The disposal date is 31.12. of the final consuming year.
        $years = $lockedAsset->years()->orderBy('year')->get();
        $consumedThroughYear = 0;
        $finalConsumingYear = null;
        $finalDepreciationCents = 0;
        foreach ($years as $row) {
            $consumption = $consumptionOf($row);

            if ($consumption <= 0) {
                continue;
            }

            if ($row->ea_entry_id === null && $row->status !== 'booked') {
                return;
            }

            $consumedThroughYear += $consumption;
            $finalConsumingYear = (int) $row->year;
            $finalDepreciationCents = (int) $row->depreciation_cents;
        }

        if ($finalConsumingYear === null
            || $consumedThroughYear !== (int) $lockedAsset->cost_cents) {
            return;
        }

        $year = $finalConsumingYear;
        $disposedOn = sprintf('%04d-12-31', $year);
        $disposals = $this->disposals ?? app(EaAssetDisposalService::class);
        $disposals->recordDisposal($lockedAsset, Carbon::parse($disposedOn), 0, [
            'year' => $year,
            'month' => 12,
            'affected_months' => [['year' => $year, 'month' => 12]],
            'disposed_on' => $disposedOn,
            'disposal_proceeds_cents' => 0,
            EaAssetDisposalService::PAYLOAD_FINAL_YEAR => $year,
            'final_depreciation_cents' => $finalDepreciationCents,
            'residual_book_value_cents' => 0,
            'removed_years' => 0,
            'entry_ids' => [$entry->id],
            'reason' => 'Nutzungseinlage vollständig verbraucht (automatisch ausgeschieden).',
            EaAssetDisposalService::PAYLOAD_AUTO_DISPOSAL => true,
            EaAssetDisposalService::PAYLOAD_AUTO_CONSUMED => true,
            EaAssetDisposalService::PAYLOAD_FINAL_ROW_ORIGINAL => null,
            'cost_cents' => (int) $lockedAsset->cost_cents,
            'consumed_cents' => $consumedThroughYear,
            'nutzungseinlage_beleg_cents' => (int) $lockedRow->nutzungseinlage_beleg_cents,
            'nutzungseinlage_beleg_no' => $belegNo,
            'description' => sprintf(
                'Nutzungseinlage %s wurde nach vollständiger Verbrauchsbuchung zum 31.12.%d automatisch ausgeschieden.',
                $lockedAsset->name,
                $year,
            ),
        ]);
    }

    /**
     * #377: Beleg und 31.12.-Buchung einer Nutzungseinlage folgen einer
     * Anteilsänderung ohne Benutzeraktion. Der Aufruf ist auf jedem
     * Bearbeitungspfad sicher: ohne Änderung, ohne Planzeile oder für ein
     * gruppiertes/ausgeschiedenes Gut passiert nichts.
     *
     * Solange der Dezember offen ist, werden dieselbe Belegnummer und
     * dieselbe Buchung in-place aktualisiert. Nach Abschluss/Signatur — und
     * auch nach dem ersten Änderungsbeleg — bleiben Ursprungsbeleg und
     * Ursprungsbuchung byte-identisch; jede weitere Änderung erzeugt einen
     * eigenen Änderungsbeleg samt Delta-Buchung (Ausgabe bei Erhöhung,
     * Einnahme bei Verringerung). Die maßgebliche Sperre ist
     * `EaMonthLockService::lockReason()`; der Replay-Schutz liegt im
     * vorhandenen `ea_entries.external_id`, ohne neue Tabelle.
     *
     * @return array{mode: 'created'|'updated'|'amended'|'unchanged', beleg: array<string, mixed>, amendment_no: ?string, entry_delta_cents: int}
     */
    public function syncAfterShareChange(EaAsset $asset, int $year): array
    {
        $noop = ['mode' => 'unchanged', 'beleg' => [], 'amendment_no' => null, 'entry_delta_cents' => 0];

        if (! $asset->isNutzungseinlage()
            || $asset->ea_asset_group_id !== null
            || $asset->disposed_on !== null
            || $asset->status === 'disposed'
            // #383: genau 0 % ist rein privat — kein Beleg, keine Buchung,
            // kein Änderungsbeleg und kein Audit-Schreibzugriff. Bereits
            // gebuchte Jahre bleiben unangetastet.
            || $asset->effectiveBusinessShare() === 0) {
            return $noop;
        }

        $plan = $asset->years()->where('year', $year)->first();
        if (! $plan instanceof EaAssetYear) {
            return $noop;
        }

        $created = $this->belege->createForYear($asset, $plan);
        if (! $created['already_created']) {
            $this->auditBeleg($asset, $year, $created['nutzungseinlage_beleg']);
        }
        $plan = $plan->fresh() ?? $plan;

        $share = $asset->effectiveBusinessShare();
        $theoreticalCents = $plan->theoretical_depreciation_cents !== null
            ? (int) $plan->theoretical_depreciation_cents
            : (int) $plan->depreciation_cents;
        $targetCents = Share::apply($theoreticalCents, $share);

        $entry = $plan->ea_entry_id === null
            ? null
            : EaEntry::forCurrentBrand()->find($plan->ea_entry_id);
        // Ein einmal ausgestellter Änderungsbeleg macht den Ursprung dauerhaft
        // unveränderlich — auch wenn der Dezember zwischenzeitlich wieder
        // geöffnet wurde (z. B. durch `month_dirtied`).
        $amend = $this->locks->lockReason($year, 12) !== null || $this->hasAmendments($asset, $year);

        if (! $entry instanceof EaEntry) {
            if (! $amend) {
                $this->rewriteOpenBeleg($asset, $plan, $targetCents, $share, null);
            }

            $booked = $this->bookAsset($asset, $year);
            $plan = $plan->fresh() ?? $plan;

            if (! $amend) {
                return [
                    'mode' => 'created',
                    'beleg' => $booked['nutzungseinlage_beleg'],
                    'amendment_no' => null,
                    'entry_delta_cents' => 0,
                ];
            }

            // Nach Abschluss bucht die Ursprungszeile den unveränderten Beleg;
            // eine Abweichung vom neuen Anteil wird unten zum Änderungsbeleg.
            // Ohne diesen Fall bliebe die Jahressumme zu niedrig oder zu hoch.
            $entry = $booked['entry'];
        }

        $currentCents = (int) ($plan->nutzungseinlage_beleg_cents ?? 0) + $this->amendedDeltaCents($asset, $year);
        $deltaCents = $targetCents - $currentCents;

        if ($deltaCents === 0) {
            return [
                'mode' => 'unchanged',
                'beleg' => $created['nutzungseinlage_beleg'],
                'amendment_no' => null,
                'entry_delta_cents' => 0,
            ];
        }

        if (! $amend) {
            $this->rewriteOpenBeleg($asset, $plan, $targetCents, $share, $entry);

            // #464 redo NEW-1: an in-place rewrite can complete the booked
            // consumption (Σ booked belege == cost) — evaluate the same
            // auto-disposal check exactly once. Replays/no-change syncs are
            // guarded above (disposed assets noop, unchanged returns here).
            if ($entry instanceof EaEntry) {
                $freshPlan = $plan->fresh() ?? $plan;
                DB::transaction(fn () => $this->disposeSingleAssetIfFullyConsumed(
                    $asset,
                    $freshPlan,
                    $year,
                    $entry,
                    $freshPlan->nutzungseinlage_beleg_no,
                ));
            }

            return [
                'mode' => 'updated',
                'beleg' => $this->belege->serialize($plan->fresh() ?? $plan),
                'amendment_no' => null,
                'entry_delta_cents' => $deltaCents,
            ];
        }

        return $this->amendBeleg($asset, $plan);
    }

    /**
     * Eine Buchung je privater Gruppe und Jahr, getragen vom Gruppenjahr (V091).
     * Das Gruppenjahr muss vorhanden sein; der Aufrufer prüft das vorab und
     * meldet einen fehlenden Plan mit der deutschen 422.
     *
     * @return array{entry: EaEntry|null, already_booked: bool, nutzungseinlage_beleg: array<string, mixed>}
     */
    public function bookGroup(EaAssetGroup $group, int $year): array
    {
        $row = $group->years()->where('year', $year)->first();
        if (! $row instanceof EaAssetGroupYear) {
            throw new InvalidArgumentException('Für dieses Jahr ist keine betriebliche Abschreibung vorhanden.');
        }

        $booking = DB::transaction(function () use ($group, $row, $year): array {
            $locked = EaAssetGroupYear::forCurrentBrand()
                ->whereKey($row->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->ea_entry_id !== null) {
                return [
                    'entry' => EaEntry::forCurrentBrand()->findOrFail($locked->ea_entry_id),
                    'already_booked' => true,
                    'nutzungseinlage_beleg' => $this->serializeGroupBeleg($locked),
                ];
            }

            // #383: eine private Gruppe mit genau 0 % ist rein privat; auch eine
            // Altzeile mit positiven Cents wird nicht gebucht.
            if ((int) $group->business_share === 0) {
                return [
                    'entry' => null,
                    'already_booked' => false,
                    'nutzungseinlage_beleg' => $this->serializeGroupBeleg($locked),
                ];
            }

            $cents = (int) $locked->nutzungseinlage_beleg_cents;
            if ($cents <= 0) {
                return [
                    'entry' => null,
                    'already_booked' => false,
                    'nutzungseinlage_beleg' => $this->serializeGroupBeleg($locked),
                ];
            }

            // #384: Bestandsnummern (u. a. `EBG-<groupId>-<Jahr>`) bleiben die
            // Belegnummer der Buchung; ohne Nummer bleibt `receipt_no` null und
            // die Vorbereitung zieht sie nach. Es gibt keinen `GR-`-Ersatz.
            $belegNo = $locked->nutzungseinlage_beleg_no !== null && $locked->nutzungseinlage_beleg_no !== ''
                ? (string) $locked->nutzungseinlage_beleg_no
                : null;

            $entry = EaEntry::create([
                'brand' => $group->brand,
                'year' => $year,
                'month' => 12,
                'day' => 31,
                'direction' => 'expense',
                'kind_type' => 'AfA',
                'category' => 'AfA',
                'description' => 'Jahresabschluss '.$group->name.' (Nutzungseinlage)',
                'e1a_code' => '9130',
                'business_share' => 100,
                'amount_cents' => $cents,
                'business_amount_cents' => $cents,
                'receipt_no' => $belegNo,
                'note' => 'Automatische AfA-Buchung der Anlagegruppe '.$group->name
                    .' aus dem Beleg '.($belegNo ?? 'der Nutzungseinlage').'.',
            ]);

            $locked->forceFill([
                'ea_entry_id' => $entry->id,
                'booked_at' => now(),
                'status' => 'booked',
            ])->save();
            $this->auditBooking('ea_asset_group', (int) $group->id, $year, $entry, $belegNo);

            return [
                'entry' => $entry,
                'already_booked' => false,
                'nutzungseinlage_beleg' => $this->serializeGroupBeleg($locked),
            ];
        });

        return $booking;
    }

    /**
     * Offene Ziele für das Kommando: Einzelgüter und private Gruppen mit einer
     * vorhandenen, noch nicht gebuchten Jahreszeile. Brand-scoped über die
     * laufende Marke (`BrandRegistry::set()` im Kommando).
     *
     * @return array{assets: list<EaAsset>, groups: list<EaAssetGroup>}
     */
    public function bookableTargets(int $year): array
    {
        $assets = EaAsset::forCurrentBrand()
            ->whereNull('ea_asset_group_id')
            ->get()
            ->filter(static fn (EaAsset $asset): bool => $asset->isNutzungseinlage()
                // #383: genau 0 % ist rein privat und nie ein Buchungsziel.
                && $asset->effectiveBusinessShare() > 0
                && $asset->years()->where('year', $year)
                    ->whereNull('ea_entry_id')->where('status', '!=', 'booked')->exists())
            ->values()
            ->all();

        $groups = EaAssetGroup::forCurrentBrand()
            ->where('business_share', '>', 0)
            ->where('business_share', '<=', 50)
            ->get()
            ->filter(static fn (EaAssetGroup $group): bool => $group->years()
                ->where('year', $year)
                ->whereNull('ea_entry_id')->where('status', '!=', 'booked')->exists())
            ->values()
            ->all();

        return ['assets' => $assets, 'groups' => $groups];
    }

    /**
     * #384: Abschlussvorbereitung der Berichtigungen. Nur Änderungseinträge
     * ohne Nummer erhalten `NEÄ-<Jahr>-<NNN>` aus Kreis `nea`; der stabile
     * Replay-Schlüssel bleibt unverändert. Idempotent: ein zweiter Aufruf
     * verbraucht keinen Zähler.
     */
    public function allocateAmendments(int $year): int
    {
        $entries = EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->where('external_id', 'like', self::AMENDMENT_EXTERNAL_PREFIX.'%')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->orderBy('id')
            ->get();

        $count = 0;
        foreach ($entries as $entry) {
            $parts = explode(':', (string) $entry->external_id);
            $assetId = isset($parts[1]) && ctype_digit($parts[1]) ? (int) $parts[1] : null;
            $asset = $assetId === null ? null : EaAsset::forCurrentBrand()->find($assetId);

            // #383: genau 0 % ist rein privat — auch die Vorbereitung vergibt
            // hier keine Nummer, schreibt keine Buchung und kein Audit.
            if ($asset instanceof EaAsset && $asset->effectiveBusinessShare() === 0) {
                continue;
            }

            $brand = BrandRegistry::normalizeId($entry->brand) ?? BrandRegistry::currentId();
            $number = DB::transaction(function () use ($entry, $brand, $year): ?string {
                $locked = EaEntry::forCurrentBrand()
                    ->whereKey($entry->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($locked->receipt_no !== null && $locked->receipt_no !== '') {
                    return null;
                }

                $value = $this->sequences->next($brand, self::AMENDMENT_CIRCLE, $year);
                $amendmentNo = sprintf('NEÄ-%d-%s', $year, EaNumberSequenceService::format($value));
                $locked->forceFill(['receipt_no' => $amendmentNo])->save();

                return $amendmentNo;
            });

            if ($number === null) {
                continue;
            }

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'receipt_number_assigned',
                'subject_type' => $asset instanceof EaAsset ? 'ea_asset' : 'ea_entry',
                'subject_id' => $asset instanceof EaAsset ? (int) $asset->id : (int) $entry->id,
                'payload' => [
                    'circle' => self::AMENDMENT_CIRCLE,
                    'year' => $year,
                    'number' => $number,
                    'receipt_no' => $number,
                ],
            ]);
            $count++;
        }

        return $count;
    }

    /**
     * @param  array<string, mixed>  $beleg
     */
    private function auditBeleg(EaAsset $asset, int $year, array $beleg): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'nutzungseinlage_beleg_created',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
            'payload' => [
                'year' => $year,
                // D-133: die Buchungswirkung liegt am 31.12., nicht am
                // Datum des Belegs. Nur die Monatszuordnung des Audits ändert
                // sich; der Beleg selbst bleibt byte-identisch.
                'month' => 12,
                'affected_months' => [['year' => $year, 'month' => 12]],
                'nutzungseinlage_beleg_no' => $beleg['nutzungseinlage_beleg_no'],
                'nutzungseinlage_beleg_cents' => $beleg['nutzungseinlage_beleg_cents'],
                'amount_cents' => (int) $beleg['nutzungseinlage_beleg_cents'],
                'receipt_no' => $beleg['nutzungseinlage_beleg_no'],
                'description' => sprintf('Beleg der Nutzungseinlage %s für %d erstellt.', $asset->name, $year),
            ],
        ]);
    }

    private function auditBooking(string $subjectType, int $subjectId, int $year, EaEntry $entry, mixed $belegNo): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'booked_depreciation',
            'subject_type' => $subjectType,
            'subject_id' => $subjectId,
            'payload' => [
                'year' => $year,
                'month' => 12,
                'affected_months' => [['year' => $year, 'month' => 12]],
                'entry_id' => $entry->id,
                'nutzungseinlage_beleg_no' => $belegNo,
                'receipt_no' => $belegNo,
                'amount_cents' => (int) $entry->amount_cents,
                'description' => sprintf('Abschreibung (Nutzungseinlage) für %d gebucht.', $year),
            ],
        ]);
    }

    /**
     * Offener Dezember: Beleg und (falls schon gebucht) die 31.12.-Buchung
     * in-place aktualisieren. Nummer und Erstellungszeitpunkt des Belegs
     * bleiben erhalten; nach einem Abschluss wird hier nichts geschrieben.
     */
    private function rewriteOpenBeleg(
        EaAsset $asset,
        EaAssetYear $plan,
        int $cents,
        int $share,
        ?EaEntry $entry,
    ): void {
        DB::transaction(function () use ($asset, $plan, $cents, $share, $entry): void {
            $locked = EaAssetYear::forCurrentBrand()
                ->whereKey($plan->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($this->locks->lockReason((int) $locked->year, 12) !== null) {
                return;
            }

            $previousCents = (int) ($locked->nutzungseinlage_beleg_cents ?? 0);
            $locked->forceFill([
                'usage_percent' => $share,
                'nutzungseinlage_beleg_cents' => $cents,
            ])->save();

            if ($previousCents === $cents) {
                return;
            }

            if ($entry instanceof EaEntry) {
                $lockedEntry = EaEntry::forCurrentBrand()
                    ->whereKey($entry->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();
                $lockedEntry->forceFill([
                    'amount_cents' => $cents,
                    'business_amount_cents' => $cents,
                ])->save();
            }

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'nutzungseinlage_beleg_updated',
                'subject_type' => 'ea_asset',
                'subject_id' => $asset->id,
                'payload' => [
                    'year' => (int) $locked->year,
                    'month' => 12,
                    'affected_months' => [['year' => (int) $locked->year, 'month' => 12]],
                    'nutzungseinlage_beleg_no' => $locked->nutzungseinlage_beleg_no,
                    'previous_amount_cents' => $previousCents,
                    'amount_cents' => $cents,
                    'entry_id' => $entry?->id,
                    'description' => sprintf(
                        'Beleg der Nutzungseinlage %s für %d auf %s aktualisiert.',
                        $asset->name,
                        (int) $locked->year,
                        PersistedMoney::formatEuroCents($cents),
                    ),
                ],
            ]);
        });
    }

    /**
     * #465: In-place-Umschreibung der gebuchten Eintragejahr-Buchung durch
     * den einzigen EaEntry-Schreiber. Läuft in der Transaktion des
     * Aufrufers (nested = Savepoint): Eintrag sperren, Dezember-Sperre
     * autoritativ neu prüfen (fail closed), Beträge (und auf Wunsch die
     * `e1a_code`) schreiben und den Vorher-Betrag auditieren wie
     * `rewriteOpenBeleg`. Ohne Änderung kein Schreibzugriff, kein Audit.
     */
    public function rewriteBookedEntry(
        EaAsset $asset,
        EaEntry $entry,
        int $year,
        int $amountCents,
        ?int $businessAmountCents = null,
        ?string $e1aCode = null,
    ): void {
        DB::transaction(function () use ($asset, $entry, $year, $amountCents, $businessAmountCents, $e1aCode): void {
            // #465 redo N1: erst sperren, dann prüfen — wie in
            // `rewriteOpenBeleg` (die Sperre serialisiert gegen parallele
            // Dezember-Abschlüsse desselben Eintrags).
            $lockedEntry = EaEntry::forCurrentBrand()
                ->whereKey($entry->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($this->locks->lockReason($year, 12) !== null) {
                abort(422, 'Der Dezember des Eintragejahrs ist abgeschlossen. Ein Anlagegut mit gebuchtem Eintragejahr kann nicht mehr geändert werden.');
            }

            $previousCents = (int) $lockedEntry->amount_cents;
            $previousBusinessCents = (int) $lockedEntry->business_amount_cents;
            $previousE1aCode = $lockedEntry->e1a_code;
            $newBusinessCents = $businessAmountCents ?? $amountCents;

            if ($previousCents === $amountCents
                && $previousBusinessCents === $newBusinessCents
                && ($e1aCode === null || $e1aCode === $previousE1aCode)) {
                return;
            }

            $updates = [
                'amount_cents' => $amountCents,
                'business_amount_cents' => $newBusinessCents,
            ];
            if ($e1aCode !== null) {
                $updates['e1a_code'] = $e1aCode;
            }
            $lockedEntry->forceFill($updates)->save();

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'nutzungseinlage_beleg_updated',
                'subject_type' => 'ea_asset',
                'subject_id' => $asset->id,
                'payload' => [
                    'year' => $year,
                    'month' => 12,
                    'affected_months' => [['year' => $year, 'month' => 12]],
                    'nutzungseinlage_beleg_no' => $lockedEntry->receipt_no,
                    'previous_amount_cents' => $previousCents,
                    'amount_cents' => $amountCents,
                    'previous_business_amount_cents' => $previousBusinessCents,
                    'business_amount_cents' => $newBusinessCents,
                    'previous_e1a_code' => $previousE1aCode,
                    'e1a_code' => $e1aCode ?? $previousE1aCode,
                    'entry_id' => $lockedEntry->id,
                    'description' => $asset->isNutzungseinlage()
                        ? sprintf(
                            'Beleg der Nutzungseinlage %s für %d auf %s aktualisiert.',
                            $asset->name,
                            $year,
                            PersistedMoney::formatEuroCents($amountCents),
                        )
                        : sprintf(
                            'AfA-Buchung des Anlageguts %s für %d auf %s aktualisiert.',
                            $asset->name,
                            $year,
                            PersistedMoney::formatEuroCents($amountCents),
                        ),
                ],
            ]);
        });
    }

    /**
     * Abgeschlossener Dezember: neuer Änderungseintrag ohne Belegnummer und
     * eine Delta-Buchung. Die Nummer aus Kreis `nea` vergibt erst die
     * Abschlussvorbereitung der Berichtigung. Der Ursprungsbeleg liegt in der
     * Jahreszeile und bleibt unangetastet; der Replay-Schlüssel verhindert eine
     * zweite Buchung desselben Anteilsschritts.
     *
     * Die vor der Sperre berechneten Beträge sind nur ein schneller Pfad.
     * Innerhalb der Transaktion werden Stamm, Planzeile und die bereits
     * gebuchten Änderungen autoritativ neu gelesen und der Delta daraus
     * neu berechnet — sonst könnten zwei parallele Anteilsänderungen denselben
     * Ursprungsstand mehrfach ausgleichen.
     *
     * @return array{mode: 'amended'|'unchanged', beleg: array<string, mixed>, amendment_no: ?string, entry_delta_cents: int}
     */
    private function amendBeleg(EaAsset $asset, EaAssetYear $plan): array
    {
        $year = (int) $plan->year;
        $brand = BrandRegistry::normalizeId($asset->brand) ?? BrandRegistry::currentId();

        return DB::transaction(function () use ($asset, $plan, $year, $brand): array {
            // Serialisiert zwei Änderungen desselben Gutjahres: beide lesen
            // denselben Stand und dürfen nicht dieselbe Nummer vergeben.
            $locked = EaAssetYear::forCurrentBrand()
                ->whereKey($plan->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            // Autoritative Werte nach der Sperre: der Anteil aus dem Stamm,
            // der dokumentierte Ursprungsbetrag aus der gesperrten Zeile und
            // die vorzeichenbehaftete Summe aller vorhandenen Änderungen.
            $freshAsset = $asset->fresh() ?? $asset;
            $share = $freshAsset->effectiveBusinessShare();
            $theoreticalCents = $locked->theoretical_depreciation_cents !== null
                ? (int) $locked->theoretical_depreciation_cents
                : (int) $locked->depreciation_cents;
            $targetCents = Share::apply($theoreticalCents, $share);
            $currentCents = (int) ($locked->nutzungseinlage_beleg_cents ?? 0)
                + $this->amendedDeltaCents($asset, $year);
            $deltaCents = $targetCents - $currentCents;

            if ($deltaCents === 0) {
                return [
                    'mode' => 'unchanged',
                    'beleg' => $this->belege->serialize($locked),
                    'amendment_no' => null,
                    'entry_delta_cents' => 0,
                ];
            }

            // Der Replay-Schlüssel enthält zusätzlich die Anzahl bereits
            // ausgestellter Änderungsbelege. Ohne diesen Zähler würde eine
            // Umkehrung und die Wiederholung derselben Anteilsänderung
            // (3000 → 4000 → 3000 → 4000) denselben Schlüssel treffen und die
            // letzte, berechtigte Änderung als Replay unterdrücken. Ein
            // unmittelbarer Replay desselben Schritts sieht unverändert
            // denselben Zähler und bleibt idempotent.
            $amendmentCount = EaEntry::forCurrentBrand()
                ->where('external_id', 'like', $this->amendmentPrefix($freshAsset, $year).'%')
                ->count();
            $externalId = sprintf(
                '%s%d:%d:%d:%d:%d',
                self::AMENDMENT_EXTERNAL_PREFIX,
                $freshAsset->getKey(),
                $year,
                $currentCents,
                $targetCents,
                $amendmentCount,
            );

            $existing = EaEntry::forCurrentBrand()->where('external_id', $externalId)->first();
            if ($existing instanceof EaEntry) {
                return [
                    'mode' => 'unchanged',
                    'beleg' => $this->belege->serialize($locked),
                    'amendment_no' => (string) $existing->receipt_no,
                    'entry_delta_cents' => 0,
                ];
            }

            // #384: der Änderungseintrag entsteht ohne Nummer. Sein
            // `external_id` ist bereits stabil und trägt keine Belegnummer;
            // die Vorbereitung der Berichtigung vergibt `NEÄ-…` nach.
            $amendmentNo = null;
            $direction = $deltaCents > 0 ? 'expense' : 'income';
            $amountCents = abs($deltaCents);

            $entry = EaEntry::create([
                'brand' => $brand,
                'year' => $year,
                'month' => 12,
                'day' => 31,
                'direction' => $direction,
                'kind_type' => 'AfA',
                'category' => 'AfA',
                'description' => sprintf('Änderungsbeleg Nutzungseinlage %s %d', $asset->name, $year),
                'e1a_code' => '9130',
                'business_share' => 100,
                'amount_cents' => $amountCents,
                'business_amount_cents' => $amountCents,
                'receipt_no' => $amendmentNo,
                'external_id' => $externalId,
                'note' => sprintf(
                    'Nutzungsanteil auf %d %% geändert: %s von %s auf %s. Ursprungsbeleg %s bleibt unverändert.',
                    $share,
                    $direction === 'expense' ? 'Ausgabe' : 'Einnahme',
                    PersistedMoney::formatEuroCents($currentCents),
                    PersistedMoney::formatEuroCents($targetCents),
                    (string) $locked->nutzungseinlage_beleg_no,
                ),
            ]);

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'nutzungseinlage_beleg_amended',
                'subject_type' => 'ea_asset',
                'subject_id' => $asset->id,
                'payload' => [
                    'year' => $year,
                    'month' => 12,
                    'affected_months' => [['year' => $year, 'month' => 12]],
                    'nutzungseinlage_beleg_no' => $locked->nutzungseinlage_beleg_no,
                    'amendment_no' => $amendmentNo,
                    'previous_amount_cents' => $currentCents,
                    'amount_cents' => $targetCents,
                    'entry_delta_cents' => $deltaCents,
                    'entry_id' => $entry->id,
                    'description' => sprintf('Änderungsbeleg für %d erstellt.', $year),
                ],
            ]);
            $this->auditBooking('ea_asset', (int) $asset->id, $year, $entry, $amendmentNo);

            return [
                'mode' => 'amended',
                'beleg' => $this->belege->serialize($locked),
                'amendment_no' => $amendmentNo,
                'entry_delta_cents' => $deltaCents,
            ];
        });
    }

    /** #465: derselbe Prädikat wie intern — ein Änderungsbeleg sperrt die Eintragejahr-Ausnahme. */
    public function hasAmendments(EaAsset $asset, int $year): bool
    {
        return EaEntry::forCurrentBrand()
            ->where('external_id', 'like', $this->amendmentPrefix($asset, $year).'%')
            ->exists();
    }

    /** Summe der bereits gebuchten Änderungen, vorzeichenbehaftet in Cent. */
    private function amendedDeltaCents(EaAsset $asset, int $year): int
    {
        $sum = 0;
        $entries = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', $this->amendmentPrefix($asset, $year).'%')
            ->get(['direction', 'amount_cents']);

        foreach ($entries as $entry) {
            $amount = (int) $entry->amount_cents;
            $sum += $entry->direction === 'income' ? -$amount : $amount;
        }

        return $sum;
    }

    private function amendmentPrefix(EaAsset $asset, int $year): string
    {
        return self::AMENDMENT_EXTERNAL_PREFIX.$asset->getKey().':'.$year.':';
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeGroupBeleg(EaAssetGroupYear $row): array
    {
        return [
            'year' => (int) $row->year,
            'nutzungseinlage_beleg_no' => $row->nutzungseinlage_beleg_no,
            'theoretical_depreciation_cents' => $row->theoretical_depreciation_cents === null
                ? null : (int) $row->theoretical_depreciation_cents,
            'usage_percent' => $row->usage_percent === null ? null : (int) $row->usage_percent,
            'nutzungseinlage_beleg_cents' => $row->nutzungseinlage_beleg_cents === null
                ? null : (int) $row->nutzungseinlage_beleg_cents,
            'nutzungseinlage_beleg_created_at' => $row->nutzungseinlage_beleg_created_at?->toIso8601String(),
        ];
    }
}

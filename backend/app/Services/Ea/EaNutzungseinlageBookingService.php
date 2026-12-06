<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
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
 */
final class EaNutzungseinlageBookingService
{
    public function __construct(
        private readonly EaNutzungseinlageBelegService $belege = new EaNutzungseinlageBelegService,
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

            $cents = (int) $locked->nutzungseinlage_beleg_cents;
            if ($cents <= 0) {
                return ['entry' => null, 'already_booked' => false];
            }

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
                'receipt_no' => (string) $locked->nutzungseinlage_beleg_no,
                'note' => 'Automatische AfA-Buchung der Nutzungseinlage '.$asset->name
                    .' aus dem Beleg '.(string) $locked->nutzungseinlage_beleg_no.'.',
            ]);

            $locked->forceFill([
                'ea_entry_id' => $entry->id,
                'booked_at' => now(),
                'status' => 'booked',
            ])->save();
            $this->auditBooking('ea_asset', (int) $asset->id, $year, $entry, $locked->nutzungseinlage_beleg_no);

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

            $cents = (int) $locked->nutzungseinlage_beleg_cents;
            if ($cents <= 0) {
                return [
                    'entry' => null,
                    'already_booked' => false,
                    'nutzungseinlage_beleg' => $this->serializeGroupBeleg($locked),
                ];
            }

            // Bestandsnummern (u. a. `EBG-<groupId>-<Jahr>`) bleiben die
            // Belegnummer der Buchung; neue Nummern stammen aus Kreis `ne`.
            $belegNo = $locked->nutzungseinlage_beleg_no !== null && $locked->nutzungseinlage_beleg_no !== ''
                ? (string) $locked->nutzungseinlage_beleg_no
                : 'GR-'.$group->id;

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
                    .' aus dem Beleg '.$belegNo.'.',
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
                && $asset->years()->where('year', $year)
                    ->whereNull('ea_entry_id')->where('status', '!=', 'booked')->exists())
            ->values()
            ->all();

        $groups = EaAssetGroup::forCurrentBrand()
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
                'receipt_no' => (string) $beleg['nutzungseinlage_beleg_no'],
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
                'receipt_no' => (string) ($belegNo ?? ''),
                'amount_cents' => (int) $entry->amount_cents,
                'description' => sprintf('Abschreibung (Nutzungseinlage) für %d gebucht.', $year),
            ],
        ]);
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

<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\EaYear;
use App\Ea\Support\EaAssetPositionKey;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Carbon\Carbon;

/**
 * EAR · Abrechnung einer Anlagegruppe als EINER Einheit (Portal #57).
 *
 * Der Betriebsanteil liegt am Gruppenstamm und überschreibt den Anteil der
 * Mitglieder. Betriebliche Gruppen erzeugen genau EINE Entnahme-Einnahme
 * (KZ 9040, EUE-055) über die Summe der Anschaffungskosten; private Gruppen
 * erzeugen genau EINEN Beleg der Nutzungseinlage je Jahr über die summierten AfA-Beträge der
 * abschreibbaren Mitglieder (D-128: ohne Grund und Boden), kumuliert begrenzt
 * auf deren Anschaffungskosten. Seit D-133 trägt dieses Gruppenjahr zusätzlich
 * die eine AfA-Ausgabe-Buchung (`ea_entry_id` aus V091).
 *
 * Belege bleiben an den einzelnen Gütern. Alle Beträge sind ganze Cent.
 */
final class EaAssetGroupService
{
    public const RECEIPT_PREFIX = 'GR-';

    /** D-89: eine Gruppe mit gebuchtem Jahr ist gegen Änderungen gesperrt. */
    public const BOOKED_GROUP_MESSAGE = 'Eine Anlagegruppe mit gebuchtem Jahr darf nicht geändert werden.';

    public function __construct(
        private readonly EaEntnahmeService $entnahmeService = new EaEntnahmeService,
        private readonly EaNutzungseinlageBelegService $nutzungseinlageBelegService = new EaNutzungseinlageBelegService,
        private readonly EaNumberSequenceService $sequences = new EaNumberSequenceService,
    ) {}

    /**
     * @param  int|null  $horizon  Zieljahr eines Jahreswechsels; die Gruppe erhält
     *                             Jahreszeilen mindestens bis
     *                             `max(LAST_PINNED, laufendes Buchungsjahr,
     *                             jüngste vorhandene Zeile)` und nach oben
     *                             erweitert durch dieses Zieljahr.
     */
    public function sync(EaAssetGroup $group, ?int $horizon = null): void
    {
        $members = $group->assets()->get()->all();

        // Eine geleerte Gruppe ist keine Abrechnungseinheit mehr: sonst
        // verbliebe nach einem Gruppenwechsel eine 0-Cent-Entnahme der alten
        // Gruppe (Regressionsfall Portal #59).
        if ($members === []) {
            EaEntry::forCurrentBrand()
                ->where('receipt_no', self::RECEIPT_PREFIX.$group->id)
                ->where('kind_type', 'Entnahme')
                ->delete();
            $group->years()->delete();

            return;
        }

        $totalCost = array_sum(array_map(static fn (EaAsset $a): int => (int) $a->cost_cents, $members));
        $businessPercent = (int) $group->business_share;
        $privatePercent = 100 - $businessPercent;

        $this->syncEntnahme($group, $totalCost, $businessPercent, $privatePercent);
        $this->syncNutzungseinlageBelege($group, $members, $businessPercent, $horizon);
    }

    /**
     * Ein grouped asset wird aus der Einzelabrechnung genommen: eine bereits
     * automatisch erzeugte Entnahme und einzelne Belege der Nutzungseinlage werden entfernt.
     * Gebuchte Jahre machen eine Zuordnung unzulässig (fail closed).
     */
    public function assertAssignable(EaAsset $asset): void
    {
        if ($asset->years()->where('status', 'booked')->exists()) {
            throw new \InvalidArgumentException(
                'Anlagegut mit gebuchtem Jahr kann keiner Gruppe zugeordnet werden.'
            );
        }
    }

    /**
     * D-89 (fail closed): eine Änderung des Gruppenanteils oder der
     * Mitgliedschaft ist unzulässig, sobald ein aktuelles Mitglied ein
     * gebuchtes Jahr hat. `assertAssignable` schützt nur die Zuordnung
     * einzelner Güter; dieser Guard schützt die Gruppe selbst.
     */
    public function hasBookedYear(EaAssetGroup $group): bool
    {
        if ($group->assets()
            ->whereHas('years', static fn ($query) => $query->where('status', 'booked'))
            ->exists()) {
            return true;
        }

        // D-133: das Gruppenjahr selbst ist seit V091 Buchungsträger. Eine
        // gebuchte Gruppe bleibt auch dann unveränderlich, wenn keines ihrer
        // Mitglieder eine gebuchte Jahreszeile trägt.
        return $group->years()->whereNotNull('ea_entry_id')->exists()
            || $group->years()->where('status', 'booked')->exists();
    }

    public function assertGroupMutable(EaAssetGroup $group): void
    {
        if ($this->hasBookedYear($group)) {
            throw new \InvalidArgumentException(self::BOOKED_GROUP_MESSAGE);
        }
    }

    public function detach(EaAsset $asset): void
    {
        $this->removeIndividualBookkeeping($asset);
    }

    /**
     * @param  bool  $preserveNutzungseinlageBelege  #226: bei einer Nutzungseinlage sind
     *                                               bereits dokumentierte Jahre final;
     *                                               ihre Felder des Belegs der Nutzungseinlage bleiben stehen.
     */
    public function removeIndividualBookkeeping(EaAsset $asset, bool $preserveNutzungseinlageBelege = false): void
    {
        $query = EaEntry::forCurrentBrand()
            ->where('receipt_no', $asset->invoice_no)
            ->where('kind_type', 'Entnahme');

        // Portal #59: Split-Geschwister teilen dieselbe Belegnummer. Ohne
        // Positionsschlüssel würde das Gruppieren eines Guts die Entnahmen
        // seiner ungruppierten Geschwister mitlöschen.
        $positionKey = EaAssetPositionKey::forAsset($asset);
        if ($positionKey !== null) {
            $query->where('description', 'like', '% (Position '.$positionKey.')');
        }

        $query->delete();

        if (! $preserveNutzungseinlageBelege) {
            $asset->years()->update([
                'nutzungseinlage_beleg_no' => null,
                'theoretical_depreciation_cents' => null,
                'usage_percent' => null,
                'nutzungseinlage_beleg_cents' => null,
                'nutzungseinlage_beleg_created_at' => null,
            ]);
        }
    }

    /**
     * Nach dem Trennen gilt wieder die Einzelabrechnung (D-89, Portal #59).
     * Die Dienste sind idempotent: es entsteht keine zweite Entnahme und kein
     * zweiter Beleg der Nutzungseinlage für dasselbe Gut.
     */
    public function restoreIndividualBookkeeping(EaAsset $asset): void
    {
        $asset = $asset->refresh();

        // Portal #59: mehrere Positionen teilen eine Belegnummer; der
        // Positionsschlüssel aus der Pivot hält ihre Entnahmen getrennt.
        $this->entnahmeService->createForAsset($asset, EaAssetPositionKey::forAsset($asset));

        if ($asset->isNutzungseinlage()) {
            foreach ($asset->years as $year) {
                $this->nutzungseinlageBelegService->createForYear($asset, $year);
            }
        }
    }

    private function syncEntnahme(EaAssetGroup $group, int $totalCost, int $businessPercent, int $privatePercent): void
    {
        $receiptNo = self::RECEIPT_PREFIX.$group->id;
        $query = EaEntry::forCurrentBrand()
            ->where('receipt_no', $receiptNo)
            ->where('kind_type', 'Entnahme');

        // Nur betriebliche Gruppen buchen die EUE-055-Entnahme. Private
        // Gruppen (≤ 50 % betrieblich, D-130) dokumentieren mit dem Beleg der Nutzungseinlage.
        if ($businessPercent <= 50 || $privatePercent <= 0) {
            $query->delete();

            return;
        }

        $cents = Share::apply($totalCost, $privatePercent);
        $existing = $query->first();

        if ($existing !== null) {
            $existing->update(['amount_cents' => $cents, 'business_amount_cents' => $cents]);

            return;
        }

        $date = Carbon::parse($group->created_at ?? now());
        EaEntry::create([
            'brand' => $group->brand,
            'year' => (int) $date->format('Y'),
            'month' => (int) $date->format('n'),
            'day' => (int) $date->format('j'),
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme Anlagegruppe: '.$group->name,
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
            'receipt_no' => $receiptNo,
            'note' => sprintf('Automatische Entnahme Anlagegruppe #57 (%d %% privat)', $privatePercent),
        ]);
    }

    /**
     * D-128: nur abschreibbare Mitglieder tragen Basis, Startjahr und Obergrenze
     * der fiktiven Gruppen-AfA. Grund und Boden bleibt außen vor; sein
     * Anschaffungswert zählt weiterhin nur für die Entnahme.
     *
     * @param  list<EaAsset>  $members
     */
    private function syncNutzungseinlageBelege(
        EaAssetGroup $group,
        array $members,
        int $businessPercent,
        ?int $horizon = null,
    ): void {
        $depreciable = array_values(array_filter(
            $members,
            static fn (EaAsset $member): bool => ($member->asset_kind ?? EaAsset::KIND_MOVABLE) !== EaAsset::KIND_LAND,
        ));

        // Ohne abschreibbares Mitglied gibt es keinen Träger des Belegs der Nutzungseinlage. Alte
        // Zeilen werden entfernt, statt sie stillschweigend stehen zu lassen
        // (z. B. wenn das einzige Mitglied zu Grund und Boden wird). D-130:
        // 50 % ist eine Nutzungseinlage; erst > 50 % ist die Gruppe betrieblich.
        if ($businessPercent > 50 || $depreciable === []) {
            $group->years()->delete();

            return;
        }

        $calculator = new DepreciationCalculator(new RuleValues);
        $depreciableCost = array_sum(array_map(static fn (EaAsset $a): int => (int) $a->cost_cents, $depreciable));
        $firstYear = min(array_map(static fn (EaAsset $a): int => (int) $a->purchase_date->format('Y'), $depreciable));
        // Der Träger des Belegs der Nutzungseinlage reicht mindestens bis zum laufenden
        // Buchungsjahr (und bis zum letzten Regeljahr), wird durch das Zieljahr
        // eines späteren Jahreswechsels nach oben erweitert und kürzt nie eine
        // bereits vorhandene Zeile: `sync()` läuft auch ohne Zieljahr (z. B. aus
        // dem Gruppen-Update) und würde sonst einen früheren Jahreswechsel
        // zurückdrehen. Deshalb gehört das Bestands-Maximum in den Horizont.
        $lastYear = max(
            $horizon ?? 0,
            EaYear::LAST_PINNED,
            EaYear::currentOrLast(),
            (int) $group->years()->max('year'),
        );
        $cumulative = 0;
        // D-130: vorhandene Zeilen sind sichtbar und werden nie wegen der
        // Obergrenze gelöscht. Nur Zeilen, die die Schleife neu berechnet,
        // ändern ihre Beträge.
        $existingByYear = $group->years()->get()->keyBy('year');
        // Zeilen vor dem ersten Anschaffungsjahr sind veraltet und werden
        // entfernt; Zeilen ab `$firstYear` bleiben auch jenseits der
        // Obergrenze sichtbar (D-130).
        $keptIds = $existingByYear
            ->filter(static fn (EaAssetGroupYear $row, int $year): bool => $year >= $firstYear)
            ->pluck('id')->all();

        for ($year = $firstYear; $year <= $lastYear; $year++) {
            // Jedes Mitglied trägt nur in seinen eigenen Planjahren bei —
            // bewegliche Güter mit Halbjahresregel im Anschaffungsjahr (D-130).
            $annual = $this->annualContributionCents($depreciable, $year, $calculator);

            if ($annual <= 0) {
                continue;
            }

            $uncapped = Share::apply($annual, $businessPercent);
            $remaining = $depreciableCost - $cumulative;

            if ($remaining <= 0) {
                // Kein Bedarf mehr, aber die existing Zeile bleibt sichtbar.
                continue;
            }

            if ($uncapped > $remaining) {
                // Nur bei Überschuss kappen; eine exakt passende Rate bleibt
                // die Summe der Mitglieds-AfA (theoretische AfA).
                $nutzungseinlageBeleg = $remaining;
                $theoretical = $calculator->depreciationForNutzungseinlageBelegCents($nutzungseinlageBeleg, $businessPercent);
                if ($theoretical <= 0) {
                    // Fail closed: kein ganzzahliger Betrag reproduziert den Rest.
                    continue;
                }
            } else {
                $nutzungseinlageBeleg = $uncapped;
                $theoretical = $annual;
            }

            $row = $existingByYear->get($year);
            // D-133: ein gebuchtes Gruppenjahr ist final. Weder Beträge noch
            // Belegnummer oder Buchungsverknüpfung werden bei einem späteren
            // `sync()` neu berechnet; nur der Verbrauch zählt weiter mit.
            if ($row !== null && ($row->ea_entry_id !== null || $row->status === 'booked')) {
                $cumulative += (int) $row->nutzungseinlage_beleg_cents;
                $keptIds[] = $row->id;

                continue;
            }

            if ($row === null) {
                $row = EaAssetGroupYear::firstOrCreate(
                    ['ea_asset_group_id' => $group->id, 'year' => $year],
                    [
                        'brand' => $group->brand,
                        'depreciation_cents' => $theoretical,
                        'book_value_cents' => max($depreciableCost - $cumulative - $nutzungseinlageBeleg, 0),
                    ],
                );
            }

            // Die Beträge werden bei jeder Änderung der Mitgliedschaft oder
            // des Anteils neu berechnet; Belegnummer und Erstellungszeitpunkt
            // bleiben stabil. Der Buchwert läuft auf 0 statt auf 1 ct.
            $cumulative += $nutzungseinlageBeleg;
            $row->forceFill([
                'depreciation_cents' => $theoretical,
                'book_value_cents' => max($depreciableCost - $cumulative, 0),
                // Bestandsnummern (u. a. `EBG-<groupId>-<Jahr>`) bleiben byte-identisch.
                // Nur neue Zeilen erhalten eine Nummer aus dem Kreis `ne`.
                'nutzungseinlage_beleg_no' => $row->nutzungseinlage_beleg_no !== null
                    && $row->nutzungseinlage_beleg_no !== ''
                        ? $row->nutzungseinlage_beleg_no
                        : sprintf('NE-%d-%s', $year, EaNumberSequenceService::format(
                            $this->sequences->next(BrandRegistry::normalizeId($group->brand) ?? BrandRegistry::currentId(), 'ne', $year),
                        )),
                'theoretical_depreciation_cents' => $theoretical,
                'usage_percent' => $businessPercent,
                'nutzungseinlage_beleg_cents' => $nutzungseinlageBeleg,
                'nutzungseinlage_beleg_created_at' => $row->nutzungseinlage_beleg_created_at ?? now(),
            ])->save();

            $keptIds[] = $row->id;
        }

        // Nur echte Scope-Wechsel und Gruppen ohne abschreibbares Mitglied
        // entfernen Zeilen (siehe Guard oben); die Obergrenze tut es nicht.
        $group->years()->whereNotIn('id', $keptIds)->delete();
    }

    /**
     * Fiktive AfA aller abschreibbaren Mitglieder in einem Kalenderjahr.
     *
     * @param  list<EaAsset>  $members
     */
    private function annualContributionCents(array $members, int $year, DepreciationCalculator $calculator): int
    {
        $annual = 0;

        foreach ($members as $member) {
            $purchase = $member->purchase_date;
            $purchaseYear = (int) $purchase->format('Y');

            if ($year < $purchaseYear) {
                continue;
            }

            if (($member->asset_kind ?? EaAsset::KIND_MOVABLE) === EaAsset::KIND_BUILDING) {
                // D-128: Gebäude folgen ihrem festen Satzplan — inklusive
                // halbem Satz im Anschaffungsjahr und Rest im letzten Jahr.
                $plan = $calculator->buildingPlan(
                    (int) $member->cost_cents,
                    (int) $member->building_rate_per_10000,
                    (int) $purchase->format('n'),
                );
                $annual += (int) ($plan[$year - $purchaseYear]['depreciation_cents'] ?? 0);

                continue;
            }

            $life = (int) $member->useful_life_years;
            if ($life > 0) {
                // D-130: Halbjahresregel auch im Gruppenbeitrag des
                // Anschaffungsjahres, dieselbe Rate wie beim Einzelgut.
                $annual += $calculator->linearAnnualCents(
                    (int) $member->cost_cents,
                    $life,
                    (int) $purchase->format('n'),
                    $year === $purchaseYear,
                );
            }
        }

        return $annual;
    }
}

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
use Illuminate\Support\Facades\DB;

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
        // D-136: gebuchte Gruppenjahre und ihre Buchungen sind Nachweis und
        // bleiben byte-identisch. Neu geplant werden nur offene Jahre.
        $preserveBooked = $this->hasBookedYear($group);

        // Eine geleerte Gruppe ist keine Abrechnungseinheit mehr: sonst
        // verbliebe nach einem Gruppenwechsel eine 0-Cent-Entnahme der alten
        // Gruppe (Regressionsfall Portal #59).
        if ($members === []) {
            if (! $preserveBooked) {
                EaEntry::forCurrentBrand()
                    ->where('receipt_no', self::RECEIPT_PREFIX.$group->id)
                    ->where('kind_type', 'Entnahme')
                    ->delete();
            }
            $this->deleteUnbookedYears($group);

            return;
        }

        $totalCost = array_sum(array_map(static fn (EaAsset $a): int => (int) $a->cost_cents, $members));
        $businessPercent = (int) $group->business_share;
        $privatePercent = 100 - $businessPercent;

        $this->syncEntnahme($group, $totalCost, $businessPercent, $privatePercent, $preserveBooked);
        $this->syncNutzungseinlageBelege($group, $members, $businessPercent, $horizon);
    }

    /** Gebuchte Jahre bleiben als Nachweis stehen; nur offene Zeilen weichen. */
    private function deleteUnbookedYears(EaAssetGroup $group): void
    {
        $group->years()
            ->whereNull('ea_entry_id')
            ->where(static function ($query): void {
                $query->whereNull('status')->orWhere('status', '!=', 'booked');
            })
            ->delete();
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
     * D-89/D-136 (fail closed): eine Änderung der Mitgliedschaft oder des
     * Namens ist unzulässig, sobald ein aktuelles Mitglied ein gebuchtes Jahr
     * hat. Eine reine Anteilsänderung ist dagegen erlaubt; sie schreibt keine
     * gebuchten Zeilen um, sondern wird nur auditiert und macht die Monate
     * ihrer Buchungswirkung dirty. `assertAssignable` schützt nur die Zuordnung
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

    /**
     * D-136: die Monate der Buchungswirkung einer Anteilsänderung. Nutzungseinlage
     * wirkt im Dezember des Buchungsjahrs, Betriebsgut im AV im Januar des
     * Folgejahrs; ein unterjähriger Wechsel trifft zusätzlich den laufenden
     * Monat. Ein Wechsel zwischen beiden Welten erzeugt beide Folgen.
     *
     * Diese Zuordnung ist die einzige Quelle für den Audit-Payload und für die
     * Dirty-Markierung des zentralen Monats-Guards.
     *
     * @return list<array{year: int, month: int}>
     */
    public function affectedMonths(EaAssetGroup $group, ?int $oldShare, int $newShare): array
    {
        $months = [];
        $add = static function (int $year, int $month) use (&$months): void {
            foreach ($months as $existing) {
                if ($existing['year'] === $year && $existing['month'] === $month) {
                    return;
                }
            }
            $months[] = ['year' => $year, 'month' => $month];
        };

        $group->loadMissing('years', 'assets');
        $bookedYears = [];
        foreach ($group->years as $row) {
            if ($row->ea_entry_id !== null || $row->status === 'booked') {
                $bookedYears[] = (int) $row->year;
            }
        }
        foreach ($group->assets as $asset) {
            foreach ($asset->years as $row) {
                if ($row->ea_entry_id !== null || $row->status === 'booked') {
                    $bookedYears[] = (int) $row->year;
                }
            }
        }
        $bookedYears = array_values(array_unique($bookedYears));

        $nowYear = (int) now()->format('Y');
        $nowMonth = (int) now()->format('n');
        $shares = array_unique(array_filter(
            [$oldShare, $newShare],
            static fn (?int $share): bool => $share !== null,
        ));

        // Der laufende Monat ist immer dabei: Anteile können unterjährig
        // wechseln und werden dem jeweiligen Buchungsmonat zugeordnet.
        $add($nowYear, $nowMonth);

        foreach ($shares as $share) {
            if ((int) $share <= 50) {
                foreach ($bookedYears as $year) {
                    $add($year, 12);
                }
                $add($nowYear, 12);
            } else {
                foreach ($bookedYears as $year) {
                    $add($year + 1, 1);
                }
                $add($nowYear + 1, 1);
            }
        }

        return $months;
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
        // Portal #59: Split-Geschwister teilen dieselbe Belegnummer. Ohne
        // Positionsschlüssel würde das Gruppieren eines Guts die Entnahmen
        // seiner ungruppierten Geschwister mitlöschen. #384: neue Entnahmen
        // hängen am stabilen `external_id`, Altzeilen an der Belegnummer —
        // die Entnahme-Abfrage des Entnahme-Dienstes kennt beide.
        $positionKey = EaAssetPositionKey::forAsset($asset);

        EaEntnahmeService::entriesForAsset($asset, $positionKey)->delete();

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

    private function syncEntnahme(
        EaAssetGroup $group,
        int $totalCost,
        int $businessPercent,
        int $privatePercent,
        bool $preserveBooked,
    ): void {
        $receiptNo = self::RECEIPT_PREFIX.$group->id;
        $query = EaEntry::forCurrentBrand()
            ->where('receipt_no', $receiptNo)
            ->where('kind_type', 'Entnahme');

        // Nur betriebliche Gruppen buchen die EUE-055-Entnahme. Private
        // Gruppen (≤ 50 % betrieblich, D-130) dokumentieren mit dem Beleg der Nutzungseinlage.
        if ($businessPercent <= 50 || $privatePercent <= 0) {
            if (! $preserveBooked) {
                $query->delete();
            }

            return;
        }

        $cents = Share::apply($totalCost, $privatePercent);
        $existing = $query->first();

        if ($existing !== null) {
            // D-136: eine bereits gebuchte Entnahme ist Nachweis; ihr Betrag
            // wird nicht nachträglich auf den neuen Anteil umgerechnet.
            if (! $preserveBooked) {
                $existing->update(['amount_cents' => $cents, 'business_amount_cents' => $cents]);
            }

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
     * #384: Abschlussvorbereitung einer privaten Gruppe. Die Nummer kommt aus
     * demselben Kreis `ne` wie die Einzelgüter; eine vorhandene Nummer und ein
     * 0-%-Anteil verhindern jede Zählerbewegung.
     */
    public function allocateForYear(EaAssetGroup $group, EaAssetGroupYear $year): ?string
    {
        if ((int) $group->business_share <= 0) {
            return null;
        }

        return DB::transaction(function () use ($group, $year): ?string {
            $locked = EaAssetGroupYear::forCurrentBrand()
                ->whereKey($year->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->nutzungseinlage_beleg_no !== null && $locked->nutzungseinlage_beleg_no !== '') {
                return null;
            }

            if ((int) ($locked->usage_percent ?? 0) <= 0) {
                return null;
            }

            $brand = BrandRegistry::normalizeId($group->brand) ?? BrandRegistry::currentId();
            $number = $this->sequences->next($brand, 'ne', (int) $locked->year);
            $belegNo = sprintf('NE-%d-%s', (int) $locked->year, EaNumberSequenceService::format($number));

            $locked->forceFill(['nutzungseinlage_beleg_no' => $belegNo])->save();

            return $belegNo;
        });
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
            // D-136: gebuchte Gruppenjahre samt Buchungsverknüpfung bleiben
            // byte-identisch; nur offene Zeilen weichen dem neuen Scope.
            $this->deleteUnbookedYears($group);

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
            // #383: bei genau 0 % gibt es auch für eine private Gruppe keinen
            // Beleg der Nutzungseinlage — weder Nummer noch Erstellungszeitpunkt.
            // #384: eine vorhandene Nummer bleibt byte-identisch; eine fehlende
            // vergibt erst die Abschlussvorbereitung.
            $belegNo = $row->nutzungseinlage_beleg_no;
            $belegCreatedAt = $row->nutzungseinlage_beleg_created_at;
            if ($businessPercent > 0) {
                $belegCreatedAt ??= now();
            }

            $row->forceFill([
                'depreciation_cents' => $theoretical,
                'book_value_cents' => max($depreciableCost - $cumulative, 0),
                'nutzungseinlage_beleg_no' => $belegNo,
                'theoretical_depreciation_cents' => $theoretical,
                'usage_percent' => $businessPercent,
                'nutzungseinlage_beleg_cents' => $nutzungseinlageBeleg,
                'nutzungseinlage_beleg_created_at' => $belegCreatedAt,
            ])->save();

            $keptIds[] = $row->id;
        }

        // Nur echte Scope-Wechsel und Gruppen ohne abschreibbares Mitglied
        // entfernen Zeilen (siehe Guard oben); die Obergrenze tut es nicht.
        // Gebuchte Zeilen sind immer dabei und bleiben unangetastet.
        $group->years()
            ->whereNotIn('id', $keptIds)
            ->whereNull('ea_entry_id')
            ->where(static function ($query): void {
                $query->whereNull('status')->orWhere('status', '!=', 'booked');
            })
            ->delete();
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

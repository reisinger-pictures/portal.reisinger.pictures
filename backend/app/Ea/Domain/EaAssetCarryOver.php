<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Parity\RuleValues;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Services\Ea\EaNutzungseinlageBelegService;

/**
 * EAR · idempotenter Jahreswechsel der Anlagenverzeichnisse (D-85).
 *
 * Für jedes aktive Anlagegut der Marke, das im Zieljahr noch keine Zeile hat,
 * wird genau die Zeile des bereits berechneten AfA-Plans angelegt, die
 * `writePlan()` auch erzeugt hätte. Vorhandene Zeilen — insbesondere gebuchte
 * Jahre — werden nie verändert; veräußerte Güter werden übersprungen.
 * Alle Beträge bleiben ganze Cent.
 */
final class EaAssetCarryOver
{
    public function __construct(
        private readonly DepreciationCalculator $calculator = new DepreciationCalculator(new RuleValues),
        private readonly EaNutzungseinlageBelegService $nutzungseinlageBelegService = new EaNutzungseinlageBelegService,
    ) {}

    /**
     * @return int Anzahl der neu angelegten Jahreszeilen
     */
    public function carryOver(int $targetYear, string $brand): int
    {
        $created = 0;

        EaAsset::where('brand', $brand)
            ->where('status', 'active')
            ->whereNull('disposed_on')
            ->orderBy('id')
            ->chunkById(500, function ($assets) use ($targetYear, $brand, &$created): void {
                foreach ($assets as $asset) {
                    if ($this->carryOverAsset($asset, $targetYear, $brand)) {
                        $created++;
                    }
                }
            });

        return $created;
    }

    private function carryOverAsset(EaAsset $asset, int $targetYear, string $brand): bool
    {
        $planRow = $this->planRow($asset, $targetYear);

        if ($planRow === null) {
            return false;
        }

        // D-89: Folgejahre werden aus dem effektiven Anteil geschrieben.
        $effectiveShare = $asset->effectiveBusinessShare();
        $privatePercent = 100 - $effectiveShare;
        $depreciationCents = (int) $planRow['depreciation_cents'];
        $privateCents = Share::apply($depreciationCents, $privatePercent);

        $fields = [
            'brand' => $brand,
            // D-131: bei genau 50 % ist der gespeicherte Verzeichniswert
            // maßgeblich; eine Altzeile ohne Scope wird aus dem Anteil abgeleitet.
            'scope' => $asset->resolvedScope(),
            'carry_over_from_year' => $targetYear - 1,
            'method' => $planRow['method'],
            'depreciation_cents' => $depreciationCents,
            'book_value_cents' => (int) $planRow['book_value_cents'],
            'private_use_percent' => $privatePercent,
            'private_use_cents' => $privateCents,
            'business_use_cents' => $depreciationCents - $privateCents,
            'status' => 'planned',
        ];

        // D-130: die gekappte Zeile des Belegs der Nutzungseinlage wird mit ihrem Beleg der Nutzungseinlage
        // gespeichert; `createForYear()` übernimmt gespeicherte Werte.
        if (array_key_exists('nutzungseinlage_beleg_cents', $planRow)) {
            $fields['usage_percent'] = $effectiveShare;
            $fields['theoretical_depreciation_cents'] = $depreciationCents;
            $fields['nutzungseinlage_beleg_cents'] = $planRow['nutzungseinlage_beleg_cents'];
        }

        $row = EaAssetYear::firstOrCreate(
            ['ea_asset_id' => $asset->id, 'year' => $targetYear],
            $fields,
        );

        // D-85/EUE-055: der Beleg der Nutzungseinlage des privaten Verzeichnisses entsteht
        // automatisch mit der neuen Jahreszeile, ohne Benutzeraktion.
        if ($row->wasRecentlyCreated
            && ($row->scope ?? $asset->resolvedScope()) === 'nutzungseinlage'
            && $asset->ea_asset_group_id === null) {
            $this->nutzungseinlageBelegService->createForYear($asset, $row);
        }

        return $row->wasRecentlyCreated;
    }

    /**
     * @return array{method: string, depreciation_cents: int, book_value_cents: int, nutzungseinlage_beleg_cents?: int}|null
     */
    private function planRow(EaAsset $asset, int $targetYear): ?array
    {
        $kind = $asset->asset_kind ?? EaAsset::KIND_MOVABLE;

        // D-128: Grund und Boden hat keinen AfA-Plan; ein Jahreswechsel legt
        // dort nie eine Zeile an. Gebäude folgen ihrem festen Jahressatz und
        // laufen nicht über die Nutzungsdauer hinaus fort.
        if ($kind === EaAsset::KIND_LAND) {
            return null;
        }

        $purchaseYear = (int) $asset->purchase_date->format('Y');
        $month = (int) $asset->purchase_date->format('n');
        $cost = (int) $asset->cost_cents;
        $life = (int) $asset->useful_life_years;

        // Ein vollzogener Wechsel liegt nicht mehr als vollständiger Plan vor;
        // hier ist der im Vorjahr gespeicherte Restbuchwert die einzige gültige
        // Basis. `years()` sortiert bereits aufsteigend, deshalb wird die
        // Vorgängerzeile ausdrücklich über das Zieljahr gesucht — eine Lücke
        // bedeutet, dass die Reihe nicht fortgeführt wird. Es wird nichts aus
        // gebuchten Jahren umgeschrieben.
        if ($asset->switched_to_linear_at !== null) {
            $previous = $asset->years()->where('year', $targetYear - 1)->first();

            if ($previous === null) {
                return null;
            }

            // #464: remaining CALENDAR years incl. the stub of a switched
            // Jul–Dec purchase (shared calculator helper, no nominal math).
            $totalCalendarYears = $this->calculator->degressiveCalendarYears(
                $cost,
                $life,
                (int) $asset->degressive_rate,
                $month,
            );
            $remainingYears = $totalCalendarYears - ($targetYear - $purchaseYear);
            if ($remainingYears <= 0) {
                return null;
            }

            $remaining = $this->calculator->linearPlan((int) $previous->book_value_cents, $remainingYears, 1);
            $row = $remaining[0] ?? null;

            return $row === null ? null : [
                'method' => $row['method'],
                'depreciation_cents' => (int) $row['depreciation_cents'],
                'book_value_cents' => (int) $row['book_value_cents'],
            ];
        }

        // D-130: Nutzungseinlagen werden bis zum Verbrauch der kumulierten
        // Belege der Nutzungseinlage fortgeschrieben. Der Plan beginnt direkt im Zieljahr;
        // ohne weitere Zeile ist die Reihe beendet.
        $effectiveShare = $asset->effectiveBusinessShare();
        $istNutzungseinlage = $asset->isNutzungseinlage();

        // D-130: nur mit einem Anteil > 0 % gibt es Belege der Nutzungseinlage, die der Plan
        // verbraucht. Bei 0 % bleibt der endliche Festplan wie beim Betriebsgut
        // ab Anschaffungsjahr indexiert.
        $usesConsumptionPlan = $istNutzungseinlage && $effectiveShare > 0 && $kind !== EaAsset::KIND_BUILDING;

        if ($kind === EaAsset::KIND_BUILDING) {
            $plan = $this->calculator->buildingPlan($cost, (int) $asset->building_rate_per_10000, $month);
        } elseif ($usesConsumptionPlan) {
            $openingNutzungseinlageBeleg = 0;
            foreach ($asset->years()->get() as $priorYear) {
                if ((int) $priorYear->year >= $targetYear) {
                    continue;
                }
                $openingNutzungseinlageBeleg += $priorYear->nutzungseinlage_beleg_cents !== null
                    ? (int) $priorYear->nutzungseinlage_beleg_cents
                    : Share::apply((int) $priorYear->depreciation_cents, $effectiveShare);
            }
            $plan = $this->calculator->linearPlanUntilConsumed(
                $cost,
                $life,
                $month,
                $effectiveShare,
                // 1-basiertes relatives Jahr ab Anschaffung (Anschaffungsjahr = 1).
                $targetYear - $purchaseYear + 1,
                $openingNutzungseinlageBeleg,
            );
        } else {
            $plan = $asset->method === DepreciationCalculator::METHOD_DEGRESSIVE
                ? $this->calculator->degressivePlan($cost, $life, (int) $asset->degressive_rate, $month)
                : $this->calculator->linearPlan($cost, $life, $month);
        }

        $row = $usesConsumptionPlan
            ? ($plan[0] ?? null)
            : ($plan[$targetYear - $purchaseYear] ?? null);

        if ($row === null) {
            return null;
        }

        $result = [
            'method' => $row['method'],
            'depreciation_cents' => (int) $row['depreciation_cents'],
            'book_value_cents' => (int) $row['book_value_cents'],
        ];
        if (array_key_exists('nutzungseinlage_beleg_cents', $row)) {
            $result['nutzungseinlage_beleg_cents'] = (int) $row['nutzungseinlage_beleg_cents'];
        }

        return $result;
    }
}

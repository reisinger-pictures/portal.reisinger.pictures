<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Parity\Money;
use App\Ea\Parity\RuleValues;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Services\Ea\EaAssetEigenbelegService;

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
        private readonly EaAssetEigenbelegService $eigenbelegService = new EaAssetEigenbelegService,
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
        $privatePercent = 100 - $asset->effectiveBusinessShare();
        $depreciationCents = (int) $planRow['depreciation_cents'];
        $privateCents = Share::apply($depreciationCents, $privatePercent);

        $row = EaAssetYear::firstOrCreate(
            ['ea_asset_id' => $asset->id, 'year' => $targetYear],
            [
                'brand' => $brand,
                'scope' => $asset->scope ?? ((int) $asset->business_share < 50 ? 'nutzungseinlage' : 'business'),
                'carry_over_from_year' => $targetYear - 1,
                'method' => $planRow['method'],
                'depreciation_cents' => $depreciationCents,
                'book_value_cents' => (int) $planRow['book_value_cents'],
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $depreciationCents - $privateCents,
                'status' => 'planned',
            ],
        );

        // D-85/EUE-055: der Eigenbeleg des privaten Verzeichnisses entsteht
        // automatisch mit der neuen Jahreszeile, ohne Benutzeraktion.
        if ($row->wasRecentlyCreated
            && ($row->scope ?? $asset->scope) === 'nutzungseinlage'
            && $asset->ea_asset_group_id === null) {
            $this->eigenbelegService->createForYear($asset, $row);
        }

        return $row->wasRecentlyCreated;
    }

    /**
     * @return array{method: string, depreciation_cents: int, book_value_cents: int}|null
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

            $remainingYears = $life - ($targetYear - $purchaseYear);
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

        if ($kind === EaAsset::KIND_BUILDING) {
            $plan = $this->calculator->buildingPlan($cost, (int) $asset->building_rate_per_10000, $month);
        } else {
            $plan = $asset->method === DepreciationCalculator::METHOD_DEGRESSIVE
                ? $this->calculator->degressivePlan($cost, $life, (int) $asset->degressive_rate, $month)
                : $this->calculator->linearPlan($cost, $life, $month);
        }

        $row = $plan[$targetYear - $purchaseYear] ?? null;

        if ($row === null && $kind === EaAsset::KIND_MOVABLE && $this->isPrivate($asset)) {
            return $this->privateContinuationRow($asset, $targetYear);
        }

        return $row === null ? null : [
            'method' => $row['method'],
            'depreciation_cents' => (int) $row['depreciation_cents'],
            'book_value_cents' => (int) $row['book_value_cents'],
        ];
    }

    /**
     * EUE-055: das private Verzeichnis schreibt linear über die Nutzungsdauer
     * hinaus fort, solange das Gut betrieblich genutzt wird (der Carry-over
     * überspringt veräußerte Güter). Die jährliche fiktive AfA bleibt
     * `(1 / Nutzungsdauer) × Betriebsanteil × Anschaffungswert` in ganzen Cent;
     * die kumulierten Eigenbelege dürfen den initialen Anschaffungswert nicht
     * überschreiten. Ein Jahr, das die Grenze überschreiten würde, wird nicht
     * angelegt — es gibt bewusst keine gekürzte Restbuchung.
     *
     * @return array{method: string, depreciation_cents: int, book_value_cents: int}|null
     */
    private function privateContinuationRow(EaAsset $asset, int $targetYear): ?array
    {
        $purchaseYear = (int) $asset->purchase_date->format('Y');

        if ($targetYear <= $purchaseYear) {
            return null;
        }

        $cost = (int) $asset->cost_cents;
        $life = (int) $asset->useful_life_years;
        $businessPercent = $asset->effectiveBusinessShare();

        if ($cost <= 0 || $life <= 0 || $businessPercent <= 0) {
            return null;
        }

        $theoretical = Money::divideCents($cost, $life);
        $annualEigenbeleg = Share::apply($theoretical, $businessPercent);

        if ($annualEigenbeleg <= 0) {
            return null;
        }

        $priorYears = $asset->years()->where('year', '<', $targetYear);
        $cumulative = (int) (clone $priorYears)->sum('eigenbeleg_cents');

        if ($cumulative + $annualEigenbeleg > $cost) {
            return null;
        }

        // Der Plan ist aufgebraucht; der Restbuchwert bleibt gemäß EUE-050
        // auf dem Mindestwert und steigt nicht wieder an.
        // years() sortiert aufsteigend; orderByDesc() würde nur anhängen und
        // value() das früheste Jahr liefern — daher zuerst reorder().
        $lastBookValue = (int) ((clone $priorYears)->reorder()->orderByDesc('year')->value('book_value_cents') ?? $cost);

        return [
            'method' => DepreciationCalculator::METHOD_LINEAR,
            'depreciation_cents' => $theoretical,
            'book_value_cents' => $this->calculator->residualCents($lastBookValue, $theoretical),
        ];
    }

    private function isPrivate(EaAsset $asset): bool
    {
        $scope = $asset->scope ?? ((int) $asset->business_share < 50 ? 'nutzungseinlage' : 'business');

        return $scope === 'nutzungseinlage';
    }
}

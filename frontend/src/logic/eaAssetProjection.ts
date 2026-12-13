import {
    fetchEaComparison,
    type EaAsset,
    type EaAssetComparison,
    type EaPlanYear,
} from './useEa';

/**
 * The maximum degressive rate (30 % = 3000 basis points) that the backend
 * accepts for the comparison endpoint. The rate itself stays a user input
 * (1 % to 30 %, DEG-002/#90); this constant is only the default and the
 * fallback while the acquisition facts are incomplete.
 */
export const DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS = 3000;

/** The acquisition facts of the entry that is currently being prepared. */
export interface EaDepreciationDraft {
    /** Suggestion-only input: feeds `suggested_category`, never the amounts; panels may pass ''. */
    name: string;
    costCents: number;
    usefulLifeYears: number;
    acquisitionMonth: number;
    businessShare: number;
    /** The selected degressive rate, in basis points (100 … 3000). */
    degressiveRateBasisPoints: number;
}

/**
 * Amounts-only cache key for the depreciation projection: the panels share a
 * single SWR entry per acquisition facts (cost, life, month, share, rate), so
 * changing one fact refetches the projection once per fact-set — never per
 * keystroke in Bezeichnung. The name is deliberately NOT part of this key
 * (#468): the backend `compare` endpoint uses `name` solely for
 * `suggested_category`, never for the amounts. The category suggestion is
 * therefore keyed separately (`eaCategorySuggestionKey`) and may duplicate
 * the compare call; a name-less projection entry must never serve a
 * suggestion.
 */
export const eaProjectionKey = (draft: EaDepreciationDraft): string =>
    `ea-asset-projection:${draft.costCents}:${draft.usefulLifeYears}:${draft.acquisitionMonth}:${draft.businessShare}:${draft.degressiveRateBasisPoints}`;

/**
 * #468: the catalogue category suggestion DOES depend on the typed name, so
 * the create dialog keys its suggestion request separately from the
 * name-less projection above.
 */
export const eaCategorySuggestionKey = (draft: EaDepreciationDraft): string =>
    `ea-asset-category-suggestion:${eaProjectionKey(draft)}:${draft.name}`;

export function fetchEaProjection(draft: EaDepreciationDraft): Promise<EaAssetComparison> {
    return fetchEaComparison({
        cost_cents: draft.costCents,
        useful_life_years: draft.usefulLifeYears,
        degressive_rate: draft.degressiveRateBasisPoints,
        acquisition_month: draft.acquisitionMonth,
        name: draft.name,
        business_share: draft.businessShare,
    });
}

/**
 * Exact whole-cent rounding for the display-only NE annual basis (#464).
 * BigInt keeps the intermediate products exact; every public helper accepts
 * only safe-integer cent/percent inputs and returns whole cents.
 */
// Half-away-from-zero like backend `Money::scaledInt` (also for negative
// numerators; denominators here are always positive).
const divideRoundedCents = (numerator: bigint, denominator: bigint): number => {
    const sign = numerator < 0n ? -1n : 1n;
    const absolute = numerator < 0n ? -numerator : numerator;
    return Number(sign * ((absolute * 2n + denominator) / (denominator * 2n)));
};

const isSafeNonNegativeInteger = (value: number): boolean =>
    Number.isSafeInteger(value) && value >= 0;

/**
 * Backend `Share::apply`: commercial rounding of a whole percent share,
 * half-away-from-zero also for negative amounts (F7). PHP rejects a percent
 * outside 0–100 with an exception; this display helper stays fail-safe and
 * returns 0 there — every caller guards the share to 0–100 first.
 */
export function eaShareCents(amountCents: number, percent: number): number {
    if (!Number.isSafeInteger(amountCents) || !Number.isSafeInteger(percent)
        || percent < 0 || percent > 100) {
        return 0;
    }

    return divideRoundedCents(BigInt(amountCents) * BigInt(percent), 100n);
}

/** Backend `linearAnnualCents` for one calendar year of the asset. */
export function eaLinearAnnualCents(
    costCents: number,
    usefulLifeYears: number,
    isFirstYear: boolean,
    acquisitionMonth: number,
): number {
    if (!isSafeNonNegativeInteger(costCents) || !Number.isSafeInteger(usefulLifeYears)
        || usefulLifeYears <= 0) {
        return 0;
    }

    const annual = divideRoundedCents(BigInt(costCents), BigInt(usefulLifeYears));
    return isFirstYear && acquisitionMonth >= 7
        ? divideRoundedCents(BigInt(annual), 2n)
        : annual;
}

/** Backend `depreciationForNutzungseinlageBelegCents`: smallest whole-cent depreciation whose share equals the capped beleg. */
const depreciationForNutzungseinlageBelegCents = (belegCents: number, percent: number): number => {
    if (!isSafeNonNegativeInteger(belegCents) || belegCents <= 0
        || !Number.isSafeInteger(percent) || percent <= 0 || percent > 100) {
        return 0;
    }

    const start = divideRoundedCents(BigInt(belegCents) * 100n, BigInt(percent));
    for (let candidate = Math.max(0, start - 100); candidate <= start + 4; candidate++) {
        if (eaShareCents(candidate, percent) === belegCents) return candidate;
    }

    return 0;
};

type EaAnnualBasisAsset = Pick<
    EaAsset,
    | 'asset_kind' | 'building_rate_per_10000' | 'business_share' | 'cost_cents'
    | 'effective_business_share' | 'purchase_date' | 'useful_life_years'
>;

/**
 * #464: the theoretical annual basis for a selected year without a plan row.
 * Movable Nutzungseinlagen follow the PHP consumption plan (D-130): the
 * basis ends when the cumulative belege reach the cost, with the final year
 * capped like the backend; buildings stop after their fixed-rate stub year,
 * and land has no basis. A 0 % asset has no consumption plan and keeps the
 * theoretical annual rate (pinned by the LP-E6NH panel vector).
 */
export function eaNutzungseinlageAnnualBasisCents(
    asset: EaAnnualBasisAsset,
    selectedYear: number,
): number | null {
    if (asset.asset_kind === 'land' || !Number.isSafeInteger(selectedYear)
        || !isSafeNonNegativeInteger(asset.cost_cents) || asset.cost_cents <= 0) {
        return null;
    }

    const purchaseYear = Number(asset.purchase_date.slice(0, 4));
    const acquisitionMonth = Number(asset.purchase_date.slice(5, 7));
    const relativeYear = selectedYear - purchaseYear + 1;
    if (!Number.isInteger(purchaseYear) || !Number.isInteger(acquisitionMonth)
        || acquisitionMonth < 1 || acquisitionMonth > 12 || relativeYear < 1) {
        return null;
    }

    if (asset.asset_kind === 'building') {
        const rate = asset.building_rate_per_10000;
        if (rate !== 150 && rate !== 250) return null;
        const full = divideRoundedCents(BigInt(asset.cost_cents) * BigInt(rate), 10000n);
        const first = acquisitionMonth >= 7 ? divideRoundedCents(BigInt(full), 2n) : full;
        const nominalYears = Math.ceil(10000 / rate);
        const totalYears = nominalYears + (first < full ? 1 : 0);
        if (relativeYear > totalYears) return null;
        // Mirror buildingPlan(): capped annual rates, final/stub year takes
        // the residual down to the 1-cent memory value — never the full rate.
        let book = asset.cost_cents;
        for (let year = 1; year <= relativeYear; year++) {
            const planned = year === 1 ? first : full;
            const depreciation = year === totalYears
                ? Math.max(book - 1, 0)
                : Math.min(planned, Math.max(book - 1, 0));
            if (year === relativeYear) return depreciation;
            book -= depreciation;
        }
        return null;
    }

    const usefulLifeYears = asset.useful_life_years;
    if (usefulLifeYears == null || !Number.isSafeInteger(usefulLifeYears) || usefulLifeYears <= 0) return null;

    const share = asset.effective_business_share ?? asset.business_share;
    if (!Number.isSafeInteger(share) || share < 0 || share > 100) return null;
    if (share === 0) {
        return eaLinearAnnualCents(
            asset.cost_cents,
            usefulLifeYears,
            relativeYear === 1,
            acquisitionMonth,
        );
    }

    // Mirror `linearPlanUntilConsumed()`: fail closed when the full annual
    // beleg rounds to 0, emit a year whose beleg rounds to 0 with its annual
    // basis (F5: the halved acquisition year; remaining unchanged), cap the
    // final beleg at the remaining cost, and end after consumption.
    const fullAnnual = eaLinearAnnualCents(asset.cost_cents, usefulLifeYears, false, acquisitionMonth);
    const fullBeleg = eaShareCents(fullAnnual, share);
    if (fullBeleg <= 0) return null;
    const maxYears = Number((BigInt(asset.cost_cents) + BigInt(fullBeleg) - 1n) / BigInt(fullBeleg)) + 3;

    let remaining = asset.cost_cents;
    for (let year = 1; year <= relativeYear && year <= maxYears; year++) {
        const annual = eaLinearAnnualCents(asset.cost_cents, usefulLifeYears, year === 1, acquisitionMonth);
        const beleg = eaShareCents(annual, share);
        if (beleg <= 0) {
            // F5: zero-beleg year still has its (halved) basis; the remaining
            // cost is unchanged for the following years.
            if (year === relativeYear) return annual;
            continue;
        }
        if (beleg > remaining) {
            const capped = depreciationForNutzungseinlageBelegCents(remaining, share);
            return capped > 0 && year === relativeYear ? capped : null;
        }
        if (year === relativeYear) return annual;
        remaining -= beleg;
        if (remaining <= 0) return null;
    }

    return null;
}

/**
 * #464 redo LOW: the single JS booked signal, mirroring PHP exactly
 * (`ea_entry_id !== null || status === 'booked'` in the booking eligibility
 * and plausibility checks). `booked_at` alone never counts as booked.
 */
export const eaPlanRowBooked = (
    row: Pick<EaPlanYear, 'ea_entry_id' | 'status'>,
): boolean => row.ea_entry_id != null || row.status === 'booked';

/**
 * #464 redo HIGH2: ONE consumption definition, shared with the PHP booking
 * eligibility — booked NE belege only, through the selected year. Creation
 * writes planned belege amounts onto every NE row, so summing all rows
 * would show a fully planned asset as already consumed.
 */
export const eaNutzungseinlageConsumptionCents = (
    years: readonly EaPlanYear[],
    throughYear: number,
): number => years.reduce(
    (sum, row) => (eaPlanRowBooked(row) && row.year <= throughYear
        ? sum + (row.nutzungseinlage_beleg_cents ?? row.business_use_cents ?? 0)
        : sum),
    0,
);

/** #464: costs minus booked NE consumption through the selected year. */
export const eaOpenNutzungseinlageCents = (
    asset: Pick<EaAsset, 'cost_cents' | 'years'>,
    throughYear: number,
): number => Math.max(asset.cost_cents - eaNutzungseinlageConsumptionCents(asset.years, throughYear), 0);

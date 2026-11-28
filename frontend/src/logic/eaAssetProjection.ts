import { fetchEaComparison, type EaAssetComparison } from './useEa';

/**
 * The maximum degressive rate (30 % = 3000 basis points) that the backend
 * accepts for the comparison endpoint. The rate itself stays a user input
 * (1 % to 30 %, DEG-002/#90); this constant is only the default and the
 * fallback while the acquisition facts are incomplete.
 */
export const DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS = 3000;

/** The acquisition facts of the entry that is currently being prepared. */
export interface EaDepreciationDraft {
    name: string;
    costCents: number;
    usefulLifeYears: number;
    acquisitionMonth: number;
    businessShare: number;
    /** The selected degressive rate, in basis points (100 … 3000). */
    degressiveRateBasisPoints: number;
}

/**
 * One cache key and one request shape for the depreciation projection, so the
 * create dialog and the projection panel share a single SWR entry instead of
 * asking the API twice. The rate is part of the key: a different rate is a
 * different projection.
 */
export const eaProjectionKey = (draft: EaDepreciationDraft): string =>
    `ea-asset-projection:${draft.costCents}:${draft.usefulLifeYears}:${draft.acquisitionMonth}:${draft.businessShare}:${draft.degressiveRateBasisPoints}:${draft.name}`;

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

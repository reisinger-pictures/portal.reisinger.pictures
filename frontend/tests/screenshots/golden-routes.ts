// Curated pilot set of the visual golden gate (#477).
//
// The routes are selected BY NAME from the ui-review manifest
// (ui-review.config.ts), so path, auth and seed stay defined once; this file
// only adds what a gating capture needs on top: the frozen browser clock and
// the mask for regions that are environment-dependent. A mask is a locator for
// content that legitimately changes between runs (counts, dates derived from
// the server clock) - it is masked instead of tolerated, so a real layout
// change around it still fails the gate.
//
// Adding a route here means committing its baseline (see
// golden-gate.spec.ts and features/e2e-test-strategy.md).

import { uiReviewConfig } from './ui-review.config';
import type { UiReviewRoute } from './ui-review.config';

export interface GoldenRoute {
    /** Manifest route providing path, auth, seed and nav steps. */
    route: UiReviewRoute;
    /**
     * Locators (scoped to <main>) whose text is environment-dependent and is
     * therefore masked. Keep this list short and specific: a broad mask hides
     * the very regressions the gate exists for.
     */
    mask: string[];
}

function manifestRoute(name: string): UiReviewRoute {
    const route = uiReviewConfig.routes.find(candidate => candidate.name === name);
    if (!route) throw new Error(`Golden route "${name}" is not in the ui-review manifest`);
    return route;
}

// One fixed instant for every golden: a Monday mid-year, mid-month, so
// month/year labels and "today" markers cannot flip at a month boundary.
export const GOLDEN_CLOCK = new Date('2026-06-15T10:00:00+02:00');

export const goldenRoutes: GoldenRoute[] = [
    // Anonymous landing (SearchView) - no data, no clock-dependent widget.
    { route: manifestRoute('login'), mask: [] },
    // Admin landing after login: the dashboard aggregates live counts.
    { route: manifestRoute('dashboard'), mask: [] },
    // EA settings form: the year selector is the only clock-dependent value.
    { route: manifestRoute('ea-einstellungen'), mask: [] },
];

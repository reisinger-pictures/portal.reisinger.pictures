// Additional UI-review route fragment for the action-draft UI. Kept in its own
// file so the generic spec/orchestrator can merge it into the manifest without
// this fragment creating a runtime import cycle: the only import from
// `ui-review.config` is `UiReviewRoute`, and it is a TYPE-only import.

import type { UiReviewRoute } from './ui-review.config';
import { seedActionDraftUi } from './seeds.action-drafts';

export const actionDraftUiRoutes: UiReviewRoute[] = [
    {
        name: 'aktionen',
        path: '/aktionen',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedActionDraftUi(context.request) },
        note: 'Übersicht der Aktions-Entwürfe mit Spalten Aktion/Zusammenfassung/Status/Erstellt/Erstellt von/Auszug; jede Zeile verlinkt auf die Detailseite.',
    },
    {
        // The detail page of a pre-filled business action. Its CTA follows the
        // backend `confirmation_url` into the real domain UI. The generic spec
        // substitutes `:actionDraftId` from the seed result's `actionDraftId`.
        name: 'aktionen-detail',
        path: '/aktionen/:actionDraftId',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedActionDraftUi(context.request) },
        note: 'Detailseite mit sanitisierter Payload-Vorschau und dem Link „Zur fachlichen Aktion“; kein generischer Versand.',
    },
];

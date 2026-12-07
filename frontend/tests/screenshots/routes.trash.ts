// Papierkorb additions to the UI-review screenshot manifest. The generic spec
// picks routes up from ui-review.config.ts; these entries are kept separate so
// the new UI can be reviewed without touching the existing manifest.
//
// `UiReviewSeed` takes a context object, while `seedTrashUi` takes the request
// directly (same convention as the seeds in `seeds.ts`), hence the adapter.

import type { UiReviewRoute } from './ui-review.config';
import { seedTrashUi } from './seeds.trash';

export const trashUiRoutes: UiReviewRoute[] = [
    {
        name: 'trash',
        path: '/papierkorb',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedTrashUi(context.request) },
        note: 'Papierkorb: Domain-Filter, Tabelle mit Label/Domain/Löschzeitpunkt/ausführendem Nutzer und Wiederherstellen-Aktion; gelöschte Einträge sind wiederherstellbar.',
    },
    {
        name: 'trash-restore-dialog',
        path: '/papierkorb',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedTrashUi(context.request) },
        nav: [{
            kind: 'click',
            target: 'role=button[name=/wiederherstellen/i] >> nth=0',
            // ModalShell wires `aria-labelledby` to the <h3> title; the trash
            // dialog's title is "Eintrag wiederherstellen". The spec scopes
            // both the target and this waitFor to <main> (D-10).
            waitFor: 'role=dialog[name="Eintrag wiederherstellen"]',
        }],
        note: 'Bestätigungsdialog vor dem Wiederherstellen; rendert innerhalb <main> (D-10).',
    },
];

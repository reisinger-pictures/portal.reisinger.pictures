// Route/state additions for #351: the three new UI surfaces introduced by the
// profile/customer identity-document takeover.

import type { UiReviewRoute } from './ui-review.config';
import { seedIdentityTakeover } from './seeds.identity';

export const identityUiRoutes: UiReviewRoute[] = [
    {
        name: 'contract-identity-takeover-source',
        path: '/admin-contracts?contract=:contractId',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedIdentityTakeover(context.request) },
        note: '#351: contract editor with the identity switch set and a staff-chosen customer document shown as the takeover source. The contract has no items, so the editor displays its untouched empty row; saving must drop that placeholder before PUT.',
    },
    {
        name: 'customer-identity-upload-dialog',
        path: '/admin-customers',
        states: ['filled'],
        auth: 'admin',
        seeds: { filled: context => seedIdentityTakeover(context.request) },
        nav: [
            {
                kind: 'click',
                target: 'tr:has-text("{customerName}") button[title="Bearbeiten"]',
                waitFor: 'role=dialog[name="Kunde bearbeiten"]',
            },
        ],
        note: '#351: the customer edit dialog with an already stored encrypted identity document; the badge and upload action must be legible on desktop and mobile.',
    },
    {
        name: 'sign-identity-document-on-file',
        path: '/contracts/sign/:personalToken',
        states: ['filled'],
        auth: 'guest',
        seeds: { filled: context => seedIdentityTakeover(context.request) },
        note: '#351: public sign link for a contract with a takeover source. The informational hint says the stored document is checked again on signing; the upload step remains available and the sign button is gated by acceptance (and by the server).',
    },
];

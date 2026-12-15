// Route/state addition for #467: the public sign view of a consumer
// contract with the two optional, independent early-performance checkboxes.

import type { UiReviewRoute } from './ui-review.config';
import { seedConsumerContractSign } from './seeds.consumer';

export const consumerUiRoutes: UiReviewRoute[] = [
    {
        name: 'contract-withdrawal-lookup',
        path: '/vertrag-widerrufen',
        states: ['empty'],
        auth: 'guest',
        note: 'Public contract-withdrawal lookup form; no seed is required because the initial form is independent of contract data.',
    },
    {
        name: 'admin-contract-withdrawals',
        path: '/admin-withdrawals',
        states: ['empty'],
        auth: 'admin',
        note: 'Admin withdrawal-management view in its deterministic empty state. A populated request requires a real submitted withdrawal; no synthetic API data is used.',
    },
    {
        name: 'admin-contract-editor',
        path: '/admin-contracts',
        states: ['empty'],
        auth: 'admin',
        note: 'Admin contract editor in its initial state, showing the FAGG legal-classification and withdrawal-exclusion controls without synthetic contract data.',
    },
    {
        name: 'sign-consumer-contract',
        path: '/contracts/sign/:personalToken',
        states: ['filled'],
        auth: 'guest',
        seeds: { filled: context => seedConsumerContractSign(context.request) },
        note: '#467: public sign link for a consumer contract (is_consumer_contract). The separate „Vorzeitiger Leistungsbeginn“ declarations sit under the contract-acceptance checkbox with the canonical wording; both are optional and only the contract acceptance gates the sign button (unchecked state shown).',
    },
];

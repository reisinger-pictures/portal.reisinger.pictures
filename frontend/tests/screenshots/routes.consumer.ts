// Route/state addition for #467: the public sign view of a consumer
// contract, whose separate early-performance checkbox (#467) gates signing.

import type { UiReviewRoute } from './ui-review.config';
import { seedConsumerContractSign } from './seeds.consumer';

export const consumerUiRoutes: UiReviewRoute[] = [
    {
        name: 'sign-consumer-contract',
        path: '/contracts/sign/:personalToken',
        states: ['filled'],
        auth: 'guest',
        seeds: { filled: context => seedConsumerContractSign(context.request) },
        note: '#467: public sign link for a consumer contract (is_consumer_contract). The separate „Vorzeitiger Leistungsbeginn“ checkbox sits directly under the contract-acceptance checkbox with the canonical declaration text; the sign button stays disabled until BOTH checkboxes are checked (unchecked state shown).',
    },
];

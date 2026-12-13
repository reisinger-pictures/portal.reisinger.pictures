import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {describe, expect} from 'vitest';
import type {CartItem} from '../CartContext';
import {
    createCheckoutCartMarker,
    parseCheckoutSession,
    type CheckoutMarkerItem,
} from '../checkoutSession';
import {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_MAX_BYTES,
    IDENTITY_DOCUMENT_MIME_TO_EXTENSION,
    IDENTITY_DOCUMENT_MIME_TYPES,
} from '../identityDocumentRules';
import {hasEaAccess, hasManagementAccess} from '../permissionsPolicy';
import type {Permissions} from '../usePermissions';
import {selectedFileRejection} from '../useDocumentDrop';
import {
    descriptorFromTerms,
    groupCartItemsByPricing,
    sumPricingGroupTotals,
    type EffectivePricingDescriptor,
} from '../useVolumeLicensing';

const emptyPermissions = (flags: {
    isAdmin: boolean;
    isSuperAdmin: boolean;
    isPhotographer: boolean;
    isOrgAdmin: boolean;
    isAccounting: boolean;
}): Permissions => ({
    isStaff: flags.isAdmin || flags.isSuperAdmin || flags.isPhotographer || flags.isOrgAdmin || flags.isAccounting,
    isSuperAdmin: flags.isSuperAdmin,
    isAdmin: flags.isAdmin,
    isPhotographer: flags.isPhotographer,
    isOrgAdmin: flags.isOrgAdmin,
    isAccounting: flags.isAccounting,
    canEditMetadata: false,
    isPowerUser: false,
    canAccessB2BFeatures: false,
    canAccessProjectsBoard: false,
    canAccessProductionBoard: false,
    showOrgsSection: false,
    showCRM: false,
    showInvoicing: false,
    showPayouts: false,
    orgScope: null,
    orgName: null,
});

const permissionsGen = gen.tuple(
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.bool(),
).map(([isAdmin, isSuperAdmin, isPhotographer, isOrgAdmin, isAccounting]) =>
    emptyPermissions({isAdmin, isSuperAdmin, isPhotographer, isOrgAdmin, isAccounting}));

function makeIdentityFile(mime: string, size: number): File {
    const extension = (IDENTITY_DOCUMENT_MIME_TO_EXTENSION as Record<string, string>)[mime] ?? 'bin';
    const file = new File(['x'], `identity.${extension}`, {type: mime});
    Object.defineProperty(file, 'size', {value: size});
    return file;
}

const markerItemGen = gen.tuple(
    gen.int({min: 0, max: 5}),
    gen.constantFrom('web', 'print', 'original'),
    gen.constantFrom('uc0', 'uc1'),
    gen.array(gen.constantFrom('m0', 'm1', 'm2'), {minLength: 0, maxLength: 3}),
    gen.bool(),
    gen.constantFrom('n0', 'n1', ''),
).map(([photoIndex, tier, useCaseId, modifierIds, isQuote, notes]): CheckoutMarkerItem => ({
    photoId: `p${photoIndex}`,
    tier,
    useCaseId,
    modifierIds,
    isQuote,
    notes,
}));

const validUuidGen = gen.constantFrom(
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
);

const cartMarkerGen = gen.stringOf(
    gen.int({min: 0, max: 15}).map(value => value.toString(16)),
    {minLength: 16, maxLength: 16},
).map(hex => `cart-v1-${hex}`);

const scopeDescriptor = descriptorFromTerms({
    pricing_strategy: 'scope_licensing',
    volume_pricing: null,
});
const presetADescriptor = descriptorFromTerms({
    pricing_strategy: 'volume_licensing',
    volume_pricing: {
        preset_id: 1,
        preset_name: 'Preset A',
        tiers: [
            {min_quantity: 0, price_cents: 5000},
            {min_quantity: 2, price_cents: 4000},
        ],
    },
});
const presetBDescriptor = descriptorFromTerms({
    pricing_strategy: 'volume_licensing',
    volume_pricing: {
        preset_id: 2,
        preset_name: 'Preset B',
        tiers: [{min_quantity: 0, price_cents: 7000}],
    },
});
const descriptorOptions: readonly (EffectivePricingDescriptor | null)[] = [
    scopeDescriptor,
    presetADescriptor,
    presetBDescriptor,
    null,
];

const galleryAssignmentGen = gen.array(
    gen.int({min: 0, max: descriptorOptions.length - 1}),
    {minLength: 3, maxLength: 3},
).map(indices => indices.map(index => descriptorOptions[index] ?? null));

const pricingItemGen = gen.tuple(
    gen.int({min: 0, max: 5}),
    gen.int({min: 0, max: 2}),
    gen.int({min: 0, max: 5000}),
    gen.bool(),
).map(([photoIndex, galleryIndex, price, isQuote]): CartItem => ({
    photoId: `p${photoIndex}`,
    tier: 'web',
    galleryId: `g${galleryIndex}`,
    price,
    isQuote,
}));

const pricingItemsGen = gen.array(pricingItemGen, {minLength: 0, maxLength: 8});

function resolverFor(
    assignment: readonly (EffectivePricingDescriptor | null)[],
): (item: CartItem) => EffectivePricingDescriptor | null {
    const byGallery = new Map<string, EffectivePricingDescriptor | null>(
        assignment.map((descriptor, index) => [`g${index}`, descriptor] as const),
    );
    return item => byGallery.get(item.galleryId ?? '') ?? null;
}

describe('policy and grouping Tear properties', () => {
    propTest(
        'hasManagementAccess is implied by admin superAdmin photographer or orgAdmin and unaffected by accounting',
        property(permissionsGen, (permissions) => {
            const managementFlags = permissions.isAdmin
                || permissions.isSuperAdmin
                || permissions.isPhotographer
                || permissions.isOrgAdmin;
            if (permissions.isAdmin || permissions.isSuperAdmin) {
                expect(hasManagementAccess(permissions), 'admin implies management access').toBe(true);
            }
            if (permissions.isPhotographer && !permissions.isAdmin && !permissions.isSuperAdmin && !permissions.isOrgAdmin) {
                expect(hasManagementAccess(permissions), 'photographer alone implies management access').toBe(true);
            }
            if (permissions.isOrgAdmin && !permissions.isAdmin && !permissions.isSuperAdmin && !permissions.isPhotographer) {
                expect(hasManagementAccess(permissions), 'org admin alone implies management access').toBe(true);
            }
            if (!managementFlags) {
                expect(hasManagementAccess(permissions), 'no management flag means no management access').toBe(false);
            }
            const accountingToggled = {...permissions, isAccounting: !permissions.isAccounting};
            expect(
                hasManagementAccess(accountingToggled),
                'accounting flag does not change management access',
            ).toBe(hasManagementAccess(permissions));
            const granted = [
                {...permissions, isAdmin: true},
                {...permissions, isSuperAdmin: true},
                {...permissions, isPhotographer: true},
                {...permissions, isOrgAdmin: true},
                {...permissions, isAccounting: true},
            ];
            granted.forEach(grantedPermissions => {
                if (hasManagementAccess(permissions)) {
                    expect(
                        hasManagementAccess(grantedPermissions),
                        'adding a permission flag never removes management access',
                    ).toBe(true);
                }
            });
        }),
    );

    propTest(
        'hasEaAccess is implied by admin superAdmin or accounting and unaffected by photographer or orgAdmin',
        property(permissionsGen, (permissions) => {
            if (permissions.isAdmin || permissions.isSuperAdmin) {
                expect(hasEaAccess(permissions), 'admin implies EA access').toBe(true);
            }
            if (permissions.isAccounting && !permissions.isAdmin && !permissions.isSuperAdmin) {
                expect(hasEaAccess(permissions), 'accounting implies EA access').toBe(true);
            }
            if (!permissions.isAdmin && !permissions.isSuperAdmin && !permissions.isAccounting) {
                expect(hasEaAccess(permissions), 'no EA flag means no EA access').toBe(false);
            }
            const photographerToggled = {...permissions, isPhotographer: !permissions.isPhotographer};
            expect(
                hasEaAccess(photographerToggled),
                'photographer flag does not change EA access',
            ).toBe(hasEaAccess(permissions));
            const orgAdminToggled = {...permissions, isOrgAdmin: !permissions.isOrgAdmin};
            expect(
                hasEaAccess(orgAdminToggled),
                'org admin flag does not change EA access',
            ).toBe(hasEaAccess(permissions));
            const granted = [
                {...permissions, isAdmin: true},
                {...permissions, isSuperAdmin: true},
                {...permissions, isAccounting: true},
                {...permissions, isPhotographer: true},
                {...permissions, isOrgAdmin: true},
            ];
            granted.forEach(grantedPermissions => {
                if (hasEaAccess(permissions)) {
                    expect(
                        hasEaAccess(grantedPermissions),
                        'adding a permission flag never removes EA access',
                    ).toBe(true);
                }
            });
        }),
    );

    propTest(
        'generated valid identity documents are accepted by selectedFileRejection',
        property(
            gen.int({min: 0, max: IDENTITY_DOCUMENT_MIME_TYPES.length - 1}),
            gen.oneOf(
                gen.int({min: 0, max: 1000}),
                gen.constantFrom(0, 1, IDENTITY_DOCUMENT_MAX_BYTES - 1, IDENTITY_DOCUMENT_MAX_BYTES),
            ),
            (mimeIndex, size) => {
                const mime = IDENTITY_DOCUMENT_MIME_TYPES[mimeIndex] ?? 'application/pdf';
                expect(IDENTITY_DOCUMENT_ACCEPT, 'accepted mime is in the accept list').toContain(mime);
                const file = makeIdentityFile(mime, size);
                expect(
                    selectedFileRejection(file, {
                        accept: IDENTITY_DOCUMENT_ACCEPT,
                        maxBytes: IDENTITY_DOCUMENT_MAX_BYTES,
                    }),
                    'valid identity document at or under the size limit is accepted',
                ).toBeNull();
            },
        ),
    );

    propTest(
        'generated invalid identity documents are rejected by selectedFileRejection',
        property(
            gen.bool(),
            gen.int({min: 0, max: IDENTITY_DOCUMENT_MIME_TYPES.length - 1}),
            gen.int({min: 1, max: 1000}),
            gen.constantFrom('text/plain', 'image/gif', 'application/octet-stream'),
            (mutateSize, mimeIndex, delta, invalidMime) => {
                const options = {
                    accept: IDENTITY_DOCUMENT_ACCEPT,
                    maxBytes: IDENTITY_DOCUMENT_MAX_BYTES,
                };
                if (mutateSize) {
                    const mime = IDENTITY_DOCUMENT_MIME_TYPES[mimeIndex] ?? 'application/pdf';
                    const file = makeIdentityFile(mime, IDENTITY_DOCUMENT_MAX_BYTES + delta);
                    expect(
                        selectedFileRejection(file, options),
                        'identity document over the size limit is rejected',
                    ).toBe('Die Datei ist zu groß. Maximal 10 MB erlaubt.');
                } else {
                    const file = makeIdentityFile(invalidMime, 1);
                    expect(
                        selectedFileRejection(file, options),
                        'identity document with an unaccepted mime type is rejected',
                    ).not.toBeNull();
                }
            },
        ),
    );

    propTest(
        'createCheckoutCartMarker is invariant under item and modifier order and leaks no raw cart data',
        property(
            gen.array(markerItemGen, {minLength: 0, maxLength: 6}),
            gen.int({min: 0, max: 9999}),
            gen.bool(),
            (items, tokenSuffix, useToken) => {
                const quoteToken = useToken ? `secret-${tokenSuffix}` : null;
                const reordered = items.slice().reverse().map(item => ({
                    ...item,
                    modifierIds: [...(item.modifierIds ?? [])].reverse(),
                }));
                const marker = createCheckoutCartMarker(items, quoteToken);
                expect(marker, 'reordered items and modifiers keep the same marker')
                    .toBe(createCheckoutCartMarker(reordered, quoteToken));
                expect(marker, 'marker has the documented format').toMatch(/^cart-v1-[0-9a-f]{16}$/);
                items.forEach(item => {
                    expect(marker, 'marker does not contain a raw photoId').not.toContain(item.photoId);
                });
                if (quoteToken !== null) {
                    expect(marker, 'marker does not contain the raw quote token').not.toContain(quoteToken);
                }
            },
        ),
    );

    propTest(
        'parseCheckoutSession round-trips a generated valid session and rejects one-aspect mutations',
        property(
            gen.string({minLength: 1, maxLength: 12, charset: 'alphanumeric'}),
            cartMarkerGen,
            validUuidGen,
            (userId, cartMarker, idempotencyKey) => {
                const session = {version: 1, userId, cartMarker, idempotencyKey};
                const raw = JSON.stringify(session);
                expect(
                    parseCheckoutSession(raw, userId, cartMarker),
                    'generated valid checkout session round-trips',
                ).toEqual(session);
                expect(
                    parseCheckoutSession(raw, `${userId}-other`, cartMarker),
                    'session for another user is rejected',
                ).toBeNull();
                const firstHex = cartMarker[8] ?? '0';
                const otherMarker = `${cartMarker.slice(0, 8)}${firstHex === '0' ? '1' : '0'}${cartMarker.slice(9)}`;
                expect(
                    parseCheckoutSession(raw, userId, otherMarker),
                    'session for another cart marker is rejected',
                ).toBeNull();
                expect(
                    parseCheckoutSession(
                        JSON.stringify({...session, client_secret: 'cs_test_must_not_persist'}),
                        userId,
                        cartMarker,
                    ),
                    'session with an extra field is rejected',
                ).toBeNull();
                expect(
                    parseCheckoutSession(JSON.stringify({...session, version: 2}), userId, cartMarker),
                    'session with a wrong version is rejected',
                ).toBeNull();
                expect(
                    parseCheckoutSession(JSON.stringify({...session, idempotencyKey: 'not-a-uuid'}), userId, cartMarker),
                    'session with a malformed idempotency key is rejected',
                ).toBeNull();
                expect(
                    parseCheckoutSession('bogus-marker', userId, 'bogus-marker'),
                    'session with a malformed cart marker is rejected',
                ).toBeNull();
                expect(parseCheckoutSession('{not-json', userId, cartMarker), 'malformed JSON is rejected').toBeNull();
                expect(parseCheckoutSession(null, userId, cartMarker), 'null session is rejected').toBeNull();
                expect(parseCheckoutSession('', userId, cartMarker), 'empty session is rejected').toBeNull();
            },
        ),
    );

    propTest(
        'groupCartItemsByPricing conserves resolved items with unique group keys and omits unresolved items',
        property(pricingItemsGen, galleryAssignmentGen, (items, assignment) => {
            const resolveDescriptor = resolverFor(assignment);
            const groups = groupCartItemsByPricing(items, resolveDescriptor);
            const resolvedIds = items
                .filter(item => resolveDescriptor(item) !== null)
                .map(item => item.photoId)
                .slice()
                .sort();
            const groupedIds = groups.flatMap(group => group.itemIds).slice().sort();
            expect(groupedIds, 'every resolved item appears in exactly one group').toEqual(resolvedIds);
            expect(
                new Set(groups.map(group => group.key)).size,
                'group keys are unique',
            ).toBe(groups.length);
            groups.forEach(group => {
                expect(group.itemIds, 'group itemIds mirror group items').toEqual(
                    group.items.map(item => item.photoId),
                );
                group.items.forEach(item => {
                    const descriptor = resolveDescriptor(item);
                    expect(descriptor, 'grouped item is resolved').not.toBeNull();
                    if (descriptor !== null) {
                        expect(group.key, 'group key is the descriptor mode and preset').toBe(
                            `${descriptor.licensingMode}|${descriptor.presetId}`,
                        );
                    }
                });
            });
        }),
    );

    propTest(
        'sumPricingGroupTotals equals scope item prices plus volume count times tier price',
        property(pricingItemsGen, galleryAssignmentGen, (items, assignment) => {
            const resolveDescriptor = resolverFor(assignment);
            const groups = groupCartItemsByPricing(items, resolveDescriptor);

            const expectedByKey = new Map<string, {descriptor: EffectivePricingDescriptor; totalCents: number}>();
            const volumeCounts = new Map<string, number>();
            items.forEach(item => {
                const descriptor = resolveDescriptor(item);
                if (descriptor === null) return;
                const key = `${descriptor.licensingMode}|${descriptor.presetId}`;
                if (!expectedByKey.has(key)) {
                    expectedByKey.set(key, {descriptor, totalCents: 0});
                }
                if (item.isQuote) return;
                if (descriptor.licensingMode === 'scope_licensing') {
                    const current = expectedByKey.get(key);
                    expectedByKey.set(key, {
                        descriptor,
                        totalCents: (current?.totalCents ?? 0) + item.price,
                    });
                } else {
                    volumeCounts.set(key, (volumeCounts.get(key) ?? 0) + 1);
                }
            });
            volumeCounts.forEach((count, key) => {
                const entry = expectedByKey.get(key);
                if (!entry) return;
                const tierPrice = entry.descriptor.presetId === '1'
                    ? (count >= 2 ? 4000 : 5000)
                    : 7000;
                entry.totalCents = count * tierPrice;
            });
            const expectedTotal = [...expectedByKey.values()]
                .reduce((sum, entry) => sum + entry.totalCents, 0);

            groups.forEach(group => {
                expect(group.totalCents, 'group total matches its descriptor rule').toBe(
                    expectedByKey.get(group.key)?.totalCents,
                );
            });
            expect(
                sumPricingGroupTotals(groups),
                'summed group totals equal the expected total',
            ).toBe(expectedTotal);
        }),
    );
});

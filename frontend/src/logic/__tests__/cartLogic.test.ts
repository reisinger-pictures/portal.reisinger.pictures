import {describe, it, expect, vi, afterEach} from 'vitest';
import {
    cartItemSchema,
    cartSchema,
    addToCartPure,
    removeFromCartPure,
    calculateTotalAmount,
    loadCartItems,
    loadCartState,
    persistCartItems,
    quoteTokenStorageKey,
    splitTotalEvenly,
} from '../cartLogic';
import {CartItem} from '../CartContext';

const item = (overrides: Partial<CartItem> = {}): CartItem => ({
    photoId: 'p1',
    tier: 'web',
    price: 1000,
    ...overrides,
});

describe('addToCartPure', () => {
    it('appends a new item to an empty cart', () => {
        expect(addToCartPure([], item())).toEqual([item()]);
    });

    it('appends items with different photoIds', () => {
        const result = addToCartPure([item({photoId: 'a'})], item({photoId: 'b'}));
        expect(result.map(i => i.photoId)).toEqual(['a', 'b']);
    });

    it('replaces an item with the same photoId (update, not duplicate)', () => {
        const result = addToCartPure([item({photoId: 'a', price: 1000})], item({photoId: 'a', price: 2000}));
        expect(result).toHaveLength(1);
        expect(result[0].price).toBe(2000);
    });

    it('preserves other items on update', () => {
        const result = addToCartPure(
            [item({photoId: 'a'}), item({photoId: 'b'})],
            item({photoId: 'a', price: 9999}),
        );
        expect(result.map(i => i.photoId)).toEqual(['a', 'b']);
        expect(result.find(i => i.photoId === 'a')?.price).toBe(9999);
    });

    it('drops later duplicates already in prev, keeping the new item at the first position', () => {
        const prev = [
            item({photoId: 'a', price: 1000}),
            item({photoId: 'b', price: 2000}),
            item({photoId: 'a', price: 3000}),
        ];
        const result = addToCartPure(prev, item({photoId: 'a', price: 9999}));
        expect(result.map(i => i.photoId)).toEqual(['a', 'b']);
        expect(result[0].price).toBe(9999);
    });
});

describe('removeFromCartPure', () => {
    it('removes the matching photoId', () => {
        const result = removeFromCartPure([item({photoId: 'a'}), item({photoId: 'b'})], 'a');
        expect(result.map(i => i.photoId)).toEqual(['b']);
    });

    it('leaves the cart unchanged when the photoId is absent', () => {
        const prev = [item({photoId: 'a'})];
        expect(removeFromCartPure(prev, 'x')).toEqual(prev);
    });

    it('returns an empty array for an empty cart', () => {
        expect(removeFromCartPure([], 'a')).toEqual([]);
    });
});

describe('calculateTotalAmount', () => {
    it('returns 0 for an empty cart', () => {
        expect(calculateTotalAmount([])).toBe(0);
    });

    it('sums the prices of all items', () => {
        expect(calculateTotalAmount([item({price: 1000}), item({price: 2500})])).toBe(3500);
    });

    it('excludes quote items (isQuote true)', () => {
        expect(calculateTotalAmount([item({price: 1000, isQuote: true}), item({price: 2500})])).toBe(2500);
    });

    it('includes items where isQuote is undefined (falsy)', () => {
        expect(calculateTotalAmount([item({price: 1000})])).toBe(1000);
    });

    it('includes items where isQuote is false', () => {
        expect(calculateTotalAmount([item({price: 1000, isQuote: false})])).toBe(1000);
    });

    it('handles zero and negative prices by plain summation', () => {
        expect(calculateTotalAmount([item({price: 0}), item({price: -500})])).toBe(-500);
    });

    it('defaults to scope licensing when no flag is passed', () => {
        // call without useVolumePricing argument → should behave as scope licensing
        expect(calculateTotalAmount([item({price: 1000})])).toBe(1000);
    });

    it('uses legacy summation for scope licensing', () => {
        expect(calculateTotalAmount([item({price: 1000}), item({price: 2500})], false)).toBe(3500);
    });

    it('uses volume pricing when useVolumePricing is true (retroactive per-item price)', () => {
        // 3 items at tier 1 → 3000 each = 9000 (not 1000+2500+999)
        const items = [item({price: 1000}), item({price: 2500}), item({price: 999})];
        expect(calculateTotalAmount(items, true)).toBe(3 * 3000);
    });

    it('volume: 10 items at tier 2 (2500 each)', () => {
        const items = Array.from({length: 10}, (_, i) => item({photoId: `p${i}`, price: 0}));
        expect(calculateTotalAmount(items, true)).toBe(10 * 2500);
    });

    it('volume: 20 items at tier 3 (2000 each)', () => {
        const items = Array.from({length: 20}, (_, i) => item({photoId: `p${i}`, price: 0}));
        expect(calculateTotalAmount(items, true)).toBe(20 * 2000);
    });

    it('volume: empty cart returns 0', () => {
        expect(calculateTotalAmount([], true)).toBe(0);
    });

    it('uses an explicitly supplied custom volume config', () => {
        const items = Array.from({length: 3}, (_, index) => item({photoId: `custom-${index}`}));
        expect(calculateTotalAmount(items, {
            tiers: [{minQuantity: 0, priceCents: 7000}, {minQuantity: 3, priceCents: 5000}],
        })).toBe(15000);
    });
});

describe('cartSchema', () => {
    it('accepts a fully valid item', () => {
        expect(cartItemSchema.safeParse({photoId: '1', tier: 'web', price: 100}).success).toBe(true);
    });

    it('accepts all optionals omitted', () => {
        expect(cartSchema.safeParse([{photoId: '1', tier: 'print', price: 0}]).success).toBe(true);
    });

    it('retains the gallery group id used for coupon scope validation', () => {
        const result = cartItemSchema.safeParse({
            photoId: '1',
            tier: 'original',
            price: 1000,
            galleryId: 'gallery-a',
            galleryGroupId: 'group-a',
        });

        expect(result.success).toBe(true);
        if (result.success) expect(result.data.galleryGroupId).toBe('group-a');
    });

    it('rejects a missing required photoId', () => {
        expect(cartItemSchema.safeParse({tier: 'web', price: 100}).success).toBe(false);
    });

    it('rejects an invalid tier', () => {
        expect(cartItemSchema.safeParse({photoId: '1', tier: 'huge', price: 100}).success).toBe(false);
    });

    it('rejects a non-numeric price', () => {
        expect(cartItemSchema.safeParse({photoId: '1', tier: 'web', price: '100'}).success).toBe(false);
    });

    it('strips unknown extra fields', () => {
        const res = cartItemSchema.safeParse({photoId: '1', tier: 'web', price: 100, evil: 'x'});
        expect(res.success).toBe(true);
        if (res.success) expect('evil' in res.data).toBe(false);
    });
});

describe('loadCartItems', () => {
    afterEach(() => vi.restoreAllMocks());

    it('returns empty (no error) for null', () => {
        expect(loadCartItems(null)).toEqual({items: [], error: 'none'});
    });

    it('returns empty (invalid-json) for corrupted JSON', () => {
        expect(loadCartItems('THIS_IS_NOT_JSON')).toEqual({items: [], error: 'invalid-json'});
    });

    it('returns empty (schema) and warns for valid JSON that fails the schema', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const result = loadCartItems(JSON.stringify([{invalid: 'data', price: 'no'}]));
        expect(result.error).toBe('schema');
        expect(result.items).toEqual([]);
        expect(warnSpy).toHaveBeenCalledWith('LocalStorage Cart Mismatch:', expect.objectContaining({
            issues: expect.any(Array),
        }));
    });

    it('loads validated items for a schema-conforming cart', () => {
        const stored = JSON.stringify([{photoId: '1', tier: 'web', price: 1500}]);
        const result = loadCartItems(stored);
        expect(result.error).toBe('none');
        expect(result.items).toHaveLength(1);
        expect(result.items[0].photoId).toBe('1');
    });

    it('dedupes duplicate photoIds keeping the last entry at the first position', () => {
        const dup = [
            item({photoId: 'p1', tier: 'web', price: 1000}),
            item({photoId: 'p2', tier: 'web', price: 2000}),
            item({photoId: 'p1', tier: 'print', price: 3000}),
        ];
        const expected = [
            item({photoId: 'p1', tier: 'print', price: 3000}),
            item({photoId: 'p2', tier: 'web', price: 2000}),
        ];
        expect(loadCartItems(JSON.stringify(dup))).toEqual({items: expected, error: 'none'});
        expect(loadCartItems(JSON.stringify({version: 1, items: dup, quoteToken: null}))).toEqual({items: expected, error: 'none'});
    });
});

describe('quote-aware cart persistence', () => {
    const key = 'cart-logic-test-key';
    const tokenKey = quoteTokenStorageKey(key);

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.removeItem(key);
        sessionStorage.removeItem(tokenKey);
    });

    it('keeps the signed quote token out of localStorage and in sessionStorage', () => {
        const storedItems = [item({price: 75000}), item({photoId: 'p2', price: 75000})];
        const quoteToken = 'header.payload.signature';

        expect(persistCartItems(key, storedItems, quoteToken)).toBe(true);

        const raw = localStorage.getItem(key);
        expect(raw).not.toBeNull();
        // The bearer-like token must not be persisted with the cart.
        expect(raw).not.toContain('quoteToken');
        expect(raw).not.toContain(quoteToken);
        expect(sessionStorage.getItem(tokenKey)).toBe(quoteToken);
        expect(loadCartState(key)).toEqual({
            items: storedItems,
            quoteToken,
            error: 'none',
        });
    });

    it('rejects an envelope containing payment client secrets', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const unsafe = JSON.stringify({
            version: 1,
            items: [item()],
            quoteToken: 'header.payload.signature',
            client_secret: 'cs_must_not_persist',
        });
        localStorage.setItem(key, unsafe);

        expect(loadCartState(key)).toEqual({items: [], quoteToken: null, error: 'schema'});
        expect(warnSpy).toHaveBeenCalledWith('LocalStorage Cart Mismatch:', expect.objectContaining({
            issues: expect.arrayContaining([expect.objectContaining({code: 'unrecognized_keys'})]),
        }));
    });

    it('strips unknown item fields before serializing the quote cart', () => {
        const unsafeItem = {...item(), client_secret: 'cs_must_not_persist'} as unknown as CartItem;

        expect(persistCartItems(key, [unsafeItem], 'header.payload.signature')).toBe(true);
        const raw = localStorage.getItem(key);
        expect(raw).not.toContain('client_secret');
        expect(raw).not.toContain('cs_must_not_persist');
        expect(loadCartState(key).items[0]).toEqual(item());
    });

    it('does not resurrect a quote token for an empty persisted cart', () => {
        localStorage.setItem(key, JSON.stringify({version: 1, items: [], quoteToken: 'header.payload.signature'}));
        sessionStorage.setItem(tokenKey, 'header.payload.signature');

        expect(loadCartState(key)).toEqual({items: [], quoteToken: null, error: 'none'});
    });

    it('dedupes duplicate photoIds before writing to storage', () => {
        const duplicates = [
            item({photoId: 'p1', price: 1000}),
            item({photoId: 'p2', price: 2000}),
            item({photoId: 'p1', tier: 'print', price: 3000}),
        ];
        const expected = [
            item({photoId: 'p1', tier: 'print', price: 3000}),
            item({photoId: 'p2', price: 2000}),
        ];

        expect(persistCartItems(key, duplicates)).toBe(true);
        expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual(expected);
    });

    it('clears quote metadata when persisting an empty cart', () => {
        localStorage.setItem(key, JSON.stringify([item()]));
        sessionStorage.setItem(tokenKey, 'header.payload.signature');

        expect(persistCartItems(key, [], 'header.payload.signature')).toBe(true);
        expect(sessionStorage.getItem(tokenKey)).toBeNull();
        expect(loadCartState(key)).toEqual({items: [], quoteToken: null, error: 'none'});
    });
});

describe('splitTotalEvenly', () => {
    it('distributes a remainder so the sum matches the total exactly', () => {
        expect(splitTotalEvenly(100, 3)).toEqual([34, 33, 33]);
        expect(splitTotalEvenly(100, 3).reduce((a, b) => a + b, 0)).toBe(100);
    });

    it('distributes the cent remainder to the first positions', () => {
        expect(splitTotalEvenly(10, 4)).toEqual([3, 3, 2, 2]);
    });

    it('handles an exact division without remainder', () => {
        expect(splitTotalEvenly(900, 3)).toEqual([300, 300, 300]);
    });

    it('returns an empty array for a non-positive count', () => {
        expect(splitTotalEvenly(100, 0)).toEqual([]);
        expect(splitTotalEvenly(100, -1)).toEqual([]);
    });

    it('fixes the rounding drift of a realistic quote-token split', () => {
        // The old Math.round(100 / 3) logic yields 99 cents for a 100-cent quote.
        expect(Math.round(100 / 3) * 3).toBe(99);
        expect(splitTotalEvenly(100, 3).reduce((a, b) => a + b, 0)).toBe(100);
    });
});

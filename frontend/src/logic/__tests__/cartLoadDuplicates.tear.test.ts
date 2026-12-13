import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {describe, expect} from 'vitest';
import type {CartItem} from '../CartContext';
import {loadCartItems} from '../cartLogic';

const cartItemGen = gen.tuple(
    gen.int({min: 0, max: 3}),
    gen.constantFrom('web', 'print', 'original'),
    gen.int({min: 0, max: 5000}),
).map(([photoIndex, tier, price]): CartItem => ({
    photoId: `p${photoIndex}`,
    filename: `photo-${photoIndex}.jpg`,
    tier,
    price,
}));

describe('cart load duplicates Tear property', () => {
    propTest(
        'loadCartItems never returns duplicate photoIds',
        property(
            gen.array(cartItemGen, {minLength: 2, maxLength: 5}),
            gen.constantFrom('bare', 'envelope'),
            (items, format) => {
                const saved = format === 'bare'
                    ? JSON.stringify(items)
                    : JSON.stringify({version: 1, items, quoteToken: null});
                const loaded = loadCartItems(saved);
                const ids = loaded.items.map((item) => item.photoId);
                expect(loaded.error, 'loaded cart is accepted').toBe('none');
                expect(new Set(ids).size, `photoIds unique in loaded cart: ${ids.join(',')}`).toBe(ids.length);
            },
        ),
    );
});

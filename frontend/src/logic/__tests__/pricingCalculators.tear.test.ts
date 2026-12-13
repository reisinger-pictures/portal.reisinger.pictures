import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {describe, expect} from 'vitest';
import type {Gallery} from '../../api';
import {
    calculateB2CFlexPrice,
    calculateCustomStudioPrice,
    roundToPsychologicalValue,
    type B2CFlexInput,
    type ShootingPriceInput,
} from '../shootingCalculator';
import {
    findGalleryGroup,
    galleryPricingSourcesForMetaGallery,
    galleryPricingSourcesFromGroup,
    galleryPricingSourcesFromPayload,
    galleryPricingSourcesFromPhotos,
} from '../metaGalleryPricing';
import type {GalleryGroup} from '../useGalleries';
import type {Photo} from '../useGallery';

const studioInput = (overrides: Partial<ShootingPriceInput> = {}): ShootingPriceInput => ({
    calc_base_price: 5000,
    calc_hourly_rate: 8000,
    calc_images_per_hour: '6',
    calc_outdoor_images_per_hour: '8',
    duration: 90,
    images: 15,
    isOutdoor: false,
    flatrate: false,
    discount: '0',
    isReorder: false,
    ...overrides,
});

const makeGallery = (id: string): Gallery => ({
    id,
    name: `Gallery ${id}`,
    slug: id,
    full_path: `parent/${id}`,
    type: 'delivery',
    is_live: false,
    is_public: true,
    gallery_group_id: `group-${id}`,
});

const makePhoto = (id: string, galleryId: string): Photo => ({
    id,
    gallery_id: galleryId,
    filename: `${id}.jpg`,
    lr_uuid: `${id}-uuid`,
    width: 1200,
    height: 800,
    url: `/${id}.jpg`,
    thumb_url: `/${id}-thumb.jpg`,
    rating: 0,
    comment: '',
    gallery: makeGallery(galleryId),
});

const centsGen = gen.oneOf(
    gen.int({min: -1000, max: 0}),
    gen.int({min: 0, max: 1199}),
    gen.int({min: 1200, max: 200000}),
    gen.constantFrom(0, 1, 99, 100, 1199, 1200, 1201, 99999, 100000, 100001),
);

describe('pricing calculators Tear properties', () => {
    propTest(
        'roundToPsychologicalValue is at least 1 EUR, integer, idempotent, cent-exact below 12 EUR and on the documented grid residues at or above 12 EUR',
        property(centsGen, (cents, cx) => {
            const out = roundToPsychologicalValue(cents);
            cx.collect(cents < 1200 ? 'below-12eur' : cents < 100000 ? '5eur-grid' : '50eur-grid');
            expect(Number.isInteger(out)).toBe(true);
            expect(out).toBeGreaterThanOrEqual(100);
            expect(roundToPsychologicalValue(out)).toBe(out);
            if (cents < 1200) {
                expect(out).toBe(Math.max(100, cents));
            } else if (cents < 100000) {
                expect(out % 100).toBe(0);
                expect([0, 400]).toContain(out % 500);
                expect(Math.abs(out - cents)).toBeLessThanOrEqual(350);
            } else {
                expect(((out % 5000) + 5000) % 5000).toBe(4900);
                expect(Math.abs(out - cents)).toBeLessThanOrEqual(2600);
            }
        }),
    );

    propTest(
        'calculateCustomStudioPrice discount never changes packagePrice, finalPrice never exceeds packagePrice, discountAbsolute is their difference, and cent text equals cent numbers',
        property(
            gen.int({min: 10000, max: 200000}),
            gen.int({min: 0, max: 20000}),
            gen.int({min: 0, max: 180}),
            gen.int({min: 0, max: 30}),
            gen.bool(),
            gen.bool(),
            gen.int({min: 100, max: 200}),
            (baseCents, hourlyCents, duration, images, isOutdoor, flatrate, multiplierHundredths) => {
                const shared = {
                    calc_base_price: baseCents,
                    calc_hourly_rate: hourlyCents,
                    duration,
                    images,
                    isOutdoor,
                    flatrate,
                    calc_flatrate_multiplier: (multiplierHundredths / 100).toFixed(2),
                };
                const noDiscount = calculateCustomStudioPrice(studioInput({...shared, discount: '0'}));
                const discount33 = calculateCustomStudioPrice(studioInput({...shared, discount: '33'}));
                const discount50 = calculateCustomStudioPrice(studioInput({...shared, discount: '50'}));
                const asText = calculateCustomStudioPrice(studioInput({
                    ...shared,
                    calc_base_price: String(baseCents),
                    calc_hourly_rate: String(hourlyCents),
                    discount: '33',
                }));

                expect(discount33.packagePrice).toBe(noDiscount.packagePrice);
                expect(discount50.packagePrice).toBe(noDiscount.packagePrice);
                expect(noDiscount.finalPrice).toBe(noDiscount.packagePrice);
                expect(noDiscount.discountAbsolute).toBe(0);
                for (const result of [noDiscount, discount33, discount50]) {
                    expect(Number.isFinite(result.packagePrice)).toBe(true);
                    expect(result.packagePrice).toBeGreaterThanOrEqual(0);
                    expect(result.finalPrice).toBeLessThanOrEqual(result.packagePrice);
                    expect(result.finalPrice).toBeGreaterThanOrEqual(0);
                    expect(result.discountAbsolute).toBe(result.packagePrice - result.finalPrice);
                }
                expect(discount50.finalPrice).toBeLessThanOrEqual(discount33.finalPrice);
                expect(asText).toEqual(discount33);
            },
        ),
    );

    propTest(
        'calculateCustomStudioPrice is non-decreasing in duration and images in the at-or-above 12 EUR regime, and reorder ignores the base price and is never pricier',
        property(
            gen.int({min: 2000, max: 50000}),
            gen.int({min: 0, max: 200000}),
            gen.int({min: 2000, max: 20000}),
            gen.int({min: 0, max: 180}),
            gen.int({min: 0, max: 30}),
            gen.int({min: 0, max: 30}),
            gen.int({min: 0, max: 30}),
            gen.bool(),
            (baseCents, otherBaseCents, hourlyCents, duration, durationOffset, images, imagesOffset, isOutdoor) => {
                const shared = {
                    calc_base_price: baseCents,
                    calc_hourly_rate: hourlyCents,
                    duration,
                    images,
                    isOutdoor,
                    discount: '0' as const,
                };
                const low = calculateCustomStudioPrice(studioInput(shared));
                const moreDuration = calculateCustomStudioPrice(studioInput({...shared, duration: duration + durationOffset}));
                const moreImages = calculateCustomStudioPrice(studioInput({...shared, images: images + imagesOffset}));
                const reorder = calculateCustomStudioPrice(studioInput({...shared, isReorder: true}));
                const reorderOtherBase = calculateCustomStudioPrice(studioInput({
                    ...shared,
                    calc_base_price: otherBaseCents,
                    isReorder: true,
                }));

                expect(moreDuration.packagePrice).toBeGreaterThanOrEqual(low.packagePrice);
                expect(moreImages.packagePrice).toBeGreaterThanOrEqual(low.packagePrice);
                expect(reorderOtherBase).toEqual(reorder);
                expect(reorder.packagePrice).toBeLessThanOrEqual(low.packagePrice);
            },
        ),
    );

    propTest(
        'calculateB2CFlexPrice reports packagePrice as finalPrice with zero discount, is non-decreasing in extraImages, and ignores fees that do not apply',
        property(
            gen.constantFrom('portrait', 'couple', 'nude'),
            gen.constantFrom('outdoor', 'outdoor_flash', 'indoor'),
            gen.bool(),
            gen.int({min: 20, max: 2000}),
            gen.int({min: 0, max: 200}),
            gen.int({min: 0, max: 500}),
            gen.int({min: 0, max: 30}),
            gen.int({min: 0, max: 30}),
            gen.int({min: 0, max: 30}),
            gen.int({min: 0, max: 500}),
            gen.int({min: 0, max: 500}),
            (type, setup, isFullyPrivate, baseEuros, setupEuros, privacyEuros, extraImages, extraOffset, extraFeeEuros, otherSetupEuros, otherPrivacyEuros) => {
                const shared: B2CFlexInput = {
                    type,
                    setup,
                    extraImages,
                    isFullyPrivate,
                    srp_base_price: baseEuros,
                    srp_setup_fee: setupEuros,
                    srp_privacy_fee: privacyEuros,
                    srp_extra_image_fee: extraFeeEuros,
                };
                const low = calculateB2CFlexPrice(shared);
                const moreImages = calculateB2CFlexPrice({...shared, extraImages: extraImages + extraOffset});
                const otherSetup = calculateB2CFlexPrice({...shared, srp_setup_fee: otherSetupEuros});
                const otherPrivacy = calculateB2CFlexPrice({...shared, srp_privacy_fee: otherPrivacyEuros});
                const indoor = calculateB2CFlexPrice({...shared, setup: 'indoor'});
                const outdoor = calculateB2CFlexPrice({...shared, setup: 'outdoor'});

                expect(low.finalPrice).toBe(low.packagePrice);
                expect(low.discountAbsolute).toBe(0);
                expect(Number.isFinite(low.packagePrice)).toBe(true);
                expect(low.packagePrice).toBeGreaterThanOrEqual(0);
                expect(moreImages.packagePrice).toBeGreaterThanOrEqual(low.packagePrice);
                if (setup === 'outdoor') {
                    expect(otherSetup).toEqual(low);
                }
                if (!(type === 'nude' && isFullyPrivate)) {
                    expect(otherPrivacy).toEqual(low);
                }
                expect(indoor.packagePrice).toBeGreaterThanOrEqual(outdoor.packagePrice);
            },
        ),
    );

    propTest(
        'galleryPricingSourcesFromPhotos collapses to one source per gallery in first-seen order with photoCounts summing to the input',
        property(
            gen.array(gen.int({min: 0, max: 2}), {minLength: 0, maxLength: 12}),
            (galleryIndexes) => {
                const photos = galleryIndexes.map((galleryIndex, occurrence) =>
                    makePhoto(`photo-${occurrence}`, `gallery-${galleryIndex}`));
                const sources = galleryPricingSourcesFromPhotos(photos);
                const inputIds = photos.map((photo) => photo.gallery_id);

                expect(sources.map((source) => source.galleryId)).toEqual([...new Set(inputIds)]);
                expect(new Set(sources.map((source) => source.galleryId)).size).toBe(sources.length);
                expect(sources.reduce((sum, source) => sum + source.photoCount, 0)).toBe(photos.length);
                for (const source of sources) {
                    expect(source.photoCount).toBeGreaterThanOrEqual(1);
                    expect(source.photoCount).toBe(inputIds.filter((id) => id === source.galleryId).length);
                    const galleryIndex = source.galleryId.slice('gallery-'.length);
                    expect(source.galleryGroupId).toBe(`group-gallery-${galleryIndex}`);
                    expect(source.galleryName).toBe(`Gallery gallery-${galleryIndex}`);
                }
            },
        ),
    );

    propTest(
        'galleryPricingSourcesFromPayload maps a valid summary and rejects duplicate ids, negative or fractional counts, and empty ids with null',
        property(
            gen.array(
                gen.tuple(gen.int({min: 0, max: 30}), gen.bool(), gen.bool()),
                {minLength: 0, maxLength: 4},
            ),
            gen.int({min: 1, max: 5}),
            gen.int({min: 0, max: 30}),
            (tuples, negativeMagnitude, fractionalBase) => {
                const payload = tuples.map(([photoCount, hasGroup, hasName], index) => ({
                    gallery_id: `gallery-${index}`,
                    gallery_group_id: hasGroup ? `group-${index}` : null,
                    gallery_name: hasName ? `Gallery ${index}` : '',
                    photo_count: photoCount,
                }));
                const expected = tuples.map(([photoCount, hasGroup, hasName], index) => ({
                    galleryId: `gallery-${index}`,
                    galleryGroupId: hasGroup ? `group-${index}` : undefined,
                    galleryName: hasName ? `Gallery ${index}` : undefined,
                    photoCount,
                }));

                expect(galleryPricingSourcesFromPayload(payload)).toEqual(expected);
                if (payload.length > 0) {
                    expect(galleryPricingSourcesFromPayload([...payload, payload[0]])).toBeNull();
                }
                expect(galleryPricingSourcesFromPayload([
                    {gallery_id: 'bad', gallery_group_id: null, gallery_name: '', photo_count: -negativeMagnitude},
                ])).toBeNull();
                expect(galleryPricingSourcesFromPayload([
                    {gallery_id: 'bad', gallery_group_id: null, gallery_name: '', photo_count: fractionalBase + 0.5},
                ])).toBeNull();
                expect(galleryPricingSourcesFromPayload([
                    {gallery_id: '', gallery_group_id: null, gallery_name: '', photo_count: 0},
                ])).toBeNull();
            },
        ),
    );

    propTest(
        'galleryPricingSourcesForMetaGallery prefers a valid payload including the empty array and falls back to the group tree for malformed payloads',
        property(
            gen.int({min: 0, max: 2}),
            gen.array(gen.int({min: 0, max: 1}), {minLength: 0, maxLength: 6}),
            gen.array(
                gen.tuple(gen.int({min: 0, max: 30}), gen.bool()),
                {minLength: 0, maxLength: 3},
            ),
            (kind, photoGalleryIndexes, tuples, cx) => {
                cx.collect(kind === 0 ? 'valid-payload' : kind === 1 ? 'malformed-absent' : 'malformed-entry');
                const group: GalleryGroup = {
                    id: 'meta-group',
                    name: 'Meta group',
                    parent_id: null,
                    galleries: [makeGallery('tree-gallery')],
                    children: [{
                        id: 'child-group',
                        name: 'Child group',
                        parent_id: 'meta-group',
                        galleries: [makeGallery('nested-gallery')],
                    }],
                };
                const photos = photoGalleryIndexes.map((galleryIndex, occurrence) =>
                    makePhoto(
                        `photo-${occurrence}`,
                        galleryIndex === 0 ? 'tree-gallery' : 'photo-only-gallery',
                    ));
                const validPayload = tuples.map(([photoCount, hasGroup], index) => ({
                    gallery_id: `server-gallery-${index}`,
                    gallery_group_id: hasGroup ? `server-group-${index}` : null,
                    gallery_name: `Server ${index}`,
                    photo_count: photoCount,
                }));

                if (kind === 0) {
                    expect(galleryPricingSourcesForMetaGallery(group, photos, validPayload))
                        .toEqual(galleryPricingSourcesFromPayload(validPayload));
                } else if (kind === 1) {
                    expect(galleryPricingSourcesForMetaGallery(group, photos, undefined))
                        .toEqual(galleryPricingSourcesFromGroup(group, photos));
                } else {
                    expect(galleryPricingSourcesForMetaGallery(group, photos, [
                        {gallery_id: 'broken', gallery_group_id: null, gallery_name: '', photo_count: -1},
                    ])).toEqual(galleryPricingSourcesFromGroup(group, photos));
                }
            },
        ),
    );

    propTest(
        'findGalleryGroup returns the nested group when the target is present, undefined when absent or undefined, and terminates on a visited cycle',
        property(
            gen.int({min: 0, max: 6}),
            (targetIndex) => {
                const ids = ['root', 'child-a', 'grandchild', 'child-b', 'other-child', 'second-root', 'absent'];
                const targetId = ids[targetIndex];
                const groups: GalleryGroup[] = [
                    {
                        id: 'root',
                        name: 'Root',
                        parent_id: null,
                        children: [
                            {
                                id: 'child-a',
                                name: 'Child A',
                                parent_id: 'root',
                                children: [{id: 'grandchild', name: 'Grandchild', parent_id: 'child-a'}],
                            },
                            {
                                id: 'child-b',
                                name: 'Child B',
                                parent_id: 'root',
                                children: [{id: 'other-child', name: 'Other child', parent_id: 'child-b'}],
                            },
                        ],
                    },
                    {id: 'second-root', name: 'Second root', parent_id: null},
                ];
                const found = findGalleryGroup(groups, targetId);

                if (targetId === 'absent') {
                    expect(found).toBeUndefined();
                } else {
                    expect(found?.id).toBe(targetId);
                }
                expect(findGalleryGroup(groups, undefined)).toBeUndefined();

                const cyclic: GalleryGroup = {id: 'cyclic', name: 'Cyclic', parent_id: null};
                cyclic.children = [cyclic];
                expect(findGalleryGroup([cyclic], 'absent')?.id).toBeUndefined();
                expect(findGalleryGroup([cyclic], 'cyclic')?.id).toBe('cyclic');
            },
        ),
    );
});

import {describe, expect, it} from 'vitest';
import {visibleCenter} from './dragGeometry';

describe('visibleCenter', () => {
    it('places a drag target inside the visible part of an oversized box', () => {
        const viewport = {width: 1280, height: 720};
        const point = visibleCenter(
            {x: 400, y: -1168, width: 300, height: 2400},
            viewport,
        );

        expect(point).toEqual({x: 550, y: 360});
        expect(point?.x).toBeGreaterThanOrEqual(0);
        expect(point?.x).toBeLessThanOrEqual(viewport.width);
        expect(point?.y).toBeGreaterThanOrEqual(0);
        expect(point?.y).toBeLessThanOrEqual(viewport.height);
    });

    it('returns null when the box is outside the viewport', () => {
        expect(visibleCenter(
            {x: 100, y: -400, width: 200, height: 100},
            {width: 1280, height: 720},
        )).toBeNull();
    });
});

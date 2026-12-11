export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Viewport {
    width: number;
    height: number;
}

export interface Point {
    x: number;
    y: number;
}

/** Returns the center of the part of a box that is actually inside the viewport. */
export function visibleCenter(box: Box, viewport: Viewport): Point | null {
    if (
        ![box.x, box.y, box.width, box.height, viewport.width, viewport.height].every(Number.isFinite)
        || box.width <= 0
        || box.height <= 0
        || viewport.width <= 0
        || viewport.height <= 0
    ) {
        return null;
    }

    const left = Math.max(0, box.x);
    const top = Math.max(0, box.y);
    const right = Math.min(viewport.width, box.x + box.width);
    const bottom = Math.min(viewport.height, box.y + box.height);
    if (right <= left || bottom <= top) return null;

    return {
        x: (left + right) / 2,
        y: (top + bottom) / 2,
    };
}

import { useSyncExternalStore } from 'react';

function matchMediaSupported(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/**
 * Reaktiver Media-Query-Hook via `useSyncExternalStore`: liest den initialen
 * `matches`-Wert, subscribiert auf `change`-Events und räumt den Listener beim
 * Unsubscribe/Unmount auf. Falls `window.matchMedia` nicht verfügbar ist
 * (SSR/jsdom ohne Polyfill), wird `false` zurückgegeben.
 */
export function useMediaQuery(query: string): boolean {
    const subscribe = (onStoreChange: () => void) => {
        if (!matchMediaSupported()) {
            return () => {};
        }
        const mediaQueryList = window.matchMedia(query);
        mediaQueryList.addEventListener('change', onStoreChange);
        return () => {
            mediaQueryList.removeEventListener('change', onStoreChange);
        };
    };

    const getSnapshot = () => {
        if (!matchMediaSupported()) {
            return false;
        }
        return window.matchMedia(query).matches;
    };

    return useSyncExternalStore(subscribe, getSnapshot);
}

/** True, sobald der Viewport ≥ 768px breit ist (Desktop-Breakpoint, entspricht Tailwind `md`). */
export function useIsDesktop(): boolean {
    return useMediaQuery('(min-width: 768px)');
}

/**
 * PB-02: true only for a fine pointer (mouse/trackpad). Tablets ≥768px report
 * a coarse pointer — enabling drag there sets `touch-none` on whole cards and
 * blocks swipe-scrolling the column.
 */
export function useIsPointerFine(): boolean {
    return useMediaQuery('(pointer: fine)');
}

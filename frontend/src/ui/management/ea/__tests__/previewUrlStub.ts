import {afterEach, beforeEach, vi} from 'vitest';

/**
 * jsdom ships no `URL.createObjectURL`. Stub it for one test file only and
 * restore the originals afterwards, so other suites keep their own URL object.
 * Call once at module/describe level; the hooks install the stub before every
 * test and undo it after every test.
 */
export function stubPreviewUrls(url = 'blob:ea-preview') {
    const createObjectURL = vi.fn(() => url);
    const revokeObjectURL = vi.fn();
    let originalCreate: typeof URL.createObjectURL | undefined;
    let originalRevoke: typeof URL.revokeObjectURL | undefined;

    beforeEach(() => {
        originalCreate = URL.createObjectURL;
        originalRevoke = URL.revokeObjectURL;
        Object.defineProperty(URL, 'createObjectURL', {
            value: createObjectURL, configurable: true, writable: true,
        });
        Object.defineProperty(URL, 'revokeObjectURL', {
            value: revokeObjectURL, configurable: true, writable: true,
        });
    });

    afterEach(() => {
        if (originalCreate === undefined) Reflect.deleteProperty(URL, 'createObjectURL');
        else Object.defineProperty(URL, 'createObjectURL', {
            value: originalCreate, configurable: true, writable: true,
        });
        if (originalRevoke === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL');
        else Object.defineProperty(URL, 'revokeObjectURL', {
            value: originalRevoke, configurable: true, writable: true,
        });
    });

    return {createObjectURL, revokeObjectURL};
}

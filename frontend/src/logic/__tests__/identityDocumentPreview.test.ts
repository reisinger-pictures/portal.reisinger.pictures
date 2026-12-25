import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildIdentityDocumentPreview,
    classifyIdentityDocument,
    identityDocumentFilename,
    readBlobAsDataUrl,
    revokePdfPreviewUrl,
} from '../identityDocumentPreview';

const blob = (type = 'image/png') => new Blob(['ausweis'], {type});

interface MockReader {
    onload: (() => void) | null;
    onerror: (() => void) | null;
    onabort: (() => void) | null;
    result: string | null;
    abort: ReturnType<typeof vi.fn>;
}

const readAsDataURL = vi.fn();
let heldReaders: MockReader[] = [];

function stubFileReader(result: string | null) {
    vi.stubGlobal('FileReader', class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: string | null = result;
        error = new Error('read failed');
        abort = vi.fn(() => {
            this.onabort?.();
        });
        readAsDataURL() {
            readAsDataURL();
            if (result === null) this.onerror?.();
            else this.onload?.();
        }
    });
}

function stubHoldingFileReader() {
    heldReaders = [];
    vi.stubGlobal('FileReader', class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: string | null = null;
        abort = vi.fn(() => {
            this.onabort?.();
        });
        readAsDataURL() {
            readAsDataURL();
            heldReaders.push(this);
        }
    });
}

describe('identityDocumentPreview (#354)', () => {
    const createObjectURL = vi.fn(() => 'blob:ausweis');
    const revokeObjectURL = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        heldReaders = [];
        vi.stubGlobal('URL', {createObjectURL, revokeObjectURL});
        stubFileReader('data:image/png;base64,YXVzd2Vpcw==');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('classifies by MIME first and falls back to the filename extension', () => {
        expect(classifyIdentityDocument('image/png', 'mine.pdf')).toMatchObject({
            kind: 'image', extension: 'png', isImage: true, isPdf: false,
        });
        expect(classifyIdentityDocument('', 'AUSWEIS.JPEG')).toMatchObject({
            kind: 'image', extension: 'jpg',
        });
        expect(classifyIdentityDocument('', 'scan.webp')).toMatchObject({
            kind: 'image', extension: 'webp',
        });
        expect(classifyIdentityDocument('application/pdf', 'ohne-endung')).toMatchObject({
            kind: 'pdf', extension: 'pdf', isPdf: true,
        });
        expect(classifyIdentityDocument('text/plain', 'ausweis.txt')).toMatchObject({
            kind: 'unknown', extension: '', isImage: false, isPdf: false,
        });
    });

    it('only ever builds the fixed safe filename', () => {
        expect(identityDocumentFilename('jpeg')).toBe('ausweis.jpg');
        expect(identityDocumentFilename('pdf')).toBe('ausweis.pdf');
        expect(identityDocumentFilename('../secret')).toBe('ausweis.bin');
    });

    it('reads a blob as a data URL and reports an unreadable blob as null', async () => {
        await expect(readBlobAsDataUrl(blob())).resolves.toBe('data:image/png;base64,YXVzd2Vpcw==');

        stubFileReader(null);
        await expect(readBlobAsDataUrl(blob())).resolves.toBeNull();
    });

    it('resolves null immediately for a pre-aborted signal without starting a read', async () => {
        const controller = new AbortController();
        controller.abort();

        await expect(readBlobAsDataUrl(blob(), controller.signal)).resolves.toBeNull();
        expect(readAsDataURL).not.toHaveBeenCalled();
    });

    it('aborts an in-flight FileReader and detaches handlers', async () => {
        stubHoldingFileReader();
        const controller = new AbortController();
        const pending = readBlobAsDataUrl(blob(), controller.signal);
        expect(heldReaders).toHaveLength(1);

        controller.abort();
        await expect(pending).resolves.toBeNull();
        expect(heldReaders[0].abort).toHaveBeenCalledTimes(1);
        expect(heldReaders[0].onload).toBeNull();
        expect(heldReaders[0].onerror).toBeNull();
        expect(heldReaders[0].onabort).toBeNull();

        // A late load event cannot change the already settled result.
        heldReaders[0].result = 'data:image/png;base64,YXVzd2Vpcw==';
        heldReaders[0].onload?.();
        await expect(pending).resolves.toBeNull();
    });

    it('turns an image into a data URL without an object URL', async () => {
        const preview = await buildIdentityDocumentPreview({
            blob: blob(), filename: 'ausweis.png', source: 'stored',
        });

        expect(preview).toMatchObject({ kind: 'image', objectUrl: null, source: 'stored' });
        expect(preview?.src).toMatch(/^data:image\/png;/);
        expect(createObjectURL).not.toHaveBeenCalled();
    });

    it('returns null for a pre-aborted signal without starting a preview read', async () => {
        const controller = new AbortController();
        controller.abort();

        await expect(buildIdentityDocumentPreview({
            blob: blob(), filename: 'ausweis.png', source: 'local', signal: controller.signal,
        })).resolves.toBeNull();
        expect(readAsDataURL).not.toHaveBeenCalled();
    });

    it('aborts an in-flight preview read when the signal fires', async () => {
        stubHoldingFileReader();
        const controller = new AbortController();
        const pending = buildIdentityDocumentPreview({
            blob: blob(), filename: 'ausweis.png', source: 'local', signal: controller.signal,
        });
        expect(heldReaders).toHaveLength(1);

        controller.abort();
        await expect(pending).resolves.toBeNull();
        expect(heldReaders[0].abort).toHaveBeenCalledTimes(1);
        expect(heldReaders[0].onload).toBeNull();
    });

    it('turns a PDF into a revocable blob frame URL', async () => {
        const preview = await buildIdentityDocumentPreview({
            blob: blob('application/pdf'), filename: 'ausweis.pdf', source: 'local',
        });

        expect(preview).toMatchObject({
            kind: 'pdf', src: 'blob:ausweis', objectUrl: 'blob:ausweis', source: 'local',
        });
        expect(createObjectURL).toHaveBeenCalledTimes(1);

        revokePdfPreviewUrl(preview?.objectUrl);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:ausweis');
    });

    it('shows nothing for an unsupported document', async () => {
        const preview = await buildIdentityDocumentPreview({
            blob: blob('text/plain'), filename: 'ausweis.txt', source: 'local',
        });

        expect(preview).toBeNull();
        expect(readAsDataURL).not.toHaveBeenCalled();
        expect(createObjectURL).not.toHaveBeenCalled();
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildIdentityDocumentPreview,
    classifyIdentityDocument,
    identityDocumentFilename,
    readBlobAsDataUrl,
    revokePdfPreviewUrl,
} from '../identityDocumentPreview';

const blob = (type = 'image/png') => new Blob(['ausweis'], {type});

const readAsDataURL = vi.fn();

function stubFileReader(result: string | null) {
    vi.stubGlobal('FileReader', class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result: string | null = result;
        error = new Error('read failed');
        readAsDataURL() {
            readAsDataURL();
            if (result === null) this.onerror?.();
            else this.onload?.();
        }
    });
}

describe('identityDocumentPreview (#354)', () => {
    const createObjectURL = vi.fn(() => 'blob:ausweis');
    const revokeObjectURL = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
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

    it('turns an image into a data URL without an object URL', async () => {
        const preview = await buildIdentityDocumentPreview({
            blob: blob(), filename: 'ausweis.png', source: 'stored',
        });

        expect(preview).toMatchObject({ kind: 'image', objectUrl: null, source: 'stored' });
        expect(preview?.src).toMatch(/^data:image\/png;/);
        expect(createObjectURL).not.toHaveBeenCalled();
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

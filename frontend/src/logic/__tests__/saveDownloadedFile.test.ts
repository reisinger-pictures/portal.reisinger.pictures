import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {saveDownloadedFile} from '../saveDownloadedFile';

/** AW-06: der Server-Dateiname gewinnt; ohne ihn greift der Fallback. */
describe('saveDownloadedFile (AW-06)', () => {
    let createObjectURL: ReturnType<typeof vi.fn>;
    let revokeObjectURL: ReturnType<typeof vi.fn>;
    let click: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        createObjectURL = vi.fn(() => 'blob:download');
        revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {
            createObjectURL,
            revokeObjectURL,
        }));
        click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('uses the server filename and revokes the object URL', () => {
        saveDownloadedFile(new Blob(['x']), 'EA-Monat-2026-05.zip', 'fallback.zip');

        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:download');
        expect(document.body.querySelector('a')).toBeNull();
    });

    it('falls back when the server sent no filename', () => {
        const downloads: string[] = [];
        click.mockImplementation(function (this: HTMLAnchorElement) {
            downloads.push(this.download);
        });

        saveDownloadedFile(new Blob(['x']), null, 'EA-Jahr-2026.zip');

        expect(downloads).toEqual(['EA-Jahr-2026.zip']);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:download');
    });

    it('revokes the object URL even when the click throws', () => {
        click.mockImplementation(() => {
            throw new Error('click failed');
        });

        expect(() => saveDownloadedFile(new Blob(['x']), 'datei.pdf', 'fallback.pdf'))
            .toThrow('click failed');
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:download');
    });
});

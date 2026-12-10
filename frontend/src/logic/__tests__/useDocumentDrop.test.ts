import {describe, expect, it, vi} from 'vitest';
import {uploadFilesSequentially} from '../useDocumentDrop';

const pdf = (name: string) => new File(['%PDF-1.4'], name, {type: 'application/pdf'});

describe('uploadFilesSequentially (owner decision 2026-12-10)', () => {
    it('verarbeitet alle Dateien nacheinander und fährt nach einem Fehler fort', async () => {
        const order: string[] = [];
        const files = [pdf('eins.pdf'), pdf('zwei.pdf'), pdf('drei.pdf')];

        const results = await uploadFilesSequentially(files, async (file) => {
            order.push(file.name);
            if (file.name === 'zwei.pdf') throw new Error('Server lehnt ab.');
            return file.name;
        });

        expect(order).toEqual(['eins.pdf', 'zwei.pdf', 'drei.pdf']);
        expect(results.map((result) => result.ok)).toEqual([true, false, true]);
        expect(results[1]).toMatchObject({file: files[1], ok: false, error: 'Server lehnt ab.'});
        expect(results[2]).toMatchObject({file: files[2], ok: true, value: 'drei.pdf'});
    });

    it('meldet eine Datei ohne Belegnummer als eigenen Fehlschlag, ohne sie zu überspringen', async () => {
        const process = vi.fn(async (file: File) => file.name);
        const files = [pdf('mit-nummer.pdf'), pdf('ohne-nummer.pdf'), pdf('auch-mit.pdf')];

        // D-104 per document: the per-file check reports the missing number
        // for exactly that file; the others still run.
        const results = await uploadFilesSequentially(files, process, {
            validate: (file) => file.name === 'ohne-nummer.pdf' ? 'Bitte eine Belegnummer angeben' : null,
        });

        expect(process).toHaveBeenCalledTimes(2);
        expect(process.mock.calls.map(([file]) => file.name)).toEqual(['mit-nummer.pdf', 'auch-mit.pdf']);
        expect(results.map((result) => result.ok)).toEqual([true, false, true]);
        expect(results[1]).toMatchObject({file: files[1], ok: false, error: 'Bitte eine Belegnummer angeben'});
    });

    it('nutzt die übergebene deutsche Fehlerübersetzung je Datei', async () => {
        const results = await uploadFilesSequentially(
            [pdf('kaputt.pdf')],
            async () => {
                throw Object.assign(new Error('422'), {info: {errors: {file: ['Die Datei ist ungültig.']}}});
            },
            {errorText: (cause) => {
                const info = (cause as {info?: {errors?: Record<string, string[]>}}).info;
                return info?.errors?.file?.[0] ?? 'Fallback';
            }},
        );

        expect(results).toEqual([
            expect.objectContaining({ok: false, error: 'Die Datei ist ungültig.'}),
        ]);
    });

    // GA-02 regression: after an abort, no further file is processed, but
    // every remaining file is still reported (as aborted) and progress is
    // announced per settled file.
    it('meldet nach Abbruch jede restliche Datei als abgebrochen, ohne sie zu verarbeiten', async () => {
        const controller = new AbortController();
        const progress: Array<[number, number]> = [];
        const process = vi.fn(async (file: File) => {
            if (file.name === 'eins.pdf') controller.abort();
            return file.name;
        });
        const files = [pdf('eins.pdf'), pdf('zwei.pdf'), pdf('drei.pdf')];

        const results = await uploadFilesSequentially(files, process, {
            signal: controller.signal,
            onProgress: (done, total) => progress.push([done, total]),
        });

        expect(process).toHaveBeenCalledTimes(1);
        expect(results.map((result) => result.ok)).toEqual([true, false, false]);
        expect(results[1]).toMatchObject({file: files[1], ok: false, error: 'Upload abgebrochen.'});
        expect(results[2]).toMatchObject({file: files[2], ok: false, error: 'Upload abgebrochen.'});
        expect(progress).toEqual([[1, 3], [2, 3], [3, 3]]);
    });
});

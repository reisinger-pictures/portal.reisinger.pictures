import {describe, expect, it} from 'vitest';
import {
    MONTHLY_SIGNATURE_REASONS,
    readMonthlySignatureFailure,
} from '../eaMonthlySignatureUpload';

describe('eaMonthlySignatureUpload — server rejection mapping (#311)', () => {
    it('maps stale content to the German message and the current-download hint', () => {
        const failure = readMonthlySignatureFailure(
            {
                info: {
                    error: 'Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für 11/2026.',
                    action: 'Erzeugen Sie den Monatsbericht neu, signieren Sie die aktuelle Fassung und laden Sie sie erneut hoch.',
                    reason: 'stale_content',
                },
            },
            'Allgemeiner Fehler',
        );

        expect(failure).toEqual({
            message: 'Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für 11/2026.',
            needsCurrentDownload: true,
        });
    });

    it('does not add the download hint for the other typed reasons', () => {
        for (const reason of MONTHLY_SIGNATURE_REASONS.filter((value) => value !== 'stale_content')) {
            const failure = readMonthlySignatureFailure(
                {info: {error: `Deutsche Meldung für ${reason}.`, reason}},
                'Allgemeiner Fehler',
            );

            expect(failure.message).toBe(`Deutsche Meldung für ${reason}.`);
            expect(failure.needsCurrentDownload).toBe(false);
        }
    });

    it('ignores obsolete marker reasons and unknown reasons', () => {
        const failure = readMonthlySignatureFailure(
            {info: {error: 'Der Beleg-Marker fehlt in der hochgeladenen Datei.', reason: 'marker_missing'}},
            'Allgemeiner Fehler',
        );

        expect(failure).toEqual({
            message: 'Der Beleg-Marker fehlt in der hochgeladenen Datei.',
            needsCurrentDownload: false,
        });
    });

    it('prefers German field errors over the aggregate message', () => {
        const failure = readMonthlySignatureFailure(
            Object.assign(new Error('Validation failed (and 1 more error)'), {
                info: {errors: {file: ['Bitte laden Sie eine PDF-Datei hoch.']}},
            }),
            'Allgemeiner Fehler',
        );

        expect(failure.message).toBe('Bitte laden Sie eine PDF-Datei hoch.');
        expect(failure.message).not.toContain('and 1 more error');
        expect(failure.needsCurrentDownload).toBe(false);
    });

    it('uses the fallback for an error without a body', () => {
        expect(readMonthlySignatureFailure('boom', 'Die Signatur konnte nicht hochgeladen werden.')).toEqual({
            message: 'Die Signatur konnte nicht hochgeladen werden.',
            needsCurrentDownload: false,
        });
    });
});

import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
    identityRejectionMessage,
    identityRejectionReason,
    uploadIdentityDocument,
} from '../contractIdentityUpload';

vi.mock('../../api', () => ({apiUpload: vi.fn()}));

describe('uploadIdentityDocument', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('posts a multipart FormData body to the token-scoped endpoint', async () => {
        const {apiUpload} = await import('../../api');
        const document = {
            id: 7,
            status: 'verified' as const,
            checked_at: '2026-12-08T12:00:00+00:00',
            name_matches: true,
            birthdate_valid: true,
            age_ok: true,
        };
        vi.mocked(apiUpload).mockResolvedValueOnce({document});
        const file = new File(['png'], 'ausweis.png', {type: 'image/png'});

        const result = await uploadIdentityDocument('personal-token', file);

        expect(apiUpload).toHaveBeenCalledWith(
            '/api/contracts/sign/personal-token/identity-document',
            expect.any(FormData),
        );
        const body = vi.mocked(apiUpload).mock.calls[0][1] as FormData;
        expect(body.get('document')).toBe(file);
        expect(result.document).toEqual(document);
    });
});

describe('identity rejection mapping', () => {
    it('maps typed reasons to German sentences and preserves the server fallback', () => {
        expect(identityRejectionMessage('name_mismatch', 'Fallback')).toBe('Der Name auf dem Ausweis entspricht nicht dem Unterzeichner.');
        expect(identityRejectionMessage('underage', 'Fallback')).toBe('Das erkannte Geburtsdatum ergibt ein Alter unter 18 Jahren.');
        expect(identityRejectionMessage('birthdate_invalid', 'Fallback')).toBe('Auf dem Ausweis wurde kein gültiges Geburtsdatum erkannt.');
        expect(identityRejectionMessage('no_text', 'Fallback')).toBe('Im Dokument wurde kein lesbarer Text gefunden. Bitte fotografieren Sie den Ausweis vollständig, gerade und ohne Schatten oder Blendung und versuchen Sie es erneut.');
        expect(identityRejectionMessage(undefined, 'Servertext')).toBe('Servertext');
        // VT-14: every remaining reason gives a concrete next step.
        expect(identityRejectionMessage('mime', 'Fallback')).toContain('höchstens 10 MB');
        expect(identityRejectionMessage('too_large', 'Fallback')).toContain('höchstens 10 MB');
        expect(identityRejectionMessage('raster', 'Fallback')).toContain('ohne Blendung');
        expect(identityRejectionMessage('environment', 'Fallback')).toContain('ohne Blendung');
        expect(identityRejectionMessage('no_text', 'Fallback')).toContain('vollständig, gerade und ohne Schatten oder Blendung');
        expect(identityRejectionMessage('not_required', 'Fallback')).toBe('Für diesen Vertrag ist kein Ausweisdokument erforderlich.');
    });

    it('reads the reason only from a well-shaped error info object', () => {
        expect(identityRejectionReason({info: {reason: 'mime'}})).toBe('mime');
        expect(identityRejectionReason({info: {reason: 42}})).toBeUndefined();
        expect(identityRejectionReason(new Error('plain'))).toBeUndefined();
        expect(identityRejectionReason(null)).toBeUndefined();
    });
});

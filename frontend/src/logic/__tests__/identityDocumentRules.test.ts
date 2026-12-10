import {describe, expect, it} from 'vitest';
import {selectedFileRejection} from '../useDocumentDrop';
import {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_IMAGE_MIME_TYPES,
    IDENTITY_DOCUMENT_MAX_BYTES,
    IDENTITY_DOCUMENT_MIME_TYPES,
} from '../identityDocumentRules';

describe('shared identity-document upload rules (#399/R8)', () => {
    it('uses the same four MIME types for customer, model, and contract identity pickers', () => {
        expect(IDENTITY_DOCUMENT_ACCEPT.filter((token) => !token.startsWith('.')))
            .toEqual(IDENTITY_DOCUMENT_MIME_TYPES);
        expect(IDENTITY_DOCUMENT_IMAGE_MIME_TYPES).toEqual([
            'image/png',
            'image/jpeg',
            'image/webp',
        ]);
    });

    it('keeps the picker boundary equal to the server 10 MiB limit', () => {
        expect(IDENTITY_DOCUMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
        const accept = IDENTITY_DOCUMENT_ACCEPT;
        const atLimit = new File(['x'], 'identity.pdf', {type: 'application/pdf'});
        const overLimit = new File(['x'], 'identity.pdf', {type: 'application/pdf'});
        Object.defineProperty(atLimit, 'size', {value: IDENTITY_DOCUMENT_MAX_BYTES});
        Object.defineProperty(overLimit, 'size', {value: IDENTITY_DOCUMENT_MAX_BYTES + 1});

        expect(selectedFileRejection(atLimit, {accept, maxBytes: IDENTITY_DOCUMENT_MAX_BYTES})).toBeNull();
        expect(selectedFileRejection(overLimit, {accept, maxBytes: IDENTITY_DOCUMENT_MAX_BYTES}))
            .toBe('Die Datei ist zu groß. Maximal 10 MB erlaubt.');
    });
});

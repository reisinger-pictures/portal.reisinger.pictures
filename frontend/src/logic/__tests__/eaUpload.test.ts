import {describe, expect, it} from 'vitest';
import {
    EA_DOCUMENT_ACCEPT,
    EA_DOCUMENT_MAX_BYTES,
    EA_INTAKE_ACCEPT,
    isEaDocumentTooLarge,
} from '../eaUpload';
import {isAcceptedDocumentFile} from '../useDocumentDrop';

// #399/R3: ONE accept/size source for every EA surface. The MIME triple is
// the backend `mimes:pdf,png,jpeg` set; extensions ride along for files
// whose browser reports an empty MIME type.
describe('eaUpload · gemeinsame EA-Accept-/Größenquelle (#399/R3)', () => {
    it('enthält genau die MIME-Typen des Backend-Validators plus Suffixe', () => {
        expect(EA_DOCUMENT_ACCEPT).toEqual([
            'application/pdf', '.pdf', 'image/png', '.png', 'image/jpeg', '.jpg', '.jpeg',
        ]);
        expect(EA_DOCUMENT_ACCEPT.filter((token) => !token.startsWith('.'))).toEqual([
            'application/pdf', 'image/png', 'image/jpeg',
        ]);
    });

    it('hält den bisherigen Picker-accept-String unverändert', () => {
        expect(EA_INTAKE_ACCEPT).toBe('application/pdf,image/png,image/jpeg');
    });

    it('kappt bei exakt 10 MiB wie der Server (max:10240 KiB)', () => {
        expect(EA_DOCUMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
        const atLimit = new File(['x'], 'beleg.pdf', {type: 'application/pdf'});
        Object.defineProperty(atLimit, 'size', {value: EA_DOCUMENT_MAX_BYTES});
        expect(isEaDocumentTooLarge(atLimit)).toBe(false);
        const overLimit = new File(['x'], 'beleg.pdf', {type: 'application/pdf'});
        Object.defineProperty(overLimit, 'size', {value: EA_DOCUMENT_MAX_BYTES + 1});
        expect(isEaDocumentTooLarge(overLimit)).toBe(true);
    });

    it('entscheidet bei leerem MIME-Typ über die Endung (ersetzt isAcceptedIntakeFile)', () => {
        expect(isAcceptedDocumentFile(new File(['x'], 'beleg.PNG', {type: ''}), EA_DOCUMENT_ACCEPT)).toBe(true);
        expect(isAcceptedDocumentFile(new File(['x'], 'beleg.txt', {type: ''}), EA_DOCUMENT_ACCEPT)).toBe(false);
        expect(isAcceptedDocumentFile(new File(['x'], 'beleg.pdf', {type: 'text/plain'}), EA_DOCUMENT_ACCEPT)).toBe(false);
    });
});

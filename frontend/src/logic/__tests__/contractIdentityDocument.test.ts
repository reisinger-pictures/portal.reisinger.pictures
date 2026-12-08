import {describe, expect, it} from 'vitest';
import {needsIdentityDocumentHint} from '../contractIdentityDocument';

describe('needsIdentityDocumentHint', () => {
    it('recognizes the explicit category keys akt and boudoir', () => {
        expect(needsIdentityDocumentHint(['akt'])).toBe(true);
        expect(needsIdentityDocumentHint(['portrait', 'boudoir'])).toBe(true);
        expect(needsIdentityDocumentHint([' AKT '])).toBe(true);
    });

    it('stays hidden for unknown, empty or absent categories', () => {
        expect(needsIdentityDocumentHint(['portrait'])).toBe(false);
        expect(needsIdentityDocumentHint([])).toBe(false);
        expect(needsIdentityDocumentHint(null)).toBe(false);
        expect(needsIdentityDocumentHint(undefined)).toBe(false);
    });
});

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
    clearManualInvoiceDraft,
    loadManualInvoiceDraft,
    manualInvoiceDraftStorageKey,
    saveManualInvoiceDraft,
    type ManualInvoiceDraft,
} from '../manualInvoiceDraft';

const identity = {brand: 'rp', userId: 'user-42'};

const draft = (overrides: Partial<ManualInvoiceDraft> = {}): ManualInvoiceDraft => ({
    version: 1,
    ...identity,
    type: 'invoice',
    formData: {
        type: 'invoice',
        invoice_number: '',
        date: '2026-12-10',
        due_date: 'Zahlbar sofort nach Erhalt der Rechnung.',
        service_date: '10.12.2026',
        validity: '',
        customer_name: 'Max Mustermann',
        customer_company: '',
        customer_street: '',
        customer_zip: '',
        customer_city: '',
        customer_country: '',
        customer_email: '',
        customer_uid: '',
        terms_html: '',
    },
    items: [{type: 'item', description: 'Leistung', notes: '', qty: 1, price: 100}],
    discounts: [],
    dueDateOption: '0',
    serviceDateDirty: false,
    invoiceNumberDirty: false,
    ...overrides,
});

describe('manual invoice draft persistence', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('round-trips validated draft data within its user, brand and document-type scope', () => {
        const value = draft({
            items: [{type: 'item', description: 'Leistung', notes: '', qty: 1, price: 1234.56}],
            discounts: [{type: 'discount_fixed', description: 'Rabatt', notes: '', price: 12.34}],
        });

        saveManualInvoiceDraft(value);

        const raw = localStorage.getItem(manualInvoiceDraftStorageKey(identity, 'invoice'));
        if (raw === null) throw new Error('Expected the manual invoice draft to be stored.');
        const stored = JSON.parse(raw) as {
            items: Array<{price_cents: number; price?: number}>;
            discounts: Array<{price_cents: number; price?: number}>;
        };
        expect(stored.items[0]).toEqual({type: 'item', description: 'Leistung', notes: '', qty: 1, price_cents: 123456});
        expect(stored.discounts[0]).toEqual({
            type: 'discount_fixed',
            description: 'Rabatt',
            notes: '',
            price_cents: 1234,
        });
        expect(stored.items[0]?.price).toBeUndefined();
        expect(stored.discounts[0]?.price).toBeUndefined();

        expect(loadManualInvoiceDraft(identity, 'invoice')).toEqual(value);
        expect(loadManualInvoiceDraft(identity, 'offer')).toBeNull();
        expect(loadManualInvoiceDraft({brand: 'buy', userId: identity.userId}, 'invoice')).toBeNull();
        expect(loadManualInvoiceDraft({brand: identity.brand, userId: 'other-user'}, 'invoice')).toBeNull();
    });

    it('discards malformed or identity-mismatched storage values before returning them', () => {
        const key = manualInvoiceDraftStorageKey(identity, 'invoice');
        localStorage.setItem(key, JSON.stringify({...draft(), userId: 'other-user'}));

        expect(loadManualInvoiceDraft(identity, 'invoice')).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();

        localStorage.setItem(key, '{not-json');
        expect(loadManualInvoiceDraft(identity, 'invoice')).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();
    });

    it('does not persist unsupported fields or data beyond the bounded schema', () => {
        const key = manualInvoiceDraftStorageKey(identity, 'invoice');
        localStorage.setItem(key, JSON.stringify({
            ...draft(),
            access_token: 'secret',
        }));

        expect(loadManualInvoiceDraft(identity, 'invoice')).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();

        saveManualInvoiceDraft({
            ...draft(),
            items: [{type: 'item', description: 'x'.repeat(10_001), notes: '', qty: 1, price: 100}],
        });
        expect(localStorage.getItem(key)).toBeNull();
    });

    it('clears only the selected brand, user and document-type draft', () => {
        const invoice = draft();
        const offer = draft({
            type: 'offer',
            formData: {...draft().formData, type: 'offer'},
        });
        saveManualInvoiceDraft(invoice);
        saveManualInvoiceDraft(offer);

        clearManualInvoiceDraft(identity, 'invoice');

        expect(loadManualInvoiceDraft(identity, 'invoice')).toBeNull();
        expect(loadManualInvoiceDraft(identity, 'offer')).toEqual(offer);
    });
});

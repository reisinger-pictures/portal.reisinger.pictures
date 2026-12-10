import {z} from 'zod';
import type {DocumentFormData, InvoiceDiscount, InvoiceItem} from '../api';

const invoiceItemSchema = z.object({
    type: z.literal('item'),
    description: z.string().max(10_000),
    notes: z.string().max(10_000),
    qty: z.number().finite(),
    price_cents: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict();

const invoiceDiscountSchema = z.object({
    type: z.enum(['discount_fixed', 'discount_percent']),
    description: z.string().max(10_000),
    notes: z.string().max(10_000),
    price_cents: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict();

const formDataSchema = z.object({
    type: z.enum(['invoice', 'offer']),
    invoice_number: z.string().max(256),
    date: z.string().max(64),
    due_date: z.string().max(10_000),
    service_date: z.string().max(256),
    validity: z.string().max(10_000),
    customer_name: z.string().max(10_000),
    customer_company: z.string().max(10_000),
    customer_street: z.string().max(10_000),
    customer_zip: z.string().max(256),
    customer_city: z.string().max(10_000),
    customer_country: z.string().max(256),
    customer_email: z.string().max(10_000),
    customer_uid: z.string().max(256),
    terms_html: z.string().max(100_000),
}).strict();

const manualInvoiceDraftSchema = z.object({
    version: z.literal(1),
    brand: z.string().min(1).max(128),
    userId: z.string().min(1).max(128),
    type: z.enum(['invoice', 'offer']),
    formData: formDataSchema,
    items: z.array(invoiceItemSchema).max(500),
    discounts: z.array(invoiceDiscountSchema).max(500),
    dueDateOption: z.string().max(64),
    serviceDateDirty: z.boolean(),
    invoiceNumberDirty: z.boolean(),
}).strict().superRefine((draft, context) => {
    if (draft.formData.type !== draft.type) {
        context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', 'type'],
            message: 'Draft document type does not match its storage scope.',
        });
    }
});

const toPersistedCents = (majorUnits: number): number | null => {
    if (!Number.isFinite(majorUnits) || majorUnits < 0) return null;
    const cents = Math.round(majorUnits * 100);
    if (!Number.isSafeInteger(cents) || cents < 0) return null;
    // The editor accepts euro amounts with at most two fractional digits.
    // Reject unexpected precision instead of silently persisting a rounded value.
    if (Math.abs(majorUnits * 100 - cents) > 0.000001) return null;
    return cents;
};

export interface ManualInvoiceDraft {
    version: 1;
    brand: string;
    userId: string;
    type: 'invoice' | 'offer';
    formData: DocumentFormData;
    items: InvoiceItem[];
    discounts: InvoiceDiscount[];
    dueDateOption: string;
    serviceDateDirty: boolean;
    invoiceNumberDirty: boolean;
}

export interface ManualInvoiceDraftIdentity {
    brand: string;
    userId: string;
}

export const manualInvoiceDraftStorageKey = (
    identity: ManualInvoiceDraftIdentity,
    type: 'invoice' | 'offer',
): string => `manual-invoice-draft-v1:${encodeURIComponent(identity.brand)}:${encodeURIComponent(identity.userId)}:${type}`;

const getRawDraft = (key: string): string | null => {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    } catch {
        return null;
    }
};

export function loadManualInvoiceDraft(
    identity: ManualInvoiceDraftIdentity,
    type: 'invoice' | 'offer',
): ManualInvoiceDraft | null {
    const key = manualInvoiceDraftStorageKey(identity, type);
    const raw = getRawDraft(key);
    if (raw === null) return null;

    try {
        const parsed = manualInvoiceDraftSchema.safeParse(JSON.parse(raw) as unknown);
        if (parsed.success
            && parsed.data.brand === identity.brand
            && parsed.data.userId === identity.userId
            && parsed.data.type === type) {
            return {
                ...parsed.data,
                items: parsed.data.items.map(({price_cents, ...item}) => ({
                    ...item,
                    price: price_cents / 100,
                })),
                discounts: parsed.data.discounts.map(({price_cents, ...discount}) => ({
                    ...discount,
                    price: price_cents / 100,
                })),
            };
        }
    } catch {
        // Malformed local state is discarded below; it never enters React state.
    }

    clearManualInvoiceDraft(identity, type);
    return null;
}

export function saveManualInvoiceDraft(draft: ManualInvoiceDraft): void {
    const items = draft.items.map((item) => {
        const priceCents = toPersistedCents(item.price);
        if (priceCents === null) return null;
        return {
            type: item.type,
            description: item.description,
            notes: item.notes,
            qty: item.qty,
            price_cents: priceCents,
        };
    });
    const discounts = draft.discounts.map((discount) => {
        const priceCents = toPersistedCents(discount.price);
        if (priceCents === null) return null;
        return {
            type: discount.type,
            description: discount.description,
            notes: discount.notes,
            price_cents: priceCents,
        };
    });
    if (items.some((item) => item === null) || discounts.some((discount) => discount === null)) return;

    const parsed = manualInvoiceDraftSchema.safeParse({...draft, items, discounts});
    if (!parsed.success) return;

    try {
        localStorage.setItem(
            manualInvoiceDraftStorageKey(draft, draft.type),
            JSON.stringify(parsed.data),
        );
    } catch {
        // Editing and PDF generation remain usable if browser storage is blocked.
    }
}

export function clearManualInvoiceDraft(
    identity: ManualInvoiceDraftIdentity,
    type: 'invoice' | 'offer',
): void {
    try {
        localStorage.removeItem(manualInvoiceDraftStorageKey(identity, type));
    } catch {
        // Discard and successful generation remain usable if storage is blocked.
    }
}

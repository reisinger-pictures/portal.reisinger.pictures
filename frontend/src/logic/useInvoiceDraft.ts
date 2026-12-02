import {useState} from 'react';
import {t} from "@lingui/core/macro";
import {useUI} from '../ui/components/UIContext';
import {apiDownload, DocumentFormData, InvoiceDiscount, InvoiceItem} from '../api';
import {formatDateToDE, formatLocaleDate, moveArrayItemUp, moveArrayItemDown} from './utils';
import {
    calculateEditorInvoiceTotal,
    calculateEditorManualInvoiceSubtotal,
    serializeManualInvoiceLines,
} from './contractPricing';
import {useEaNextInvoiceNumber} from './useEa';

/**
 * Check if an InvoiceItem is an empty placeholder row (type=item, description+notes blank,
 * default qty=1, price=0). Used to consistently filter out leftover empty rows across
 * multiple data-loading paths (K-01 / K-02).
 */
export function isEmptyRow(i: InvoiceItem): boolean {
    if (i.type === 'item') {
        return !i.description.trim() && !i.notes.trim() && i.qty === 1 && i.price === 0;
    }
    if (i.type === 'discount_fixed' || i.type === 'discount_percent') {
        return !i.description.trim() && !i.notes.trim() && i.price === 0;
    }
    return false;
}

function getApiErrorInfo(error: unknown): Record<string, unknown> | null {
    if (typeof error !== 'object' || error === null || !('info' in error)) return null;
    const info = error.info;
    if (typeof info !== 'object' || info === null) return null;
    return info as Record<string, unknown>;
}

function getInvoiceErrorMessage(error: unknown, fallback: string): string {
    const info = getApiErrorInfo(error);
    if (info) {
        if (typeof info.message === 'string' && info.message) return info.message;
        if (typeof info.error === 'string' && info.error) return info.error;
        if (typeof info.errors === 'object' && info.errors !== null) {
            const firstError = Object.values(info.errors)[0];
            if (Array.isArray(firstError) && typeof firstError[0] === 'string') {
                return firstError[0];
            }
        }
    }
    return error instanceof Error && error.message ? error.message : fallback;
}

function getInvoiceTotals(items: InvoiceItem[], discounts: InvoiceDiscount[]): {subtotal: number; total: number} {
    try {
        return {
            subtotal: calculateEditorManualInvoiceSubtotal(items) / 100,
            total: calculateEditorInvoiceTotal(items, discounts) / 100,
        };
    } catch {
        return {subtotal: 0, total: 0};
    }
}

export function useInvoiceDraft(type: 'invoice' | 'offer' = 'invoice') {
    const {showToast, setUnsavedChanges} = useUI();
    const isOffer = type === 'offer';

    const getOfferValidUntil = () => {
        const d = new Date();
        d.setDate(d.getDate() + 14);
        const validUntil = formatLocaleDate(d);
        return t`Gültig bis ${validUntil}`;
    };
    const getInvoiceDefaultDue = () => t`Zahlbar sofort nach Erhalt der Rechnung.`;

    const [isGenerating, setIsGenerating] = useState(false);
    const [dueDateOption, setDueDateOption] = useState('0');
    const [serviceDateDirty, setServiceDateDirty] = useState(false);

    const [formData, setFormData] = useState<DocumentFormData>(() => ({
        type,
        invoice_number: (isOffer ? 'A-' : 'R-') + new Date().getFullYear() + '-' + Math.floor(100 + Math.random() * 900),
        date: new Date().toISOString().split('T')[0],
        due_date: isOffer ? getOfferValidUntil() : getInvoiceDefaultDue(),
        service_date: isOffer ? '' : formatDateToDE(new Date().toISOString().split('T')[0]),
        validity: '',
        customer_name: '',
        customer_company: '',
        customer_street: '',
        customer_zip: '',
        customer_city: '',
        customer_country: '',
        customer_email: '',
        customer_uid: '',
        terms_html: '',
    }));
    const [invoiceNumberDirty, setInvoiceNumberDirty] = useState(false);

    // #292: Der SWR-Key folgt dem Jahr des Rechnungsdatums. Die Anfrage ist ein
    // reiner Lesevorgang: sie reserviert keine Nummer. Der Hook läuft auch für
    // Angebote (unbedingte Hook-Reihenfolge), sein Ergebnis wird dort ignoriert.
    const dateYear = Number(formData.date.slice(0, 4));
    const invoiceYear = Number.isInteger(dateYear) && dateYear >= 1000 && dateYear <= 9999
        ? dateYear
        : new Date().getFullYear();
    const {data: numberPreview, error: numberPreviewError} = useEaNextInvoiceNumber(invoiceYear);

    const suggestedNumber = !isOffer && !invoiceNumberDirty && !numberPreviewError
        ? numberPreview?.invoice_number
        : undefined;
    // Ableiten statt in den State zu schreiben: eine später eintreffende
    // Vorschau darf eine vom Nutzer eingegebene Nummer nie überschreiben.
    const effectiveFormData: DocumentFormData = suggestedNumber
        ? {...formData, invoice_number: suggestedNumber}
        : formData;

    const [items, setItems] = useState<InvoiceItem[]>([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    const [discounts, setDiscounts] = useState<InvoiceDiscount[]>([]);

    const [isDirty, setIsDirty] = useState(false);
    const markDirty = () => {
        if (!isDirty) {
            setIsDirty(true);
            setUnsavedChanges(true);
        }
    };

    const handleUpdateField = (field: string, value: string) => {
        markDirty();
        if (field === 'invoice_number') setInvoiceNumberDirty(true);
        setFormData(p => {
            const next = {...p, [field]: value};
            if (field === 'date' && !isOffer && !serviceDateDirty) {
                next.service_date = formatDateToDE(value);
            }
            return next;
        });
    };

    const handleOptionChange = (opt: string) => {
        markDirty();
        setDueDateOption(opt);
        if (opt === '0') {
            handleUpdateField('due_date', isOffer ? getOfferValidUntil() : getInvoiceDefaultDue());
        }
    };

    const handleServiceDateManualChange = (val: string) => {
        markDirty();
        setServiceDateDirty(true);
        handleUpdateField('service_date', val);
    };

    const handleItemChange = (index: number, field: string, value: string | number) => {
        markDirty();
        setItems(prev => {
            const newArr = [...prev];
            newArr[index] = {...newArr[index], [field]: value};
            return newArr;
        });
    };

    const handleDiscountChange = (index: number, field: string, value: string | number) => {
        markDirty();
        setDiscounts(prev => {
            const newArr = [...prev];
            newArr[index] = {...newArr[index], [field]: value};
            return newArr;
        });
    };

    const addItem = () => {
        markDirty();
        setItems(prev => [...prev, {type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    };

    const removeItem = (index: number) => {
        markDirty();
        setItems(prev => prev.filter((_, i) => i !== index));
    };

    const moveItemUp = (index: number) => {
        if (index === 0) return;
        markDirty();
        setItems(prev => moveArrayItemUp(prev, index));
    };

    const moveItemDown = (index: number) => {
        if (index === items.length - 1) return;
        markDirty();
        setItems(prev => moveArrayItemDown(prev, index));
    };

    const addDiscount = () => {
        markDirty();
        setDiscounts(prev => [...prev, {type: 'discount_fixed', description: '', notes: '', price: 0}]);
    };

    const removeDiscount = (index: number) => {
        markDirty();
        setDiscounts(prev => prev.filter((_, i) => i !== index));
    };

    const moveDiscountUp = (index: number) => {
        if (index === 0) return;
        markDirty();
        setDiscounts(prev => moveArrayItemUp(prev, index));
    };

    const moveDiscountDown = (index: number) => {
        setDiscounts(prev => moveArrayItemDown(prev, index));
        markDirty();
    };

    const handleAddPackageFromCalculator = (newItem: InvoiceItem, newDiscount: InvoiceDiscount | null) => {
        markDirty();
        setItems(prev => [newItem, ...prev.filter(i => !isEmptyRow(i))]);
        if (newDiscount) {
            setDiscounts(prev => [...prev, newDiscount]);
        }
    };

    const handleMultiUpdate = (updates: Record<string, string>) => {
        markDirty();
        if ('invoice_number' in updates) setInvoiceNumberDirty(true);
        setFormData(prev => ({...prev, ...updates}));
    };

    const loadExtractedData = (data: {
        customer_name?: string;
        customer_company?: string;
        customer_street?: string;
        customer_zip?: string;
        customer_city?: string;
        customer_country?: string;
        customer_email?: string;
        customer_uid?: string;
        terms_html?: string;
        items: InvoiceItem[];
        discounts: InvoiceDiscount[];
    }) => {
        markDirty();
        setFormData(prev => ({
            ...prev,
            customer_name: data.customer_name || '',
            customer_company: data.customer_company || '',
            customer_street: data.customer_street || '',
            customer_zip: data.customer_zip || '',
            customer_city: data.customer_city || '',
            customer_country: data.customer_country || '',
            customer_email: data.customer_email || '',
            customer_uid: data.customer_uid || '',
            terms_html: data.terms_html || '',
        }));
        // Consistent with handleAddPackageFromCalculator (K-01): drop empty placeholder rows.
        // If after filtering nothing is left, provide a single empty row as fallback.
        const filtered = data.items.filter(i => !isEmptyRow(i));
        setItems(filtered.length > 0 ? filtered : [{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts(data.discounts);
    };

    const handleDownload = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsGenerating(true);
        try {
            const { blob } = await apiDownload('/api/management/invoices/manual', {
                method: 'POST',
                headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
                body: JSON.stringify({
                    ...effectiveFormData,
                    items: serializeManualInvoiceLines(items, discounts),
                }),
            });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = (isOffer ? 'Angebot-' : 'Rechnung-') + effectiveFormData.invoice_number + '.pdf';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setIsDirty(false);
            setUnsavedChanges(false);
            showToast('success', t`Dokument wurde erstellt.`);
        } catch (error: unknown) {
            let niceMsg = getInvoiceErrorMessage(error, t`Fehler beim Generieren (Bitte Eingaben prüfen).`);
            if (niceMsg.includes('items.') && niceMsg.includes('description')) niceMsg = t`Bitte alle Titel/Namen bei den Leistungen ausfüllen.`;
            showToast('error', niceMsg);
        }
        setIsGenerating(false);
    };

    const {subtotal, total} = getInvoiceTotals(items, discounts);
    const hasInvalidItems = items.some(i =>
        i.type !== 'item'
        || !i.description.trim()
        || i.qty <= 0
        || !Number.isFinite(i.price)
        || i.price < 0,
    ) || discounts.some(d =>
        (d.type !== 'discount_fixed' && d.type !== 'discount_percent')
        || !d.description.trim()
        || !Number.isFinite(d.price)
        || d.price < 0,
    );
    let canSerialize = true;
    try {
        serializeManualInvoiceLines(items, discounts);
    } catch {
        canSerialize = false;
    }
    const isFormValid = items.length > 0 && !hasInvalidItems && canSerialize;

    return {
        // State
        formData: effectiveFormData,
        items,
        discounts,
        dueDateOption,
        isGenerating,
        isOffer,
        isDirty,

        // Handlers
        handleUpdateField,
        handleOptionChange,
        handleServiceDateManualChange,
        handleItemChange,
        handleDiscountChange,
        addItem,
        removeItem,
        moveItemUp,
        moveItemDown,
        addDiscount,
        removeDiscount,
        moveDiscountUp,
        moveDiscountDown,
        handleAddPackageFromCalculator,
        handleMultiUpdate,
        loadExtractedData,
        handleDownload,

        // Derived
        subtotal,
        total,
        hasInvalidItems,
        isFormValid,
    };
}

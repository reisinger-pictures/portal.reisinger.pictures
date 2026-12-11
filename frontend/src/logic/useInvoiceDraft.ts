import {useEffect, useState} from 'react';
import {t} from "@lingui/core/macro";
import {useUI} from '../ui/components/UIContext';
import {apiDownload, DocumentFormData, InvoiceDiscount, InvoiceItem} from '../api';
import {formatDateToDE, formatLocaleDate, moveArrayItemUp, moveArrayItemDown} from './utils';
import {getBrandFromHostname} from './brandRegistry';
import {useAuth} from './useAuth';
import {
    clearManualInvoiceDraft,
    loadManualInvoiceDraft,
    saveManualInvoiceDraft,
    type ManualInvoiceDraft,
} from './manualInvoiceDraft';
import {
    calculateEditorInvoiceTotal,
    calculateEditorManualInvoiceSubtotal,
    serializeManualInvoiceLines,
} from './contractPricing';
import {firstServerValidationError, isFutureIsoDate} from './eaInputGuards';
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
    // #404: die deutsche Feldmeldung (422) unverändert zuerst — die
    // generische `message` der Antwort würde sie verdecken.
    const fieldError = firstServerValidationError(error);
    if (fieldError !== null) return fieldError;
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

const PREVIEW_URL_REVOKE_DELAY_MS = 60_000;

/**
 * RE-16: die Vorschau in einem neuen Tab öffnen. Das Fenster wurde vor dem
 * Request geöffnet, damit der Popup-Blocker den Nutzer-Klick sieht; war er
 * blockiert (`null`), übernimmt ein `_blank`-Anker. Die Object-URL wird erst
 * verzögert freigegeben, damit der bereits geöffnete Tab das PDF laden kann,
 * statt ihn mit sofortigem Revoke auf eine tote URL zu zeigen.
 */
function openPdfPreview(blob: Blob, previewWindow: Window | null): void {
    const url = URL.createObjectURL(blob);
    if (previewWindow !== null) {
        previewWindow.location.href = url;
    } else {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    }
    window.setTimeout(() => {
        if (typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
        }
    }, PREVIEW_URL_REVOKE_DELAY_MS);
}

function getOfferValidUntil(): string {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    const validUntil = formatLocaleDate(d);
    return t`Gültig bis ${validUntil}`;
}

function suggestOfferNumber(): string {
    return 'A-' + new Date().getFullYear() + '-' + Math.floor(100 + Math.random() * 900);
}

function getInvoiceDefaultDue(): string {
    return t`Zahlbar sofort nach Erhalt der Rechnung.`;
}

function createDefaultFormData(type: 'invoice' | 'offer'): DocumentFormData {
    const isOffer = type === 'offer';
    const date = new Date().toISOString().split('T')[0];
    return {
        type,
        invoice_number: isOffer ? suggestOfferNumber() : '',
        date,
        due_date: isOffer ? getOfferValidUntil() : getInvoiceDefaultDue(),
        service_date: isOffer ? '' : formatDateToDE(date),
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
    };
}

export function useInvoiceDraft(type: 'invoice' | 'offer' = 'invoice') {
    const {showToast, setUnsavedChanges} = useUI();
    const {user} = useAuth();
    const isOffer = type === 'offer';
    const brand = getBrandFromHostname(window.location.hostname);
    const identity = user ? {brand, userId: user.id} : null;
    const identityKey = identity === null ? null : `${identity.brand}:${identity.userId}:${type}`;

    const [isGenerating, setIsGenerating] = useState(false);
    const [dueDateOption, setDueDateOption] = useState('0');
    const [serviceDateDirty, setServiceDateDirty] = useState(false);

    // RE-10: für Rechnungen kein clientseitiger Zufallsstartwert mehr.
    // Leer heißt: noch keine Server-Vorschau und keine eigene Nummer —
    // das Feld behauptet dann auch keine Server-Nummer. Angebote behalten
    // ihren `A-`-Vorschlag (kein `r`-Kreis, keine Reservierung).
    const [formData, setFormData] = useState<DocumentFormData>(() => createDefaultFormData(type));
    const [invoiceNumberDirty, setInvoiceNumberDirty] = useState(false);
    // RE-10: die beim Generieren tatsächlich gedruckte Nummer. Sobald sie
    // steht, ist die Nummer fest (kein „Vorschlag“ mehr) und das Feld
    // nicht mehr editierbar.
    const [reservedInvoiceNumber, setReservedInvoiceNumber] = useState<string | null>(null);

    // #292: Der SWR-Key folgt dem Jahr des Rechnungsdatums. Die Anfrage ist ein
    // reiner Lesevorgang: sie reserviert keine Nummer — reserviert wird
    // erst beim Generieren (RE-10). Der Hook läuft auch für Angebote
    // (unbedingte Hook-Reihenfolge), sein Ergebnis wird dort ignoriert.
    const dateYear = Number(formData.date.slice(0, 4));
    const invoiceYear = Number.isInteger(dateYear) && dateYear >= 1000 && dateYear <= 9999
        ? dateYear
        : new Date().getFullYear();
    const {data: numberPreview, error: numberPreviewError} = useEaNextInvoiceNumber(invoiceYear);

    const suggestedNumber = !isOffer && !invoiceNumberDirty && !reservedInvoiceNumber && !numberPreviewError
        ? numberPreview?.invoice_number
        : undefined;
    // RE-10: Vorschau fehlgeschlagen — das Feld zeigt dann keine
    // erfundene Server-Nummer, sondern bleibt leer/eigene Eingabe.
    const invoiceNumberPreviewFailed = !isOffer && !reservedInvoiceNumber && !!numberPreviewError;
    // Ableiten statt in den State zu schreiben: eine später eintreffende
    // Vorschau darf eine vom Nutzer eingegebene Nummer nie überschreiben.
    const effectiveFormData: DocumentFormData = suggestedNumber
        ? {...formData, invoice_number: suggestedNumber}
        : formData;

    const [items, setItems] = useState<InvoiceItem[]>([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    const [discounts, setDiscounts] = useState<InvoiceDiscount[]>([]);

    const [isDirty, setIsDirty] = useState(false);
    const [draftHydratedFor, setDraftHydratedFor] = useState<string | null>(null);
    const [pendingDraft, setPendingDraft] = useState<ManualInvoiceDraft | null>(null);
    const isDraftReady = identityKey !== null && draftHydratedFor === identityKey;

    // Hydration beim Identitätswechsel direkt in der Renderphase anpassen
    // (React-Muster „state during render“ statt setState-in-effect):
    // der gespeicherte Entwurf ist externer Zustand (localStorage).
    if (identityKey !== null && user?.id && draftHydratedFor !== identityKey) {
        setDraftHydratedFor(identityKey);
        const draftIdentity = {brand, userId: user.id};
        const saved = loadManualInvoiceDraft(draftIdentity, type);
        setPendingDraft(saved);
        setFormData(createDefaultFormData(type));
        setItems([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts([]);
        setDueDateOption('0');
        setServiceDateDirty(false);
        setInvoiceNumberDirty(false);
        setIsDirty(false);
        setReservedInvoiceNumber(null);
        // Kein setUnsavedChanges hier: fremder State darf nicht während des
        // Renders gesetzt werden — der Sync-Effekt unten führt ihn nach.
    }

    useEffect(() => {
        if (isDraftReady) setUnsavedChanges(isDirty && pendingDraft === null);
    }, [isDraftReady, isDirty, pendingDraft, setUnsavedChanges]);

    useEffect(() => {
        if (!isDraftReady || !user?.id || !isDirty || reservedInvoiceNumber !== null) return;
        saveManualInvoiceDraft({
            version: 1,
            brand,
            userId: user.id,
            type,
            formData,
            items,
            discounts,
            dueDateOption,
            serviceDateDirty,
            invoiceNumberDirty,
        });
    }, [
        discounts,
        dueDateOption,
        formData,
        brand,
        invoiceNumberDirty,
        isDirty,
        isDraftReady,
        items,
        reservedInvoiceNumber,
        serviceDateDirty,
        type,
        user?.id,
    ]);

    const markDirty = () => {
        if (!isDirty) {
            setIsDirty(true);
        }
    };

    const restoreSavedDraft = () => {
        if (pendingDraft === null) return;
        setFormData({
            ...pendingDraft.formData,
            // A server preview is neither saved nor restored. The current
            // read-only preview is fetched again and still reserves only
            // when the document is generated (RE-10).
            invoice_number: !isOffer && !pendingDraft.invoiceNumberDirty
                ? ''
                : pendingDraft.formData.invoice_number,
        });
        setItems(pendingDraft.items);
        setDiscounts(pendingDraft.discounts);
        setDueDateOption(pendingDraft.dueDateOption);
        setServiceDateDirty(pendingDraft.serviceDateDirty);
        setInvoiceNumberDirty(pendingDraft.invoiceNumberDirty);
        setReservedInvoiceNumber(null);
        setIsDirty(true);
        setPendingDraft(null);
    };

    const discardSavedDraft = () => {
        if (identity !== null) clearManualInvoiceDraft(identity, type);
        setPendingDraft(null);
        setFormData(createDefaultFormData(type));
        setItems([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts([]);
        setDueDateOption('0');
        setServiceDateDirty(false);
        setInvoiceNumberDirty(false);
        setReservedInvoiceNumber(null);
        setIsDirty(false);
    };

    const handleUpdateField = (field: string, value: string) => {
        // RE-10: nach dem Generieren ist die Nummer fest reserviert.
        if (field === 'invoice_number' && reservedInvoiceNumber) return;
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
        const nextUpdates = {...updates};
        // RE-10: eine reservierte Nummer wird nie überschrieben.
        if (reservedInvoiceNumber) delete nextUpdates.invoice_number;
        if ('invoice_number' in nextUpdates) setInvoiceNumberDirty(true);
        setFormData(prev => ({...prev, ...nextUpdates}));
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
        // RE-09: nur nicht-leere extrahierte Felder übernehmen — ein fehlendes
        // Feld im PDF darf bereits Getipptes nie mit '' überschreiben.
        setFormData(prev => {
            const next = {...prev};
            const fields = ['customer_name', 'customer_company', 'customer_street', 'customer_zip', 'customer_city', 'customer_country', 'customer_email', 'customer_uid', 'terms_html'] as const;
            for (const field of fields) {
                const value = data[field];
                if (value !== undefined && value.trim() !== '') next[field] = value;
            }
            return next;
        });
        // Consistent with handleAddPackageFromCalculator (K-01): drop empty placeholder rows.
        // RE-09: liefert die Extraktion keine Zeilen, bleiben bereits erfasste
        // Zeilen stehen; nur ein noch leerer Entwurf bekommt die Platzhalterzeile.
        const filtered = data.items.filter(i => !isEmptyRow(i));
        setItems(prev => filtered.length > 0 ? filtered : (prev.length > 0 ? prev : [{type: 'item', description: '', notes: '', qty: 1, price: 0}]));
        setDiscounts(prev => data.discounts.length > 0 ? data.discounts : prev);
    };

    // RE-10/RE-16: Erzeugen und Vorschau senden denselben Payload — die
    // Vorschau zeigt exakt das Dokument, das der Server erzeugen würde.
    const buildManualDocumentRequest = () => {
        const requestedNumber = effectiveFormData.invoice_number;
        // RE-10: nur die unveränderte Server-Vorschau darf der Server bei
        // einer Kollision auf die nächste freie Nummer umnummerieren;
        // eine manuell getippte Nummer bleibt eine feste Identität (422).
        const isSuggestion = suggestedNumber !== undefined && suggestedNumber === requestedNumber;
        return {
            requestedNumber,
            body: JSON.stringify({
                ...effectiveFormData,
                ...(isSuggestion ? {invoice_number_is_suggestion: true} : {}),
                items: serializeManualInvoiceLines(items, discounts),
            }),
        };
    };

    const handleDownload = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsGenerating(true);
        try {
            const {requestedNumber, body} = buildManualDocumentRequest();
            const {blob, filename} = await apiDownload('/api/management/invoices/manual', {
                method: 'POST',
                headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
                body,
            });
            // Der Server trägt die tatsächlich gedruckte Nummer im
            // Dateinamen (`Content-Disposition`); daraus liest der Hook
            // die reservierte Nummer, statt die angefragte zu glauben.
            let actualNumber = requestedNumber;
            if (filename) {
                const fromServer = filename.replace(/^Rechnung-/, '').replace(/\.pdf$/i, '');
                if (fromServer && !fromServer.includes('/')) actualNumber = fromServer;
            }
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = (isOffer ? 'Angebot-' : 'Rechnung-') + actualNumber + '.pdf';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setIsDirty(false);
            if (identity !== null) clearManualInvoiceDraft(identity, type);
            if (!isOffer) {
                setInvoiceNumberDirty(true);
                setReservedInvoiceNumber(actualNumber);
                setFormData(prev => prev.invoice_number === actualNumber
                    ? prev
                    : {...prev, invoice_number: actualNumber});
                if (actualNumber !== requestedNumber) {
                    showToast('info', t`Die Nummer ${requestedNumber} war bereits vergeben; die Rechnung wurde mit ${actualNumber} erstellt.`);
                } else {
                    showToast('success', t`Dokument wurde erstellt.`);
                }
            } else {
                showToast('success', t`Dokument wurde erstellt.`);
            }
        } catch (error: unknown) {
            let niceMsg = getInvoiceErrorMessage(error, t`Fehler beim Generieren (Bitte Eingaben prüfen).`);
            if (niceMsg.includes('items.') && niceMsg.includes('description')) niceMsg = t`Bitte alle Titel/Namen bei den Leistungen ausfüllen.`;
            showToast('error', niceMsg);
        }
        setIsGenerating(false);
    };

    // RE-16: die nebenwirkungsfreie Vorschau — gleicher Payload wie beim
    // Erzeugen, aber kein Dirty-Reset, kein gelöschter Entwurf und keine
    // reservierte Nummer. Einzige Zustandsänderung ist das Generating-Flag.
    const handlePreview = async () => {
        if (isGenerating) return;
        const previewWindow = window.open('', '_blank');
        setIsGenerating(true);
        try {
            const {body} = buildManualDocumentRequest();
            const {blob} = await apiDownload('/api/management/invoices/manual/preview', {
                method: 'POST',
                headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
                body,
            });
            openPdfPreview(blob, previewWindow);
        } catch (error: unknown) {
            previewWindow?.close();
            let niceMsg = getInvoiceErrorMessage(error, t`Fehler beim Erstellen der Vorschau (Bitte Eingaben prüfen).`);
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
    // #404: ein Zukunfts-Rechnungsdatum blockiert vor dem Absenden (Server
    // weist es mit derselben deutschen Meldung ab).
    const isFormValid = isDraftReady && items.length > 0 && !hasInvalidItems && canSerialize && !isFutureIsoDate(effectiveFormData.date)
        // RE-10: ohne Vorschau bleibt das Feld leer — generiert wird erst
        // mit einer (vorgeschlagenen oder eigenen) Nummer.
        && effectiveFormData.invoice_number.trim() !== '';

    return {
        // State
        formData: effectiveFormData,
        items,
        discounts,
        dueDateOption,
        isGenerating,
        isOffer,
        isDirty,
        isDraftReady,
        hasPendingDraft: isDraftReady && pendingDraft !== null,

        // Handlers
        restoreSavedDraft,
        discardSavedDraft,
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
        handlePreview,

        // Derived
        subtotal,
        total,
        hasInvalidItems,
        isFormValid,
        reservedInvoiceNumber,
        isInvoiceNumberReserved: reservedInvoiceNumber !== null,
        invoiceNumberPreviewFailed,
    };
}

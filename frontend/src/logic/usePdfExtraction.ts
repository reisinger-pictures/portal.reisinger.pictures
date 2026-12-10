import {useState} from 'react';
import {t} from "@lingui/core/macro";
import {useUI} from '../ui/components/UIContext';
import {apiUpload, InvoiceDiscount, InvoiceItem} from '../api';
import {fixedPointToMajorUnits, MANUAL_QUANTITY_SCALE} from './contractPricing';
import {firstServerValidationError} from './eaInputGuards';
import {selectedFileRejection} from './useDocumentDrop';

/**
 * RE-09: Fehler deutsch melden. Die Feldmeldung des Servers (422) bleibt
 * erhalten; ein rohes `err.message` (z. B. „Failed to fetch“ im Netzwerkfall)
 * wird nie gezeigt — stattdessen die deutsche Fallback-Meldung.
 */
function extractionErrorMessage(err: unknown): string {
    const fieldError = firstServerValidationError(err);
    if (fieldError !== null) return fieldError;
    const info = err !== null && typeof err === 'object' && 'info' in err ? err.info : null;
    if (info !== null && typeof info === 'object') {
        const record = info as Record<string, unknown>;
        if (typeof record.message === 'string' && record.message.trim() !== '') return record.message;
        if (typeof record.error === 'string' && record.error.trim() !== '') return record.error;
    }
    return t`Das Angebot konnte nicht gelesen werden.`;
}

/** Server `mimes:pdf|max:10240` for `/extract-offer` — picker and drop pre-check (#399/R6+R7). */
export const OFFER_PDF_ACCEPT = ['application/pdf', '.pdf'];
export const OFFER_PDF_MAX_BYTES = 10 * 1024 * 1024;

export interface PdfExtractionOptions {
    /**
     * `full` (default) maps items and discounts from the extraction response.
     * `summary` is the explicit opt-out for surfaces that only consume the
     * customer fields: the returned `items`/`discounts` are then empty by
     * contract, never silently dropped mid-mapping.
     */
    mapping?: 'full' | 'summary';
    /** Success toast; a surface with its own wording passes its existing text. */
    successMessage?: string;
}

export interface ExtractedData {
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
}

type ExtractedWireItem = InvoiceItem & {quantity_scale?: number};
type ExtractedWireDiscount = InvoiceDiscount & {qty?: number; quantity_scale?: number};

export interface OfferExtractionResponse {
    customer_name?: string;
    customer_company?: string;
    customer_street?: string;
    customer_zip?: string;
    customer_city?: string;
    customer_country?: string;
    customer_email?: string;
    customer_uid?: string;
    terms_html?: string;
    items?: Array<ExtractedWireItem | ExtractedWireDiscount>;
    error?: string;
    message?: string;
}

export function usePdfExtraction(
    onDataExtracted: (data: ExtractedData) => void,
    options: PdfExtractionOptions = {},
) {
    const {showToast} = useUI();
    const [isExtracting, setIsExtracting] = useState(false);

    const processPdfFile = async (file: File) => {
        // #399/R7: the picker previously reached the request unchecked; the
        // drop surfaces shared this guard already. One check for both paths.
        const rejection = selectedFileRejection(file, {
            accept: OFFER_PDF_ACCEPT,
            maxBytes: OFFER_PDF_MAX_BYTES,
            rejectMessage: t`Bitte lade eine gültige PDF-Datei hoch.`,
        });
        if (rejection !== null) {
            showToast('error', rejection);
            return;
        }

        const fd = new FormData();
        fd.append('pdf', file);
        setIsExtracting(true);

        try {
            const data = await apiUpload<OfferExtractionResponse>('/api/management/invoices/extract-offer', fd);

            // #399/R6: one mapping for every surface. `summary` surfaces say
            // so explicitly (see PdfExtractionOptions); the default `full`
            // mapping never discards items/discounts.
            const includeItems = options.mapping !== 'summary';
            const items: InvoiceItem[] = includeItems ? (data.items
                ?.filter((row): row is ExtractedWireItem => row.type === 'item')
                .map((row) => ({
                    type: row.type,
                    description: row.description,
                    notes: row.notes,
                    qty: row.quantity_scale === MANUAL_QUANTITY_SCALE
                        ? fixedPointToMajorUnits(row.qty, MANUAL_QUANTITY_SCALE)
                        : row.qty,
                    price: fixedPointToMajorUnits(row.price),
                })) || []) : [];

            const discounts: InvoiceDiscount[] = includeItems ? (data.items
                ?.filter((row): row is ExtractedWireDiscount => row.type !== 'item')
                .map((row) => ({
                    type: row.type,
                    description: row.description,
                    notes: row.notes,
                    price: fixedPointToMajorUnits(row.price),
                })) || []) : [];

            onDataExtracted({
                customer_name: data.customer_name || '',
                customer_company: data.customer_company || '',
                customer_street: data.customer_street || '',
                customer_zip: data.customer_zip || '',
                customer_city: data.customer_city || '',
                customer_country: data.customer_country || '',
                customer_email: data.customer_email || '',
                customer_uid: data.customer_uid || '',
                terms_html: data.terms_html || '',
                items,
                discounts,
            });

            // RE-09: Erfolg nur melden, wenn etwas übernommen wurde — eine
            // leere Extraktion ist kein Erfolg (Teilerfolg bleibt Erfolg).
            const scalarTaken = [data.customer_name, data.customer_company, data.customer_street, data.customer_zip, data.customer_city, data.customer_country, data.customer_email, data.customer_uid, data.terms_html]
                .filter((value) => value !== undefined && value.trim() !== '').length;
            if (scalarTaken > 0 || items.length > 0 || discounts.length > 0) {
                showToast('success', options.successMessage ?? t`Angebotsdaten erfolgreich übernommen!`);
            } else {
                showToast('info', t`Im Angebot wurden keine Daten gefunden, die übernommen werden konnten.`);
            }
        } catch (err: unknown) {
            showToast('error', extractionErrorMessage(err));
        } finally {
            setIsExtracting(false);
        }
    };

    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        await processPdfFile(file);
        e.target.value = '';
    };

    return {isExtracting, processPdfFile, handleFileUpload};
}

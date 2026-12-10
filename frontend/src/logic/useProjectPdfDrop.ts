import {t} from "@lingui/core/macro";
import {useDocumentDrop} from './useDocumentDrop';
import {
    ExtractedData,
    OFFER_PDF_ACCEPT,
    OFFER_PDF_MAX_BYTES,
    usePdfExtraction,
} from './usePdfExtraction';

/**
 * #399/R6: the projects board used to run its own extraction fetch that
 * discarded items/discounts. It now delegates to the one extraction hook
 * (`usePdfExtraction`, full mapping) and the shared `useDocumentDrop`; this
 * wrapper only keeps the board's drag-handler shape and its success wording.
 * The board handler intentionally consumes just the customer summary
 * (name/e-mail for the project prefill) — the mapped items/discounts are
 * present on the `ExtractedData`, not dropped by the hook.
 */
export function useProjectPdfDrop(onExtracted: (data: ExtractedData) => void) {
    const {isExtracting, processPdfFile, handleFileUpload} = usePdfExtraction(onExtracted, {
        mapping: 'full',
        successMessage: t`Angebot erkannt – Kundenname und E-Mail vorbefüllt (neues Projekt in „Angebot“ prüfen)`,
    });

    const {isDragging, handleDragOver, handleDragLeave, handleDrop} = useDocumentDrop({
        accept: OFFER_PDF_ACCEPT,
        onFile: (file) => {
            void processPdfFile(file);
        },
        maxBytes: OFFER_PDF_MAX_BYTES,
        rejectMessage: t`Bitte lade eine gültige PDF-Datei hoch.`,
    });

    return {
        isDragging,
        isExtracting,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        /** Same pipeline as the drop, for the board's visible picker button (#400). */
        processFile: processPdfFile,
        handleFileUpload,
    };
}

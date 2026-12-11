import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useEffect, useState} from 'react';
import {usePermissions} from '../../logic/usePermissions';
import ErrorMessage from '../components/ErrorMessage';
import WysiwygEditor from '../components/WysiwygEditor';
import RecipientFormSection from './components/RecipientFormSection';
import ManualDocumentHeader from './components/ManualDocumentHeader';
import ShootingCalculatorModal from './components/ShootingCalculatorModal';
import InvoiceItemsTable from './components/invoice/InvoiceItemsTable';
import InvoiceDiscountsSection from './components/invoice/InvoiceDiscountsSection';
import InvoiceTotalSummary from './components/invoice/InvoiceTotalSummary';
import InvoiceDragDropZone from './components/invoice/InvoiceDragDropZone';
import {useInvoiceDraft} from '../../logic/useInvoiceDraft';
import {useDocumentDrop} from '../../logic/useDocumentDrop';
import {OFFER_PDF_ACCEPT, OFFER_PDF_MAX_BYTES, usePdfExtraction} from '../../logic/usePdfExtraction';

export interface ManagementManualInvoiceViewProps {
    type?: 'invoice' | 'offer';
}

export default function ManagementManualInvoiceView({type = 'invoice'}: ManagementManualInvoiceViewProps) {
    const {isSuperAdmin} = usePermissions();
    const docType = type;

    const draft = useInvoiceDraft(type);
    const {
        formData,
        items,
        discounts,
        dueDateOption,
        isGenerating,
        isOffer,
        isDirty,
        hasPendingDraft,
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
        subtotal,
        total,
        hasInvalidItems,
        isFormValid,
        isInvoiceNumberReserved,
        invoiceNumberPreviewFailed,
    } = draft;

    const {isExtracting, processPdfFile, handleFileUpload} = usePdfExtraction(loadExtractedData);
    // #399/R6: the shared document drop instead of a surface-local drag hook;
    // an offer document itself takes no import drop (picker hidden there too).
    const {isDragging, handleDragOver, handleDragLeave, handleDrop} = useDocumentDrop({
        accept: OFFER_PDF_ACCEPT,
        onFile: (file) => {
            void processPdfFile(file);
        },
        maxBytes: OFFER_PDF_MAX_BYTES,
        // RE-08: während der Extraktion kein zweiter Import und kein Absenden.
        disabled: isOffer || isExtracting,
        rejectMessage: t`Bitte lade eine gültige PDF-Datei hoch.`,
    });

    const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);

    useEffect(() => {
        if (!isDirty) return;
        const handler = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [isDirty]);

    // RE-11: der Grund für den gesperrten Knopf ist sichtbarer Text (nicht nur
    // ein Hover-title). Geprüft wird, was Server (`GenerateManualInvoiceRequest`)
    // und `isFormValid` tatsächlich verlangen — Empfängerfelder sind optional
    // und werden daher nicht als fehlend behauptet.
    const missingFields: string[] = [];
    if (formData.invoice_number.trim() === '') missingFields.push(isOffer ? t`Angebotsnummer` : t`Belegnummer`);
    if (formData.date.trim() === '') missingFields.push(isOffer ? t`Angebotsdatum` : t`Rechnungsdatum`);
    if (formData.due_date.trim() === '') missingFields.push(isOffer ? t`Hinweistext (Gültigkeit & Annahme)` : t`Zahlungsziel / Fälligkeitstext`);
    const itemsInvalid = items.length === 0
        || hasInvalidItems === true
        || items.some((item) => item.description.trim() === '')
        || discounts.some((discount) => discount.description.trim() === '');
    if (itemsInvalid) missingFields.push(t`Titel bei allen Leistungen, gültige Menge und Preis`);
    const missingText = missingFields.join(', ');
    const submitBlocked = !isFormValid || missingFields.length > 0;

    if (!isSuperAdmin) return <div className="p-8"><ErrorMessage message={t`Keine Berechtigung.`}/></div>;

    if (hasPendingDraft) {
        return (
            <div className="p-6 md:p-10 max-w-6xl mx-auto w-full">
                <section className="card bg-base-100 border border-base-300 shadow-sm"
                    aria-labelledby="manual-invoice-saved-draft-title" data-testid="manual-invoice-saved-draft-prompt">
                    <div className="card-body">
                        <h1 id="manual-invoice-saved-draft-title" className="card-title text-primary">
                            <Trans>Gespeicherten Entwurf gefunden</Trans>
                        </h1>
                        <p><Trans>Möchten Sie den gespeicherten Entwurf wiederherstellen oder verwerfen?</Trans></p>
                        <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn btn-primary min-h-11" onClick={restoreSavedDraft}>
                                <Trans>Entwurf wiederherstellen</Trans>
                            </button>
                            <button type="button" className="btn btn-outline min-h-11" onClick={discardSavedDraft}>
                                <Trans>Entwurf verwerfen</Trans>
                            </button>
                        </div>
                    </div>
                </section>
            </div>
        );
    }

    return (
        <div
            data-testid="manual-invoice-dropzone"
            className={`p-6 md:p-10 max-w-6xl mx-auto w-full relative transition-colors duration-200 ${isDragging ? 'bg-primary/5 rounded-box border-2 border-dashed border-primary' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <InvoiceDragDropZone
                isDragging={isDragging}
                isOffer={isOffer}
                onFileUpload={handleFileUpload}
                disabled={isExtracting}
            />

            {isExtracting && (
                <p className="alert alert-info text-sm mb-4" role="status" aria-live="polite" data-testid="manual-invoice-extracting">
                    <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                    <Trans>Angebot wird gelesen …</Trans>
                </p>
            )}

            <form onSubmit={handleDownload} className="grid grid-cols-1 gap-4">
                <ManualDocumentHeader
                    docType={docType}
                    data={formData}
                    dueDateOption={dueDateOption}
                    onUpdate={handleUpdateField}
                    onOptionChange={handleOptionChange}
                    onServiceDateChange={handleServiceDateManualChange}
                    invoiceNumberReserved={isInvoiceNumberReserved}
                    invoiceNumberPreviewFailed={invoiceNumberPreviewFailed}
                />

                <RecipientFormSection formData={formData} onUpdate={handleUpdateField}
                                      onMultiUpdate={handleMultiUpdate}/>

                <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                    <div className="flex justify-between items-center border-b border-base-300 pb-2 mb-4">
                        <h2 className="font-bold text-xl text-primary"><Trans>Leistungen / Positionen</Trans></h2>
                        <div className="flex gap-2">
                            <button type="button" onClick={() => setIsCalculatorOpen(true)}
                                    className="btn btn-sm btn-primary">
                                    <span className="iconify mdi--calculator"></span> <Trans>Paket-Kalkulator</Trans>
                                </button>
                        </div>
                    </div>

                    <InvoiceItemsTable
                        items={items}
                        onItemChange={handleItemChange}
                        onAddItem={addItem}
                        onRemoveItem={removeItem}
                        onMoveItemUp={moveItemUp}
                        onMoveItemDown={moveItemDown}
                    />

                    <InvoiceDiscountsSection
                        discounts={discounts}
                        subtotal={subtotal}
                        onDiscountChange={handleDiscountChange}
                        onAddDiscount={addDiscount}
                        onRemoveDiscount={removeDiscount}
                        onMoveDiscountUp={moveDiscountUp}
                        onMoveDiscountDown={moveDiscountDown}
                    />

                    <InvoiceTotalSummary total={total}/>
                </div>

                {isOffer && (
                    <div className="bg-base-100 p-6 rounded-box border border-primary/30 shadow-md">
                        <h2 className="font-bold text-xl mb-4 text-primary"><Trans>Angebotstext (Einleitung)</Trans></h2>
                        <WysiwygEditor value={formData.terms_html} onChange={v => handleUpdateField('terms_html', v)}/>
                    </div>
                )}

                {!isOffer && (
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <h2 className="font-bold text-xl mb-4"><Trans>Zusatztexte / Sonderkonditionen</Trans></h2>
                        <WysiwygEditor value={formData.terms_html} onChange={v => handleUpdateField('terms_html', v)}/>
                    </div>
                )}

                <div className="form-actions pt-4 pb-20 flex flex-wrap gap-3">
                    <button type="submit" disabled={isGenerating || isExtracting || submitBlocked}
                            className="btn btn-primary btn-lg shadow-xl"
                            aria-busy={isGenerating || isExtracting}
                            aria-describedby={missingFields.length > 0 ? 'manual-invoice-submit-hint' : undefined}>
                        {isGenerating ? <span className="loading loading-spinner"></span> : <Trans>PDF Generieren</Trans>}
                    </button>
                    <button type="button" onClick={() => void handlePreview()}
                            disabled={isGenerating || isExtracting || submitBlocked}
                            className="btn btn-outline btn-lg shadow-xl"
                            aria-describedby={missingFields.length > 0 ? 'manual-invoice-submit-hint' : undefined}>
                        <Trans>Vorschau</Trans>
                    </button>
                </div>
                {missingFields.length > 0 && (
                    <p className="text-sm text-warning-strong" id="manual-invoice-submit-hint" data-testid="manual-invoice-submit-hint">
                        <Trans>Bitte ausfüllen: {missingText}.</Trans>
                    </p>
                )}
            </form>

            <ShootingCalculatorModal
                isOpen={isCalculatorOpen}
                onClose={() => setIsCalculatorOpen(false)}
                onAddPackage={handleAddPackageFromCalculator}
            />
        </div>
    );
}

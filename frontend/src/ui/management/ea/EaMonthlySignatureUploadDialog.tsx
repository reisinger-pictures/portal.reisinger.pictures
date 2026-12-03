import {useRef, useState, type ChangeEvent} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {apiDownload} from '../../../api';
import {
    ensureSignableMonthlyDocument,
    findSignableMonthlyDocument,
    readMonthlySignatureFailure,
    type MonthlySignatureFailure,
} from '../../../logic/eaMonthlySignatureUpload';
import {documentTooLargeMessage, isAcceptedDocumentFile} from '../../../logic/useDocumentDrop';
import {
    eaDocumentDownloadUrl,
    revalidateEa,
    uploadSignedEaDocument,
    type EaDocument,
} from '../../../logic/useEa';
import {EA_DOCUMENT_MAX_BYTES} from '../../../logic/useEaDocumentIntake';
import {useFocusTrap} from '../../../logic/useFocusTrap';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    /** The year-wide, brand-scoped list already loaded by the cockpit. */
    documents: EaDocument[];
    onClose: () => void;
    /** Refreshes the cockpit after a document was created or signed. */
    onRevalidated: () => void;
}

/** Module-level: try/finally around the download belongs outside the component. */
function saveDownloadedPdf(blob: Blob, filename: string | null): void {
    const objectUrl = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename ?? t`Monatsbericht.pdf`;
        document.body.append(link);
        link.click();
        link.remove();
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

/**
 * #309: the explicit path for an externally signed monthly PDF. It sits next
 * to the side-effect-free „PDF herunterladen" button in the month overview,
 * which is visible on every tab. Both dialog actions resolve the same
 * signable document: an existing unsigned monthly correction is reused, and
 * only a missing one is created via `POST /documents/corrections`.
 */
export default function EaMonthlySignatureUploadDialog({
    year,
    month,
    documents,
    onClose,
    onRevalidated,
}: Props) {
    const [isWorking, setIsWorking] = useState(false);
    const [resolvedDocument, setResolvedDocument] = useState<EaDocument | null>(null);
    const [error, setError] = useState<MonthlySignatureFailure | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});

    const reusableDocument = findSignableMonthlyDocument(documents, year, month);

    const resolveDocument = async (): Promise<EaDocument> => {
        if (resolvedDocument !== null) return resolvedDocument;
        const wasReused = findSignableMonthlyDocument(documents, year, month) !== null;
        const document = await ensureSignableMonthlyDocument(documents, year, month);
        setResolvedDocument(document);
        // A newly created document must be in the list before the next click,
        // otherwise a close/reopen would create a second unsigned PDF.
        if (!wasReused) {
            await revalidateEa().catch(() => undefined);
            onRevalidated();
        }
        return document;
    };

    const download = async () => {
        if (isWorking) return;
        setIsWorking(true);
        setError(null);
        setMessage(null);
        try {
            const document = await resolveDocument();
            const {blob, filename} = await apiDownload(eaDocumentDownloadUrl(document.id));
            saveDownloadedPdf(blob, filename);
            setMessage(t`Die signierbare Monats-PDF wurde heruntergeladen. Bitte signieren Sie diese Datei extern.`);
        } catch (cause) {
            setError(readMonthlySignatureFailure(
                cause,
                t`Die signierbare Monats-PDF konnte nicht heruntergeladen werden.`,
            ));
        } finally {
            setIsWorking(false);
        }
    };

    const upload = async (file: File) => {
        if (isWorking) return;
        setError(null);
        setMessage(null);
        if (!isAcceptedDocumentFile(file, ['application/pdf', '.pdf'])) {
            setError({message: t`Bitte wählen Sie eine PDF-Datei aus.`, needsSignableDownload: false});
            return;
        }
        if (file.size > EA_DOCUMENT_MAX_BYTES) {
            setError({message: documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES), needsSignableDownload: false});
            return;
        }

        setIsWorking(true);
        try {
            const document = await resolveDocument();
            await uploadSignedEaDocument(document.id, file);
            await revalidateEa().catch(() => undefined);
            onRevalidated();
            setMessage(t`Die Signatur wurde hochgeladen.`);
        } catch (cause) {
            setError(readMonthlySignatureFailure(
                cause,
                t`Die Signatur konnte nicht hochgeladen werden.`,
            ));
        } finally {
            setIsWorking(false);
        }
    };

    const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        // Allow choosing the same file again after a rejected upload.
        event.target.value = '';
        if (file !== undefined) void upload(file);
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-w-2xl" role="dialog" aria-modal="true"
                 aria-label={t`Signierte Monats-PDF hochladen`} ref={dialogRef}
                 data-testid="ea-monthly-signature-dialog">
                <EaDialogHeader
                    title={<Trans>Signierte Monats-PDF hochladen</Trans>}
                    intro={<Trans>Signieren Sie die PDF aus diesem Portal extern. Der Upload prüft den unveränderten Inhalt, den Beleg-Marker und die Signatur.</Trans>}
                    onClose={onClose}
                    closeDisabled={isWorking}
                />

                <div className="mt-4 space-y-3">
                    <p className="alert alert-info text-sm" role="note"
                       data-testid="ea-monthly-signature-source-hint">
                        {reusableDocument !== null || resolvedDocument !== null
                            ? <Trans>Es wird ein vorhandenes signierbares Monats-PDF wiederverwendet. Es entsteht kein zweites Dokument.</Trans>
                            : <Trans>Es wird ein neues signierbares Monats-PDF erzeugt.</Trans>}
                    </p>

                    <ol className="list-decimal list-inside space-y-4 text-sm">
                        <li>
                            <button type="button" className="btn btn-outline btn-sm"
                                    data-testid="ea-monthly-signature-download"
                                    disabled={isWorking}
                                    onClick={() => void download()}>
                                <Trans>Signierbares Monats-PDF herunterladen</Trans>
                            </button>
                            <p className="opacity-70 mt-1">
                                <Trans>Diese Datei trägt den unsichtbaren Beleg-Marker. Signieren Sie genau diese Datei – entfernen Sie den Marker nicht.</Trans>
                            </p>
                        </li>
                        <li>
                            <button type="button" className="btn btn-primary btn-sm"
                                    data-testid="ea-monthly-signature-upload"
                                    disabled={isWorking}
                                    onClick={() => fileInputRef.current?.click()}>
                                <Trans>Signierte PDF hochladen</Trans>
                            </button>
                            <input ref={fileInputRef} type="file" accept="application/pdf,.pdf"
                                   aria-label={t`Signierte Monats-PDF auswählen`}
                                   data-testid="ea-monthly-signature-file"
                                   className="hidden" onChange={chooseFile}/>
                            <p className="opacity-70 mt-1">
                                <Trans>PDF, max. 10 MB, exakt die aus diesem Portal heruntergeladene Datei.</Trans>
                            </p>
                        </li>
                    </ol>

                    {message && (
                        <p className="alert alert-success text-sm" role="status"
                           data-testid="ea-monthly-signature-success">{message}</p>
                    )}
                    {error && (
                        <div className="alert alert-error text-sm" role="alert"
                             data-testid="ea-monthly-signature-error">
                            <span>{error.message}</span>
                            {error.needsSignableDownload && (
                                <span>
                                    <Trans>Laden Sie die signierbare Monats-PDF über „Signierbares Monats-PDF herunterladen" in diesem Dialog herunter und signieren Sie diese Datei.</Trans>
                                </span>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

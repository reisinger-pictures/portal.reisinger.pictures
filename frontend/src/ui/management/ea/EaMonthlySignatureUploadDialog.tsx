import {useRef, useState, type ChangeEvent} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {apiDownload} from '../../../api';
import {
    readMonthlySignatureFailure,
    type MonthlySignatureFailure,
} from '../../../logic/eaMonthlySignatureUpload';
import {documentTooLargeMessage, isAcceptedDocumentFile} from '../../../logic/useDocumentDrop';
import {saveDownloadedFile} from '../../../logic/saveDownloadedFile';
import {
    eaPdfMonthUrl,
    revalidateEa,
    uploadSignedMonthlyEaDocument,
} from '../../../logic/useEa';
import {EA_DOCUMENT_MAX_BYTES} from '../../../logic/useEaDocumentIntake';
import {useFocusTrap} from '../../../logic/useFocusTrap';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    onClose: () => void;
    /** Refreshes the cockpit after a signed monthly PDF was stored. */
    onRevalidated: () => void;
}

/**
 * #311: the explicit path for an externally signed monthly PDF. It sits next
 * to the side-effect-free „PDF herunterladen" button in the month overview.
 * The user signs the ordinary `GET /ea/pdf/month` download: no hidden marker,
 * no stored unsigned document. The server compares the extracted text of the
 * upload with the report computed at upload time, so a signed stale PDF is
 * rejected when bookings changed after the download.
 */
export default function EaMonthlySignatureUploadDialog({
    year,
    month,
    onClose,
    onRevalidated,
}: Props) {
    const [isWorking, setIsWorking] = useState(false);
    const [error, setError] = useState<MonthlySignatureFailure | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});

    const download = async () => {
        if (isWorking) return;
        setIsWorking(true);
        setError(null);
        setMessage(null);
        try {
            const {blob, filename} = await apiDownload(eaPdfMonthUrl(year, month));
            const fallbackFilename = `Monatsbericht-${year}-${String(month).padStart(2, '0')}.pdf`;
            saveDownloadedFile(blob, filename, fallbackFilename);
            setMessage(t`Der aktuelle Monatsbericht wurde heruntergeladen. Bitte signieren Sie diese Datei extern.`);
        } catch (cause) {
            setError(readMonthlySignatureFailure(
                cause,
                t`Der Monatsbericht konnte nicht heruntergeladen werden.`,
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
            setError({message: t`Bitte wählen Sie eine PDF-Datei aus.`, needsCurrentDownload: false});
            return;
        }
        if (file.size > EA_DOCUMENT_MAX_BYTES) {
            setError({message: documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES), needsCurrentDownload: false});
            return;
        }

        setIsWorking(true);
        try {
            await uploadSignedMonthlyEaDocument({year, month, file});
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
                    intro={<Trans>Laden Sie den aktuellen Monatsbericht aus diesem Portal herunter, signieren Sie diese Datei extern und laden Sie sie hier wieder hoch. Der Server prüft eine CMS-Signatur und vergleicht den extrahierten Text mit dem aktuellen Monatsbericht. Es wird keine qualifizierte elektronische Signatur geprüft.</Trans>}
                    onClose={onClose}
                    closeDisabled={isWorking}
                />

                <div className="mt-4 space-y-3">
                    <p className="alert alert-info text-sm" role="note"
                       data-testid="ea-monthly-signature-source-hint">
                        <Trans>Es entsteht kein Dokument, solange keine gültige signierte Monats-PDF hochgeladen wird. Ändern Sie nach dem Download Buchungen oder Belege, wird der Upload abgelehnt.</Trans>
                    </p>

                    <ol className="list-decimal list-inside space-y-4 text-sm">
                        <li>
                            <button type="button" className="btn btn-outline btn-sm"
                                    data-testid="ea-monthly-signature-download"
                                    disabled={isWorking}
                                    onClick={() => void download()}>
                                <Trans>Aktuellen Monatsbericht herunterladen</Trans>
                            </button>
                            <p className="opacity-70 mt-1">
                                <Trans>Dies ist der gewöhnliche Monatsbericht aus diesem Portal – ohne verborgenen Marker. Signieren Sie genau diese Datei.</Trans>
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
                                <Trans>PDF, max. 10 MB, aktueller Monatsbericht aus diesem Portal. Nach einer Änderung der Buchungen muss die Datei neu erzeugt und signiert werden.</Trans>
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
                            {error.needsCurrentDownload && (
                                <span>
                                    <Trans>Laden Sie den aktuellen Monatsbericht über „Aktuellen Monatsbericht herunterladen" in diesem Dialog neu herunter, signieren Sie ihn und laden Sie ihn erneut hoch.</Trans>
                                </span>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

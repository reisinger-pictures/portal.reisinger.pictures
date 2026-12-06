import {useRef, useState, type ChangeEvent, type DragEvent} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {apiDownload} from '../../../api';
import {
    monthPdfFailure,
    readMonthlySignatureFailure,
    type MonthPdfFailure,
    type MonthlySignatureFailure,
} from '../../../logic/eaMonthlySignatureUpload';
import {documentTooLargeMessage, isAcceptedDocumentFile} from '../../../logic/useDocumentDrop';
import {saveDownloadedFile} from '../../../logic/saveDownloadedFile';
import {useUI} from '../../components/UIContext';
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
 * #311/#316: the single entry point for closing a month's signature. The
 * current Monatsbericht is downloaded from the side-effect-free endpoint, the
 * user signs that exact file with an external provider and either drops it
 * anywhere on this dialog or picks it with the native input. The server
 * compares the extracted text with the report computed at upload time, so a
 * signed stale PDF is rejected when bookings changed after the download.
 *
 * The full-page drop (useEaFullPageDrop) deliberately ignores targets inside a
 * `[role="dialog"]`, so this dialog owns its drag events. A depth counter keeps
 * the hint up while the pointer moves between the dialog's children.
 */
export default function EaMonthlySignatureUploadDialog({
    year,
    month,
    onClose,
    onRevalidated,
}: Props) {
    const [activeAction, setActiveAction] = useState<'download' | 'upload' | null>(null);
    const [error, setError] = useState<MonthlySignatureFailure | null>(null);
    const [downloadFailure, setDownloadFailure] = useState<MonthPdfFailure | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const dropDepth = useRef(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const {showToast} = useUI();
    const isWorking = activeAction !== null;
    const missingReceiptsText = downloadFailure?.missingReceipts.join(', ') ?? '';
    const missingCount = downloadFailure?.missingCount ?? null;

    const download = async () => {
        if (isWorking) return;
        setActiveAction('download');
        setError(null);
        setDownloadFailure(null);
        setMessage(null);
        try {
            const {blob, filename} = await apiDownload(eaPdfMonthUrl(year, month));
            const fallbackFilename = `Monatsbericht-${year}-${String(month).padStart(2, '0')}.pdf`;
            saveDownloadedFile(blob, filename, fallbackFilename);
            setMessage(t`Der aktuelle Monatsbericht wurde heruntergeladen. Bitte signieren Sie diese Datei extern und legen Sie sie anschließend hier ab.`);
        } catch (cause) {
            setDownloadFailure(monthPdfFailure(
                cause,
                t`Der Monatsbericht konnte nicht heruntergeladen werden.`,
            ));
        } finally {
            setActiveAction(null);
        }
    };

    const upload = async (file: File) => {
        if (isWorking) return;
        setError(null);
        setDownloadFailure(null);
        setMessage(null);
        if (!isAcceptedDocumentFile(file, ['application/pdf', '.pdf'])) {
            setError({message: t`Bitte wählen Sie eine PDF-Datei aus.`, needsCurrentDownload: false});
            return;
        }
        if (file.size > EA_DOCUMENT_MAX_BYTES) {
            setError({message: documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES), needsCurrentDownload: false});
            return;
        }

        setActiveAction('upload');
        try {
            await uploadSignedMonthlyEaDocument({year, month, file});
            await revalidateEa().catch(() => undefined);
            onRevalidated();
            showToast('success', t`Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.`);
            onClose();
        } catch (cause) {
            setError(readMonthlySignatureFailure(
                cause,
                t`Die Signatur konnte nicht hochgeladen werden.`,
            ));
        } finally {
            setActiveAction(null);
        }
    };

    const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        // Allow choosing the same file again after a rejected upload.
        event.target.value = '';
        if (file !== undefined) void upload(file);
    };

    const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dropDepth.current += 1;
        setIsDragging(true);
    };

    const onDragOver = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        if (dropDepth.current === 0) {
            dropDepth.current = 1;
            setIsDragging(true);
        }
    };

    const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dropDepth.current = Math.max(0, dropDepth.current - 1);
        if (dropDepth.current === 0) setIsDragging(false);
    };

    const onDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dropDepth.current = 0;
        setIsDragging(false);
        if (isWorking) return;
        const file = event.dataTransfer.files?.[0];
        if (file !== undefined) void upload(file);
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-w-2xl relative" role="dialog" aria-modal="true"
                 aria-label={t`Monat signieren`} ref={dialogRef}
                 data-testid="ea-monthly-signature-dialog"
                 onDragEnter={onDragEnter} onDragOver={onDragOver}
                 onDragLeave={onDragLeave} onDrop={onDrop}>
                {isDragging && (
                    <div data-testid="ea-monthly-signature-drop-overlay"
                         className="absolute inset-0 z-10 flex items-center justify-center rounded-box border-4 border-dashed border-primary bg-base-100/90 pointer-events-none">
                        <div className="text-center text-primary">
                            <span className="iconify mdi--upload text-6xl mb-2" aria-hidden="true"/>
                            <p className="text-2xl font-bold"><Trans>Datei hier ablegen</Trans></p>
                            <p><Trans>Die signierte Monats-PDF wird hochgeladen.</Trans></p>
                        </div>
                    </div>
                )}
                <EaDialogHeader
                    title={<Trans>Monat signieren</Trans>}
                    intro={<Trans>Laden Sie zuerst den aktuellen Monatsbericht herunter, signieren Sie genau diese Datei mit Ihrem externen Signaturdienst und legen Sie die signierte PDF hier ab. Der Server prüft eine CMS-Signatur und vergleicht den Text mit dem aktuellen Monatsbericht. Es wird keine qualifizierte elektronische Signatur geprüft.</Trans>}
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
                            <label className={`mt-2 block rounded-box border border-dashed p-3 cursor-pointer ${isDragging ? 'border-primary bg-base-200' : 'border-base-300'}`}
                                   data-testid="ea-monthly-signature-drop">
                                <span className="font-medium block"><Trans>Datei hierher ziehen</Trans></span>
                                <span className="opacity-70 block"><Trans>Oder klicken, um die signierte PDF auszuwählen.</Trans></span>
                                <input ref={fileInputRef} type="file" accept="application/pdf,.pdf"
                                       aria-label={t`Signierte Monats-PDF auswählen`}
                                       data-testid="ea-monthly-signature-file"
                                       className="hidden" onChange={chooseFile}/>
                            </label>
                            <p className="opacity-70 mt-1">
                                <Trans>PDF, max. 10 MB, aktueller Monatsbericht aus diesem Portal. Nach einer Änderung der Buchungen muss die Datei neu erzeugt und signiert werden.</Trans>
                            </p>
                        </li>
                    </ol>

                    {activeAction !== null && (
                        <p className="alert alert-info text-sm" role="status"
                           data-testid="ea-monthly-signature-working">
                            <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                            <span>{activeAction === 'download'
                                ? t`Der Monatsbericht wird heruntergeladen …`
                                : t`Die signierte PDF wird hochgeladen …`}</span>
                        </p>
                    )}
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
                    {downloadFailure && (
                        <div className="alert alert-warning text-sm" role="alert"
                             data-testid="ea-monthly-signature-download-error">
                            <span>{downloadFailure.message}</span>
                            {missingReceiptsText !== '' ? (
                                <span className="break-words">
                                    <Trans>Fehlende Belege: {missingReceiptsText}</Trans>
                                </span>
                            ) : missingCount !== null && missingCount > 0 ? (
                                <span><Trans>Fehlende Belege: {missingCount}</Trans></span>
                            ) : null}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

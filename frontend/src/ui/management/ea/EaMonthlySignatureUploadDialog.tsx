import {useId, useRef, useState, type ChangeEvent, type DragEvent} from 'react';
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
    eaDocumentDownloadUrl,
    eaPdfMonthUrl,
    prepareEaClosing,
    revalidateEa,
    uploadSignedEaDocument,
    uploadSignedMonthlyEaDocument,
} from '../../../logic/useEa';
import {EA_DOCUMENT_MAX_BYTES} from '../../../logic/eaUpload';
import {useFocusTrap} from '../../../logic/useFocusTrap';
import {useGuardedClose} from '../../components/ModalConfirmContext';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    /**
     * D-136: `initial` signs the ordinary Monatsbericht; `correction` signs the
     * audit Berichtigung, whose upload closes the month again. Defaults to
     * `initial` so the original entry point keeps its behaviour.
     */
    mode?: 'initial' | 'correction';
    /** Unsigned Berichtigung created by the caller when the dialog was opened. */
    documentId?: number | null;
    /** German 422 of the Berichtigung creation, shown in the download slot. */
    preparationError?: MonthPdfFailure | null;
    onClose: () => void;
    /** Refreshes the cockpit after a signed PDF was stored. */
    onRevalidated: () => void;
}

/**
 * #311/#316/D-136: the single entry point for closing a month's signature.
 * In `initial` mode the current Monatsbericht comes from the side-effect-free
 * endpoint; in `correction` mode the unsigned audit Berichtigung created when
 * the dialog was opened comes from its document download endpoint. The user
 * signs that exact file externally and either drops it anywhere on this dialog
 * or picks it with the native input. The server compares the extracted text
 * with the file computed at upload time, so a stale signed PDF is rejected.
 * Uploading the signed Berichtigung closes the month again.
 *
 * The full-page drop (useEaFullPageDrop) deliberately ignores targets inside a
 * `[role="dialog"]`, so this dialog owns its drag events. A depth counter keeps
 * the hint up while the pointer moves between the dialog's children.
 */
export default function EaMonthlySignatureUploadDialog({
    year,
    month,
    mode = 'initial',
    documentId = null,
    preparationError = null,
    onClose,
    onRevalidated,
}: Props) {
    const isCorrection = mode === 'correction';
    const [activeAction, setActiveAction] = useState<'download' | 'upload' | null>(null);
    const [error, setError] = useState<MonthlySignatureFailure | null>(null);
    const [downloadFailure, setDownloadFailure] = useState<MonthPdfFailure | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const dropDepth = useRef(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const titleId = useId();
    const {showToast} = useUI();
    const isWorking = activeAction !== null;
    // MS-05: ohne Berichtigung (Erzeugung beim Öffnen fehlgeschlagen) ist der
    // Upload sinnlos — Knopf und Dropzone bleiben dann nicht still aktiv.
    const correctionBlocked = isCorrection && documentId === null;
    // MS-04: Escape/✕ schließen während Download/Upload nicht (der Request
    // liefe sonst unsichtbar weiter); nach Erfolg schließt `upload` direkt.
    const requestClose = useGuardedClose(onClose, false);
    const guardedClose = () => {
        if (isWorking) return;
        requestClose();
    };
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: guardedClose});
    const shownDownloadFailure = downloadFailure ?? preparationError;
    const missingReceiptsText = shownDownloadFailure?.missingReceipts.join(', ') ?? '';
    const missingCount = shownDownloadFailure?.missingCount ?? null;

    const download = async () => {
        if (isWorking) return;
        let url: string;
        let fallbackFilename: string;
        if (isCorrection) {
            // The caller created the unsigned Berichtigung when opening.
            if (documentId === null) return;
            url = eaDocumentDownloadUrl(documentId);
            fallbackFilename = `Berichtigung-${year}-${String(month).padStart(2, '0')}.pdf`;
        } else {
            url = eaPdfMonthUrl(year, month);
            fallbackFilename = `Monatsbericht-${year}-${String(month).padStart(2, '0')}.pdf`;
        }

        setActiveAction('download');
        setError(null);
        setDownloadFailure(null);
        setMessage(null);
        try {
            // #384: die Nummern des Monats stehen vor dem Download in der PDF.
            // Bei der Berichtigung hat der Auftakt die Vorbereitung schon
            // serverseitig erledigt; hier darf nichts nachträglich vergeben werden.
            if (!isCorrection) await prepareEaClosing(year, month);
            const {blob, filename} = await apiDownload(url);
            saveDownloadedFile(blob, filename, fallbackFilename);
            setMessage(isCorrection
                ? t`Die Berichtigung wurde heruntergeladen. Bitte signieren Sie diese Datei extern und legen Sie sie anschließend hier ab.`
                : t`Der aktuelle Monatsbericht wurde heruntergeladen. Bitte signieren Sie diese Datei extern und legen Sie sie anschließend hier ab.`);
        } catch (cause) {
            setDownloadFailure(monthPdfFailure(
                cause,
                isCorrection
                    ? t`Die Berichtigung konnte nicht heruntergeladen werden.`
                    : t`Der Monatsbericht konnte nicht heruntergeladen werden.`,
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

        if (correctionBlocked) {
            setError({message: t`Keine Berichtigung vorhanden. Bitte schließen Sie den Dialog und erzeugen Sie die Berichtigung erneut.`, needsCurrentDownload: false});
            return;
        }
        setActiveAction('upload');
        try {
            if (isCorrection && documentId !== null) {
                // D-136: der Upload der signierten Berichtigung schließt den
                // Monat atomar und setzt eine neue Nachweisgrenze.
                await uploadSignedEaDocument(documentId, file);
            } else {
                await uploadSignedMonthlyEaDocument({year, month, file});
            }
            await revalidateEa().catch(() => undefined);
            onRevalidated();
            showToast('success', isCorrection
                ? t`Die signierte Berichtigung wurde hochgeladen. Der Monat ist wieder abgeschlossen.`
                : t`Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.`);
            onClose();
        } catch (cause) {
            setError(readMonthlySignatureFailure(
                cause,
                isCorrection
                    ? t`Die signierte Berichtigung konnte nicht hochgeladen werden.`
                    : t`Die Signatur konnte nicht hochgeladen werden.`,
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
        if (correctionBlocked) return;
        dropDepth.current += 1;
        setIsDragging(true);
    };

    const onDragOver = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        if (correctionBlocked) return;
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
        // BV-01: mehrere Dateien nie still auf die erste reduzieren — der
        // Dialog nimmt genau eine signierte Datei; bei Mehrfach-Ablage wird
        // nichts hochgeladen und jede Datei namentlich genannt.
        const files = Array.from(event.dataTransfer.files ?? []);
        if (files.length > 1) {
            const droppedNames = files.map((file) => file.name).join(', ');
            setError({
                message: t`Es wurden mehrere Dateien abgelegt: ${droppedNames}. Es wurde keine Datei hochgeladen — bitte legen Sie die signierte Datei einzeln ab.`,
                needsCurrentDownload: false,
            });
            setMessage(null);
            return;
        }
        const file = files[0];
        if (file !== undefined) void upload(file);
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-h-90dvh max-w-2xl overflow-y-auto relative" role="dialog" aria-modal="true"
                 aria-labelledby={titleId} ref={dialogRef}
                 data-testid="ea-monthly-signature-dialog"
                 onDragEnter={onDragEnter} onDragOver={onDragOver}
                 onDragLeave={onDragLeave} onDrop={onDrop}>
                {isDragging && (
                    <div data-testid="ea-monthly-signature-drop-overlay"
                         className="absolute inset-0 z-10 flex items-center justify-center rounded-box border-4 border-dashed border-primary bg-base-100/90 pointer-events-none">
                        <div className="text-center text-primary">
                            <span className="iconify mdi--upload text-6xl mb-2" aria-hidden="true"/>
                            <p className="text-2xl font-bold"><Trans>Datei hier ablegen</Trans></p>
                            <p>{isCorrection
                                ? <Trans>Die signierte Berichtigung wird hochgeladen.</Trans>
                                : <Trans>Die signierte Monats-PDF wird hochgeladen.</Trans>}</p>
                        </div>
                    </div>
                )}
                <EaDialogHeader
                    title={isCorrection
                        ? <Trans>Berichtigung signieren</Trans>
                        : <Trans>Monat signieren</Trans>}
                    titleId={titleId}
                    intro={isCorrection
                        ? <Trans>Laden Sie zuerst die Berichtigung mit allen Änderungen seit der Signatur herunter, signieren Sie genau diese Datei mit Ihrem externen Signaturdienst und legen Sie die signierte PDF hier ab. Der Server prüft eine CMS-Signatur und vergleicht den Text mit der Berichtigung. Es wird keine qualifizierte elektronische Signatur geprüft.</Trans>
                        : <Trans>Laden Sie zuerst den aktuellen Monatsbericht herunter, signieren Sie genau diese Datei mit Ihrem externen Signaturdienst und legen Sie die signierte PDF hier ab. Der Server prüft eine CMS-Signatur und vergleicht den Text mit dem aktuellen Monatsbericht. Es wird keine qualifizierte elektronische Signatur geprüft.</Trans>}
                    onClose={guardedClose}
                    closeDisabled={isWorking}
                />

                <div className="mt-4 space-y-3">
                    <p className="alert alert-info text-sm" role="note"
                       data-testid="ea-monthly-signature-source-hint">
                        {isCorrection
                            ? <Trans>Die Berichtigung listet alle steuerlich relevanten Änderungen seit dem letzten Nachweis. Der Monat wird erst mit dem Upload der signierten Berichtigung wieder abgeschlossen.</Trans>
                            : <Trans>Es entsteht kein Dokument, solange keine gültige signierte Monats-PDF hochgeladen wird. Ändern Sie nach dem Download Buchungen oder Belege, wird der Upload abgelehnt.</Trans>}
                    </p>

                    <ol className="list-decimal list-inside space-y-4 text-sm">
                        <li>
                            <button type="button" className="btn btn-outline btn-sm min-h-11 md:min-h-0"
                                    data-testid="ea-monthly-signature-download"
                                    disabled={isWorking || (isCorrection && documentId === null)}
                                    onClick={() => void download()}>
                                {isCorrection
                                    ? <Trans>Berichtigung herunterladen</Trans>
                                    : <Trans>Aktuellen Monatsbericht herunterladen</Trans>}
                            </button>
                            <p className="opacity-70 mt-1">
                                {isCorrection
                                    ? <Trans>Die Berichtigung enthält alle Audit-Änderungen seit dem letzten wirksamen Nachweis. Signieren Sie genau diese Datei.</Trans>
                                    : <Trans>Dies ist der gewöhnliche Monatsbericht aus diesem Portal – ohne verborgenen Marker. Signieren Sie genau diese Datei.</Trans>}
                            </p>
                        </li>
                        <li>
                            <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                                    data-testid="ea-monthly-signature-upload"
                                    disabled={isWorking || correctionBlocked}
                                    aria-describedby={correctionBlocked ? `${titleId}-correction-missing` : undefined}
                                    onClick={() => fileInputRef.current?.click()}>
                                <Trans>Signierte PDF hochladen</Trans>
                            </button>
                            <label className={`mt-2 block rounded-box border border-dashed p-3 focus-within:ring-2 focus-within:ring-primary ${correctionBlocked ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} ${isDragging ? 'border-primary bg-base-200' : 'border-base-300'}`}
                                   data-testid="ea-monthly-signature-drop">
                                <span className="font-medium block"><Trans>Datei hierher ziehen</Trans></span>
                                <span className="opacity-70 block"><Trans>Oder klicken, um die signierte PDF auszuwählen.</Trans></span>
                                <input ref={fileInputRef} type="file" accept="application/pdf,.pdf"
                                       disabled={isWorking || correctionBlocked}
                                       aria-label={isCorrection
                                           ? t`Signierte Berichtigung auswählen`
                                           : t`Signierte Monats-PDF auswählen`}
                                       data-testid="ea-monthly-signature-file"
                                       className="sr-only" onChange={chooseFile}/>
                            </label>
                            {correctionBlocked && (
                                <p className="text-sm text-error-strong mt-1" role="alert"
                                   id={`${titleId}-correction-missing`}
                                   data-testid="ea-monthly-signature-correction-missing">
                                    <Trans>Keine Berichtigung vorhanden. Bitte schließen Sie den Dialog und erzeugen Sie die Berichtigung erneut.</Trans>
                                </p>
                            )}
                            <p className="opacity-70 mt-1">
                                {isCorrection
                                    ? <Trans>PDF, max. 10 MB, aktuelles Berichtigungs-PDF aus diesem Portal. Nach weiteren Änderungen muss eine neue Berichtigung erzeugt und signiert werden.</Trans>
                                    : <Trans>PDF, max. 10 MB, aktueller Monatsbericht aus diesem Portal. Nach einer Änderung der Buchungen muss die Datei neu erzeugt und signiert werden.</Trans>}
                            </p>
                        </li>
                    </ol>

                    {activeAction !== null && (
                        <p className="alert alert-info text-sm" role="status"
                           data-testid="ea-monthly-signature-working">
                            <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                            <span>{activeAction === 'download'
                                ? (isCorrection ? t`Die Berichtigung wird heruntergeladen …` : t`Der Monatsbericht wird heruntergeladen …`)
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
                            {error.needsCurrentDownload && (isCorrection
                                ? <span>
                                    <Trans>Laden Sie die Berichtigung über „Berichtigung herunterladen" in diesem Dialog neu herunter, signieren Sie sie und laden Sie sie erneut hoch.</Trans>
                                </span>
                                : <span>
                                    <Trans>Laden Sie den aktuellen Monatsbericht über „Aktuellen Monatsbericht herunterladen" in diesem Dialog neu herunter, signieren Sie ihn und laden Sie ihn erneut hoch.</Trans>
                                </span>)}
                        </div>
                    )}
                    {shownDownloadFailure && (
                        <div className="alert alert-warning text-sm" role="alert"
                             data-testid="ea-monthly-signature-download-error">
                            <span>{shownDownloadFailure.message}</span>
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

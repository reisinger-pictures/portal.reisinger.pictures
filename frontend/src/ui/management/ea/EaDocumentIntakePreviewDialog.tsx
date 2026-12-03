import {useId} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {formatEuro} from '../../../logic/formatCurrency';
import {isCalendarIsoDate} from '../../../logic/eaInputGuards';
import {
    revokePreviewUrl,
    type EaIntakePreviewPayload,
} from '../../../logic/useEaDocumentIntake';
import {useFocusTrap} from '../../../logic/useFocusTrap';
import type {EaEntryDraft} from './EaEntryDialog';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    payload: EaIntakePreviewPayload;
    onClose: () => void;
    /** Opens the existing booking dialog with a prefilled draft; nothing is booked here. */
    onTarget: (direction: 'expense' | 'income', draft: EaEntryDraft) => void;
    /** Uploads the signed PDF to the matching existing document. */
    onSignature: (documentId: number, file: File) => void;
    /** Hands the file to the travel panel; only that panel can save a trip. */
    onTravel: (payload: EaIntakePreviewPayload) => void;
    /** Opens the asset dialog with an editable prefill; the file is attached only after its save. */
    onAsset: (payload: EaIntakePreviewPayload) => void;
    /** Name of the unsigned document the signature would be uploaded to. */
    signedDocumentName?: string | null;
}

const formatSize = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const unit = bytes < 1024 * 1024 ? 'KB' : 'MB';
    const value = bytes / (unit === 'KB' ? 1024 : 1024 * 1024);
    return `${new Intl.NumberFormat('de-DE', {maximumFractionDigits: 1}).format(value)} ${unit}`;
};

/** The filename is a description proposal, never a booking value. Every field stays editable. */
function draftFromIntakePreview(payload: EaIntakePreviewPayload): EaEntryDraft {
    const suggestions = payload.suggestions;
    const date = suggestions?.date !== null && suggestions?.date !== undefined
        && isCalendarIsoDate(suggestions.date) ? suggestions.date : undefined;
    const receiptNo = suggestions?.external_receipt_no?.trim() ?? '';
    return {
        kindType: '',
        amountCents: suggestions?.amount_cents ?? 0,
        businessShare: 100,
        description: payload.file.name.replace(/\.[^.]+$/, ''),
        receiptNo,
        sourceFileName: payload.file.name,
        file: payload.file,
        date,
        kind: 'intake',
        ...(date === undefined ? {} : {month: Number(date.slice(5, 7))}),
    };
}

/**
 * #296/#304: preview and target choice only. Choosing a target closes this
 * dialog and hands a draft to an existing dialog — the booking still needs its
 * confirm. A signed portal document has no target choice at all: its one
 * explicit action is the signature upload to a matching unsigned document.
 */
export default function EaDocumentIntakePreviewDialog({
    payload, onClose, onTarget, onSignature, onTravel, onAsset, signedDocumentName,
}: Props) {
    const titleId = useId();
    const {file, previewUrl, suggestions, reason, fingerprint, signedDocumentId, decision} = payload;
    const isSigned = decision.kind === 'signed_document';
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const canUploadSignature = isSigned && fingerprint !== null && signedDocumentId !== null;
    const signatureTarget = signedDocumentName ?? t`dem passenden Beleg`;

    // #296: Escape is a close path like X and Abbrechen, so it must revoke the
    // object URL as well. `useFocusTrap` calls `onEscape` verbatim; wiring the
    // raw `onClose` here leaked the blob URL on every keyboard dismissal.
    const close = () => {
        revokePreviewUrl(previewUrl);
        onClose();
    };

    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: close});

    const chooseTarget = (direction: 'expense' | 'income') => {
        revokePreviewUrl(previewUrl);
        onTarget(direction, draftFromIntakePreview(payload));
    };

    const chooseTravel = () => {
        revokePreviewUrl(previewUrl);
        onTravel(payload);
    };

    const chooseAsset = () => {
        revokePreviewUrl(previewUrl);
        onAsset(payload);
    };

    const chooseSignature = () => {
        if (!canUploadSignature || signedDocumentId === null) return;
        revokePreviewUrl(previewUrl);
        onSignature(signedDocumentId, file);
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-intake-preview-dialog"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-4 shadow-xl md:p-6">
                <EaDialogHeader
                    titleId={titleId}
                    title={<Trans>Datei prüfen</Trans>}
                    intro={<Trans>Die Datei wird nur angesehen. Erst der Ziel-Dialog bucht oder speichert etwas.</Trans>}
                    onClose={close}
                />

                <div className="mt-3 flex justify-center">
                    <div data-testid="ea-intake-preview-a4"
                         className="a4-portrait-preview overflow-hidden rounded-box border border-base-300 bg-base-200">
                        {isPdf ? (
                            <iframe data-testid="ea-intake-preview-frame" title={t`Dateivorschau`}
                                    src={previewUrl} className="h-full w-full"/>
                        ) : (
                            <img data-testid="ea-intake-preview-image" src={previewUrl} alt={t`Dateivorschau`}
                                 className="h-full w-full object-contain"/>
                        )}
                    </div>
                </div>

                {/* #304: sticky directly under the preview, so every action stays
                    reachable on a phone without scrolling past metadata and hints. */}
                <div data-testid="ea-intake-actions"
                     className={isSigned
                         ? 'form-actions sticky top-0 z-10 mt-2 border-b border-base-300 bg-base-100 py-2'
                         : 'form-actions-5 sticky top-0 z-10 mt-2 border-b border-base-300 bg-base-100 py-2'}>
                    {canUploadSignature && (
                        <p className="col-span-full text-xs opacity-70" data-testid="ea-intake-signature-confirm">
                            <Trans>Die Signatur wird mit dem Beleg {signatureTarget} verknüpft. „Signatur hochladen“ bestätigt den Upload.</Trans>
                        </p>
                    )}
                    <button type="button"
                            className={isSigned ? 'btn btn-ghost btn-sm' : 'btn btn-ghost btn-sm col-span-2 sm:col-span-1'}
                            onClick={close}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    {canUploadSignature && (
                        <button type="button" className="btn btn-secondary btn-sm" data-testid="ea-intake-action-signature"
                                onClick={chooseSignature}>
                            <Trans>Signatur hochladen</Trans>
                        </button>
                    )}
                    {!isSigned && (
                        <>
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-travel"
                                    onClick={chooseTravel}>
                                <Trans>Reisekosten erfassen</Trans>
                            </button>
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-asset"
                                    onClick={chooseAsset}>
                                <Trans>Anlagegut anlegen</Trans>
                            </button>
                            <button type="button" className="btn btn-success btn-sm" data-testid="ea-intake-action-income"
                                    onClick={() => chooseTarget('income')}>
                                <Trans>Einnahme erfassen</Trans>
                            </button>
                            <button type="button" className="btn btn-error btn-sm" data-testid="ea-intake-action-expense"
                                    onClick={() => chooseTarget('expense')}>
                                <Trans>Ausgabe erfassen</Trans>
                            </button>
                        </>
                    )}
                </div>

                <dl data-testid="ea-intake-preview-meta"
                    className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-box bg-base-200 px-2 py-1 text-xs">
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                        <dt className="shrink-0 opacity-70"><Trans>Dateiname</Trans>:</dt>
                        <dd data-testid="ea-intake-preview-filename" title={file.name}
                            className="min-w-0 truncate font-semibold">{file.name}</dd>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        <dt className="opacity-70"><Trans>Größe</Trans>:</dt>
                        <dd className="font-semibold">{formatSize(file.size)}</dd>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        <dt className="opacity-70"><Trans>Dateityp</Trans>:</dt>
                        <dd className="font-semibold">{file.type || '—'}</dd>
                    </div>
                </dl>

                {reason && (
                    <p className="alert alert-warning mt-3" role="status" data-testid="ea-intake-preview-reason">{reason}</p>
                )}

                <div className="rounded-box border border-base-300 p-3 mt-4 text-sm" data-testid="ea-intake-suggestions">
                    {isSigned ? (
                        <p className="opacity-70" data-testid="ea-intake-suggestions-signed">
                            <Trans>Dies ist ein signiertes Portal-Dokument. Dafür werden keine Buchungsvorschläge gelesen. Bitte prüfen Sie die Signatur und laden Sie die Datei über den passenden Beleg hoch.</Trans>
                        </p>
                    ) : (
                        <>
                            <p className="font-semibold"><Trans>Vorschlag — keine Buchungsquelle</Trans></p>
                            {suggestions === null || suggestions.status === 'unavailable' ? (
                                <p className="opacity-70 mt-1" data-testid="ea-intake-suggestions-empty">
                                    <Trans>Aus dieser Datei konnten keine Vorschläge gelesen werden. Sie können alle Felder selbst ausfüllen.</Trans>
                                </p>
                            ) : (
                                <dl className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-3">
                                    <div>
                                        <dt className="opacity-70"><Trans>Betrag</Trans></dt>
                                        <dd className="font-semibold" data-testid="ea-intake-suggestion-amount">
                                            {suggestions.amount_cents === null ? '—' : formatEuro(suggestions.amount_cents / 100)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="opacity-70"><Trans>Datum</Trans></dt>
                                        <dd className="font-semibold" data-testid="ea-intake-suggestion-date">
                                            {suggestions.date ?? '—'}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="opacity-70"><Trans>Belegnummer</Trans></dt>
                                        <dd className="font-semibold" data-testid="ea-intake-suggestion-receipt">
                                            {suggestions.external_receipt_no ?? '—'}
                                        </dd>
                                    </div>
                                </dl>
                            )}
                            {suggestions?.status !== undefined && suggestions.status !== 'unavailable' && suggestions.reason && (
                                <p className="opacity-70 mt-2" data-testid="ea-intake-suggestion-reason">{suggestions.reason}</p>
                            )}
                        </>
                    )}
                </div>

                {fingerprint !== null && !canUploadSignature && (
                    <p className="alert alert-info mt-3" role="status" data-testid="ea-intake-signature-hint">
                        <Trans>Für diese signierte Datei wurde kein passender, noch nicht signierter Beleg gefunden. Sie bleibt eine Vorschau; laden Sie sie über den passenden Beleg im Tab „Belege" hoch.</Trans>
                    </p>
                )}
            </div>
        </div>
    );
}

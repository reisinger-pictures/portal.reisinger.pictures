import {useId, useState, type ReactNode} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {formatEuro} from '../../../logic/formatCurrency';
import {isCalendarIsoDate} from '../../../logic/eaInputGuards';
import type {EaSimilarDocument} from '../../../logic/useEa';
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
    /**
     * #391: opens the asset/Nutzungseinlage create dialog in the chosen
     * directory with an editable prefill; the file is attached only after
     * the user confirms the creation there.
     */
    onAsset: (payload: EaIntakePreviewPayload, scope: 'business' | 'nutzungseinlage') => void;
    /** Name of the unsigned document the signature would be uploaded to. */
    signedDocumentName?: string | null;
    /** #403: the user explicitly chose to reuse an existing similar document. */
    onUseExisting?: (similar: EaSimilarDocument) => void;
    /** #403: the user explicitly confirmed keeping the new file (the default). */
    onKeepNew?: () => void;
    /** Uploads the new signed monthly file despite the similar hits (#403). */
    onUploadSignedMonthly?: () => void;
}

/** Linkage to an existing document is by receipt number — a numberless document cannot be selected. */
const hasReceiptNo = (similar: EaSimilarDocument): boolean => (similar.receipt_no?.trim() ?? '') !== '';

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
    payload, onClose, onTarget, onSignature, onTravel, onAsset, signedDocumentName, onUseExisting, onKeepNew, onUploadSignedMonthly,
}: Props) {
    const titleId = useId();
    const {file, previewUrl, suggestions, reason, fingerprint, signedDocumentId, decision} = payload;
    // #403: ähnliche vorhandene Belege (brand-scoped classify-Antwort). Standard
    // bleibt „neue Datei behalten" — die Auswahl des vorhandenen Belegs ist
    // eine ausdrückliche, sichtbare Entscheidung, nie ein stilles Zusammenführen.
    const similarDocuments = payload.similarDocuments
        ?? (decision.kind === 'preview'
            ? (decision.similar_documents ?? [])
            : decision.kind === 'signed_monthly'
                ? decision.similar_documents
                : []);
    const hasChoice = similarDocuments.some((similar) => similar.requires_choice);
    const hasUsableExisting = similarDocuments.some(
        (similar) => similar.requires_choice && hasReceiptNo(similar),
    );
    const [selectedExistingId, setSelectedExistingId] = useState<number | null>(null);
    const selectedExisting = similarDocuments.find((similar) => similar.id === selectedExistingId) ?? null;
    const isSigned = decision.kind === 'signed_document';
    // signed_monthly: read-only comparison only — upload the new file anyway, or cancel.
    // #391/#398: a signed monthly report PDF (duplicate interposition or a
    // rejected auto-upload fallback) is a month document — it must never
    // become an asset, a booking or a trip, so it gets no target actions.
    const isSignedMonthly = decision.kind === 'signed_monthly';
    const hasTargetActions = !isSigned && !isSignedMonthly;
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

    const chooseExisting = (similar: EaSimilarDocument) => {
        if (!hasReceiptNo(similar)) return;
        setSelectedExistingId(similar.id);
        onUseExisting?.(similar);
    };

    const keepNew = () => {
        setSelectedExistingId(null);
        onKeepNew?.();
    };

    const chooseTarget = (direction: 'expense' | 'income') => {
        revokePreviewUrl(previewUrl);
        const draft = draftFromIntakePreview(payload);
        const existingReceiptNo = selectedExisting?.receipt_no?.trim() ?? '';
        if (selectedExisting === null || existingReceiptNo === '') {
            onTarget(direction, draft);
            return;
        }
        // #403: mit dem vorhandenen Beleg buchen — keine Datei im Entwurf, also
        // lädt der Ziel-Dialog beim Speichern nichts hoch; die Buchung verknüpft
        // über die Belegnummer des vorhandenen Belegs. Ohne Belegnummer ist
        // diese Verknüpfung nicht möglich — dann bleibt die neue Datei der Weg
        // (kein Fallback auf die Entwurfs-/OCR-Nummer).
        onTarget(direction, {...draft, file: undefined, existingDocumentId: selectedExisting.id, receiptNo: existingReceiptNo});
    };

    const chooseTravel = () => {
        revokePreviewUrl(previewUrl);
        // #403: Reise/Anlagegut laden die Datei selbst hoch — dafür gilt die
        // neue Datei; eine vorhandene Auswahl wird ausdrücklich zurückgesetzt.
        if (selectedExistingId !== null) keepNew();
        onTravel(payload);
    };

    const chooseAsset = (scope: 'business' | 'nutzungseinlage') => {
        revokePreviewUrl(previewUrl);
        if (selectedExistingId !== null) keepNew();
        onAsset(payload, scope);
    };

    const chooseSignature = () => {
        if (!canUploadSignature || signedDocumentId === null) return;
        revokePreviewUrl(previewUrl);
        onSignature(signedDocumentId, file);
    };

    const uploadMonthlyAnyway = () => {
        if (!isSignedMonthly || onUploadSignedMonthly === undefined) return;
        revokePreviewUrl(previewUrl);
        onUploadSignedMonthly();
    };

    // #403: jeder Treffer nennt sein Signal — keine Blackbox-Ähnlichkeit.
    const reasonLabel = (code: string, similar: EaSimilarDocument): ReactNode => {
        switch (code) {
            case 'sha256':
                return <Trans>Dieselbe Datei (identischer Inhalt)</Trans>;
            case 'receipt_amount_date':
                return <Trans>Gleiche Belegnummer, gleicher Betrag und Datum innerhalb von 3 Tagen</Trans>;
            case 'text_similarity': {
                const pct = similar.text_score === null ? null : Math.round(similar.text_score * 100);
                return pct === null
                    ? <Trans>Ähnlicher Inhalt</Trans>
                    : <Trans>Ähnlicher Inhalt (Textübereinstimmung {pct} %)</Trans>;
            }
            case 'filename_size':
                return <Trans>Gleicher Dateiname und gleiche Größe</Trans>;
            case 'amount_adjacent_month':
                return <Trans>Gleicher Betrag in einem benachbarten Monat</Trans>;
            default:
                return code;
        }
    };

    const monthLabel = (year: number, month: number | null): string =>
        month === null ? String(year) : `${String(month).padStart(2, '0')}/${year}`;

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

                {/* BV-12: die Klassifikation steht oben — der Servergrund darf
                    nicht erst unter den Aktionen auftauchen. */}
                <p className="mt-3 text-sm" data-testid="ea-intake-classification">
                    <span className="badge badge-outline">
                        {isSigned
                            ? <Trans>Signiertes Portal-Dokument</Trans>
                            : isSignedMonthly
                                ? <Trans>Signierte Monats-PDF</Trans>
                                : reason !== null
                                    ? <Trans>Datei mit Hinweis</Trans>
                                    : <Trans>Unbekannte Datei — Vorschau</Trans>}
                    </span>
                    {reason !== null && (
                        <span className="block mt-1" data-testid="ea-intake-preview-reason">{reason}</span>
                    )}
                </p>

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
                     className={hasTargetActions
                         ? 'form-actions-6 sticky top-0 z-10 mt-2 border-b border-base-300 bg-base-100 py-2'
                         : 'form-actions sticky top-0 z-10 mt-2 border-b border-base-300 bg-base-100 py-2'}>
                    {canUploadSignature && (
                        <p className="col-span-full text-xs opacity-70" data-testid="ea-intake-signature-confirm">
                            <Trans>Die Signatur wird mit dem Beleg {signatureTarget} verknüpft. „Signatur hochladen“ bestätigt den Upload.</Trans>
                        </p>
                    )}
                    <button type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={close}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    {isSignedMonthly && onUploadSignedMonthly !== undefined && (
                        <button type="button" className="btn btn-primary btn-sm" data-testid="ea-intake-action-upload-monthly"
                                onClick={uploadMonthlyAnyway}>
                            <Trans>Neue Datei trotzdem hochladen</Trans>
                        </button>
                    )}
                    {canUploadSignature && (
                        <button type="button" className="btn btn-secondary btn-sm" data-testid="ea-intake-action-signature"
                                onClick={chooseSignature}>
                            <Trans>Signatur hochladen</Trans>
                        </button>
                    )}
                    {hasTargetActions && (
                        <>
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-travel"
                                    onClick={chooseTravel}>
                                <Trans>Reisekosten erfassen</Trans>
                            </button>
                            {/* #391 (Owner Q2): die Verzeichniswahl ist eine Aktion
                                im Upload-Bereich — kein Automatismus aus dem Anteil. */}
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-asset"
                                    onClick={() => chooseAsset('business')}>
                                <Trans>Anlagegut anlegen</Trans>
                            </button>
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-asset-ne"
                                    onClick={() => chooseAsset('nutzungseinlage')}>
                                <Trans>Nutzungseinlage anlegen</Trans>
                            </button>
                            {/* BV-13: beide Richtungen sind Buchungen, keine
                                Erfolgs-/Fehlerfarben — destruktiv bleibt nur Abbrechen. */}
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-income"
                                    onClick={() => chooseTarget('income')}>
                                <Trans>Einnahme erfassen</Trans>
                            </button>
                            <button type="button" className="btn btn-outline btn-sm" data-testid="ea-intake-action-expense"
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

                {!isSigned && similarDocuments.length > 0 && (
                    <section className="mt-3 rounded-box border border-warning bg-warning/10 p-3 text-sm"
                             data-testid="ea-intake-similar" aria-label={t`Ähnliche Datei bereits vorhanden`}>
                        <p className="font-semibold">
                            {hasChoice
                                ? <Trans>Ähnliche Datei bereits vorhanden</Trans>
                                : <Trans>Hinweis: ähnlicher Betrag in einem Nachbarmonat</Trans>}
                        </p>
                        {hasUsableExisting && !isSignedMonthly && (
                            <p className="opacity-70 mt-1">
                                <Trans>Vergleichen Sie die vorhandene Datei mit der neuen. Standard ist „Neue Datei behalten“. „Bestehende verwenden“ verknüpft die neue Buchung mit dem vorhandenen Beleg, ohne eine zweite Datei zu speichern.</Trans>
                            </p>
                        )}
                        {isSignedMonthly && (
                            <p className="opacity-70 mt-1">
                                <Trans>Vergleichen Sie die vorhandene Datei mit der neuen signierten Monatsbericht-PDF, bevor Sie sie trotz des ähnlichen Belegs hochladen.</Trans>
                            </p>
                        )}

                        <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
                            <div data-testid="ea-intake-similar-existing">
                                <p className="font-semibold"><Trans>Vorhandene Datei</Trans></p>
                                <div className="mt-1 space-y-2">
                                    {similarDocuments.map((similar) => (
                                        <article key={similar.id}
                                                 data-testid={`ea-intake-similar-${similar.id}`}
                                                 className={`rounded-box border bg-base-100 p-2 ${selectedExistingId === similar.id ? 'border-primary' : 'border-base-300'}`}>
                                            <p className="font-semibold break-all" title={similar.original_name}>
                                                {similar.original_name}
                                            </p>
                                            <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                                                <div>
                                                    <dt className="opacity-70"><Trans>Monat</Trans></dt>
                                                    <dd className="font-semibold">{monthLabel(similar.year, similar.month)}</dd>
                                                </div>
                                                <div>
                                                    <dt className="opacity-70"><Trans>Betrag</Trans></dt>
                                                    <dd className="font-semibold">
                                                        {similar.amount_cents === null ? '—' : formatEuro(similar.amount_cents / 100)}
                                                    </dd>
                                                </div>
                                                <div>
                                                    <dt className="opacity-70"><Trans>Belegnummer</Trans></dt>
                                                    <dd className="font-semibold">{similar.receipt_no ?? '—'}</dd>
                                                </div>
                                                <div>
                                                    <dt className="opacity-70"><Trans>Monatsstatus</Trans></dt>
                                                    <dd className="font-semibold">
                                                        {similar.month_locked
                                                            ? <Trans>Monat abgeschlossen</Trans>
                                                            : <Trans>Monat offen</Trans>}
                                                    </dd>
                                                </div>
                                            </dl>
                                            <ul className="mt-1 list-disc pl-4 text-xs" data-testid={`ea-intake-similar-reasons-${similar.id}`}>
                                                {similar.reasons.map((code) => (
                                                    <li key={code}>{reasonLabel(code, similar)}</li>
                                                ))}
                                            </ul>
                                            {!isSignedMonthly && similar.linked_entries.length > 0 ? (
                                                <ul className="mt-1 space-y-1 text-xs">
                                                    {similar.linked_entries.map((entry) => (
                                                        <li key={entry.id} data-testid={`ea-intake-similar-linked-${entry.id}`}>
                                                            <Trans>Buchung</Trans> {monthLabel(entry.year, entry.month)} · {formatEuro(entry.amount_cents / 100)} · {entry.receipt_no ?? '—'} · {entry.category ?? '—'}
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : !isSignedMonthly ? (
                                                <p className="mt-1 text-xs opacity-70"><Trans>Keine verknüpfte Buchung</Trans></p>
                                            ) : null}
                                            {isSignedMonthly ? null : similar.requires_choice ? (
                                                hasReceiptNo(similar) ? (
                                                    <button type="button"
                                                            className={selectedExistingId === similar.id ? 'btn btn-primary btn-sm mt-2' : 'btn btn-outline btn-sm mt-2'}
                                                            data-testid={`ea-intake-similar-use-${similar.id}`}
                                                            aria-pressed={selectedExistingId === similar.id}
                                                            onClick={() => chooseExisting(similar)}>
                                                        {selectedExistingId === similar.id
                                                            ? <Trans>Bestehende wird verwendet</Trans>
                                                            : <Trans>Bestehende verwenden</Trans>}
                                                    </button>
                                                ) : (
                                                    <p className="mt-1 text-xs opacity-70"
                                                       data-testid={`ea-intake-similar-no-receipt-no-${similar.id}`}>
                                                        <Trans>Der vorhandene Beleg hat noch keine Belegnummer; sie folgt mit der Abschlussvorbereitung. Die neue Datei kann behalten werden.</Trans>
                                                    </p>
                                                )
                                            ) : (
                                                <p className="mt-1 text-xs opacity-70"><Trans>Nur ein Hinweis — keine Auswahl nötig.</Trans></p>
                                            )}
                                        </article>
                                    ))}
                                </div>
                            </div>

                            <div data-testid="ea-intake-similar-new">
                                <p className="font-semibold"><Trans>Neue Datei</Trans></p>
                                {decision.kind === 'signed_monthly' ? (
                                    <div className="mt-1 rounded-box border border-base-300 bg-base-100 p-2">
                                        <p className="font-semibold break-all" title={decision.document_name}>
                                            {decision.document_name}
                                        </p>
                                        <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                                            <div>
                                                <dt className="opacity-70"><Trans>Erkannter Zeitraum</Trans></dt>
                                                <dd className="font-semibold">{monthLabel(decision.year, decision.month)}</dd>
                                            </div>
                                        </dl>
                                    </div>
                                ) : (
                                    <div className="mt-1 rounded-box border border-base-300 bg-base-100 p-2">
                                        <p className="font-semibold break-all" title={file.name}>{file.name}</p>
                                        <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                                            <div>
                                                <dt className="opacity-70"><Trans>Größe</Trans></dt>
                                                <dd className="font-semibold">{formatSize(file.size)}</dd>
                                            </div>
                                            <div>
                                                <dt className="opacity-70"><Trans>Betrag (Vorschlag)</Trans></dt>
                                                <dd className="font-semibold">
                                                    {suggestions?.amount_cents === null || suggestions?.amount_cents === undefined
                                                        ? '—'
                                                        : formatEuro(suggestions.amount_cents / 100)}
                                                </dd>
                                            </div>
                                            <div>
                                                <dt className="opacity-70"><Trans>Datum (Vorschlag)</Trans></dt>
                                                <dd className="font-semibold">{suggestions?.date ?? '—'}</dd>
                                            </div>
                                            <div>
                                                <dt className="opacity-70"><Trans>Belegnummer (Vorschlag)</Trans></dt>
                                                <dd className="font-semibold">{suggestions?.external_receipt_no ?? '—'}</dd>
                                            </div>
                                        </dl>
                                    </div>
                                )}
                            </div>
                        </div>

                        {hasChoice && !isSignedMonthly && (
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                                <button type="button"
                                        className={selectedExistingId === null ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                                        data-testid="ea-intake-action-keep-new"
                                        aria-pressed={selectedExistingId === null}
                                        onClick={keepNew}>
                                    <Trans>Neue Datei behalten</Trans>
                                </button>
                                <span className="text-xs opacity-70">
                                    {hasUsableExisting ? (
                                        <Trans>Standard: Die neue Datei bleibt erhalten. Erst „Bestehende verwenden“ verknüpft mit dem vorhandenen Beleg.</Trans>
                                    ) : (
                                        <Trans>Die neue Datei kann behalten werden.</Trans>
                                    )}
                                </span>
                            </div>
                        )}
                        {!isSignedMonthly && selectedExisting !== null && hasReceiptNo(selectedExisting) && (
                            <p className="alert alert-info mt-2" role="status" data-testid="ea-intake-similar-selected">
                                <Trans>Der vorhandene Beleg wird verwendet; es wird keine zweite Datei gespeichert. Reisekosten und Anlagegut verwenden weiterhin die neue Datei.</Trans>
                            </p>
                        )}
                    </section>
                )}

                <div className="rounded-box border border-base-300 p-3 mt-4 text-sm" data-testid="ea-intake-suggestions">
                    {isSignedMonthly ? (
                        <p className="opacity-70" data-testid="ea-intake-suggestions-signed-monthly">
                            <Trans>Dies ist eine signierte Monatsbericht-PDF. Dafür werden keine Buchungsvorschläge gelesen. Sie gehört in den Belege-Bereich, wird keinem Anlagegut zugeordnet und nur als Monats-Dokument hochgeladen; eine Buchung entsteht daraus nicht.</Trans>
                        </p>
                    ) : isSigned ? (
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
                                <dl className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-4">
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
                                    <div>
                                        <dt className="opacity-70"><Trans>Lieferant</Trans></dt>
                                        <dd className="font-semibold" data-testid="ea-intake-suggestion-supplier">
                                            {suggestions.supplier ?? '—'}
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

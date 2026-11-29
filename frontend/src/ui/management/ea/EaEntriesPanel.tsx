import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { formatEuro } from '../../../logic/formatCurrency';
import {
    deleteEaEntry,
    EUR_MONTHS as MONTHS,
    revalidateEa,
    type EaEntriesResponse,
    type EaEntry,
} from '../../../logic/useEa';
import EaEntryEditDialog from './EaEntryEditDialog';

const cents = (value: number): string => formatEuro(value / 100);

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads the server's German reason from `ApiError.info`, never from raw JSON. */
const readServerError = (cause: unknown, fallback: string): string => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

interface Props {
    data?: EaEntriesResponse;
    isLoading: boolean;
    error: unknown;
    onRetry: () => void;
    onCreateExpense: () => void;
    onCreateIncome: () => void;
    onCreateLeistungstausch: () => void;
    onCreateInvoice: () => void;
    onCorrect: (entry: EaEntry) => void;
}

/** #88: only a taken-over invoice supports a contextual correction. */
const canCorrect = (entry: EaEntry): boolean => {
    if (entry.direction !== 'income' || typeof entry.receipt_no !== 'string' || entry.receipt_no.trim() === '') {
        return false;
    }
    if (typeof entry.correctable === 'boolean') return entry.correctable;
    return typeof entry.external_id === 'string' && entry.external_id.startsWith('invoice:');
};

interface EntryDeleteDialogProps {
    entry: EaEntry;
    onClose: () => void;
}

/**
 * #93: deleting a booking is never a one-click action. The dialog names the
 * receipt, the amount and the month, and the server audits the delete (and
 * refuses it for a closed month).
 */
function EntryDeleteDialog({entry, onClose}: EntryDeleteDialogProps) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isDeleting, setIsDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const monthName = MONTHS[entry.month - 1] ?? String(entry.month);
    const monthLabel = `${monthName} ${entry.year}`;
    const amount = cents(entry.amount_cents);
    const kindType = entry.kind_type;

    const confirm = async () => {
        if (isDeleting) return;
        setIsDeleting(true);
        setError(null);

        try {
            await deleteEaEntry(entry.id);
            // Journal, summary and month view read the same key family; a failed
            // refetch must not report the successful delete as an error.
            await revalidateEa().catch(() => undefined);
            onClose();
        } catch (cause) {
            setError(readServerError(
                cause,
                t`Die Buchung konnte nicht gelöscht werden. Prüfen Sie den Monatsabschluss und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsDeleting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-entry-delete-dialog"
                 className="max-h-dvh w-full max-w-lg overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <h3 id={titleId} className="text-xl font-semibold"><Trans>Buchung löschen?</Trans></h3>
                <p className="mt-2">
                    <Trans>Sie löschen die Buchung „{kindType}“ über {amount} dauerhaft. Das lässt sich nicht rückgängig machen.</Trans>
                </p>

                <dl className="mt-4 grid grid-cols-1 gap-2 rounded-box bg-base-200 p-3 text-sm sm:grid-cols-3">
                    <div>
                        <dt className="opacity-70"><Trans>Belegnummer</Trans></dt>
                        <dd className="font-semibold">{entry.receipt_no?.trim() || '—'}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Betrag</Trans></dt>
                        <dd className="font-semibold">{amount}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Monat</Trans></dt>
                        <dd className="font-semibold">{monthLabel}</dd>
                    </div>
                </dl>

                <p className="mt-3 text-sm opacity-70">
                    <Trans>Der Vorgang wird auditiert. Ist der Monat abgeschlossen oder signiert, lehnt der Server das Löschen ab.</Trans>
                </p>

                {error && (
                    <div className="alert alert-error mt-4" role="alert"><span>{error}</span></div>
                )}

                <div className="modal-action">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={isDeleting}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    <button type="button" className="btn btn-error btn-sm" onClick={() => void confirm()} disabled={isDeleting}>
                        <Trans>Buchung löschen</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function EaEntriesPanel({
    data, isLoading, error, onRetry, onCreateExpense, onCreateIncome, onCreateLeistungstausch,
    onCreateInvoice, onCorrect,
}: Props) {
    const [editTarget, setEditTarget] = useState<EaEntry | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<EaEntry | null>(null);

    if (isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Buchungen werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (!data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Buchungen nicht verfügbar</Trans></h2>
                    <p><Trans>Die Buchungen konnten nicht geladen werden.</Trans></p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="ea-buchungen" className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="card-title text-primary"><Trans>Buchungen</Trans></h2>
                        <p className="text-sm opacity-70">
                            <Trans>Jede Buchungsart hat einen eigenen Dialog. Wählen Sie zuerst, was Sie erfassen möchten.</Trans>
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-error btn-sm" onClick={onCreateExpense}>
                            <Trans>+ Ausgabe</Trans>
                        </button>
                        <button type="button" className="btn btn-success btn-sm" onClick={onCreateIncome}>
                            <Trans>+ Einnahme</Trans>
                        </button>
                        <button type="button" className="btn btn-info btn-sm" onClick={onCreateLeistungstausch}>
                            <Trans>+ Leistungstausch</Trans>
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={onCreateInvoice}>
                            <Trans>Rechnung erstellen</Trans>
                        </button>
                    </div>
                </div>

                {/*
                 * A background revalidation may fail while the last loaded list
                 * is still valid — that is a notice, never a replacement for the
                 * bookings. A successful write revalidates the same keys, which
                 * clears the SWR error again.
                 */}
                {error ? (
                    <div className="alert alert-error mt-4" role="alert" data-testid="ea-entries-refresh-error">
                        <span><Trans>Die Buchungen konnten nicht aktualisiert werden. Der zuletzt geladene Stand bleibt sichtbar.</Trans></span>
                        <button type="button" className="btn btn-sm" onClick={onRetry}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                ) : null}

                {data.entries.length === 0 ? (
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Buchungen erfasst. Wählen Sie oben eine Buchungsart aus.</Trans>
                    </p>
                ) : (
                    <>
                        <div className="md:hidden mt-4 space-y-3">
                            {data.entries.map((entry) => (
                                <article key={entry.id} className="card card-compact bg-base-200 border border-base-300">
                                    <div className="card-body gap-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <h3 className="font-semibold">{MONTHS[entry.month - 1]}</h3>
                                            <span className="font-semibold">{cents(entry.amount_cents)}</span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className={`badge ${entry.direction === 'income' ? 'badge-success' : 'badge-error'} badge-outline`}>
                                                {entry.direction === 'income' ? <Trans>Einnahme</Trans> : <Trans>Ausgabe</Trans>}
                                            </span>
                                            <span>{entry.kind_type}</span>
                                        </div>
                                        {/* #159: the category is a second fact in the same
                                            Art cell, so it gets a visible label instead of
                                            a new column. */}
                                        <p className="text-xs">
                                            <span className="opacity-60"><Trans>Kategorie</Trans></span>{' '}
                                            <span data-testid="ea-entry-category">{entry.category?.trim() ? entry.category : '—'}</span>
                                        </p>
                                        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                                            <dt className="opacity-60"><Trans>Anteil</Trans></dt>
                                            <dd className="text-right">{entry.business_share} %</dd>
                                            <dt className="opacity-60"><Trans>Betrieblich</Trans></dt>
                                            <dd className="text-right">{cents(entry.business_amount_cents)}</dd>
                                            <dt className="opacity-60"><Trans>Beleg</Trans></dt>
                                            <dd className="text-right">{entry.receipt_no ?? '—'}</dd>
                                        </dl>
                                        {(entry.checks ?? []).filter((check) => !check.ok).length > 0 && (
                                            <div className="flex flex-wrap gap-1">
                                                {(entry.checks ?? []).filter((check) => !check.ok).map((check) => (
                                                    // #156: the pill has a fixed height, so a long
                                                    // check message must not wrap; the title keeps
                                                    // message and hint complete.
                                                    <span key={check.code}
                                                        className="badge badge-warning badge-outline max-w-40 whitespace-nowrap"
                                                        title={check.hint ? `${check.message} — ${check.hint}` : check.message}>
                                                        <span className="truncate">{check.message}</span>
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                        <div className="flex flex-wrap gap-1">
                                            <button type="button" className="btn btn-ghost btn-xs"
                                                onClick={() => setEditTarget(entry)}>
                                                <Trans>Bearbeiten</Trans>
                                            </button>
                                            <button type="button" className="btn btn-ghost btn-xs"
                                                onClick={() => setDeleteTarget(entry)}>
                                                <Trans>Löschen</Trans>
                                            </button>
                                            {canCorrect(entry) && (
                                                <button type="button" className="btn btn-outline btn-xs"
                                                    onClick={() => onCorrect(entry)}>
                                                    <Trans>Korrektur</Trans>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </article>
                            ))}
                        </div>
                        <div className="hidden md:block overflow-x-auto mt-4">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Monat</Trans></th>
                                        <th><Trans>Art</Trans></th>
                                        <th className="text-right"><Trans>Betrag</Trans></th>
                                        <th className="text-right"><Trans>Anteil</Trans></th>
                                        <th className="text-right"><Trans>Betrieblich</Trans></th>
                                        <th><Trans>Beleg</Trans></th>
                                        <th><Trans>Prüfung</Trans></th>
                                        <th><Trans>Aktion</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.entries.map((entry) => (
                                        <tr key={entry.id}>
                                            <td>{MONTHS[entry.month - 1]}</td>
                                            <td>
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                    <span className={`badge ${entry.direction === 'income' ? 'badge-success' : 'badge-error'} badge-outline`}>
                                                        {entry.direction === 'income' ? <Trans>Einnahme</Trans> : <Trans>Ausgabe</Trans>}
                                                    </span>
                                                    <span>{entry.kind_type}</span>
                                                </div>
                                                {/* #159: stacked inside the existing Art cell (D-107
                                                    keeps the category separate from the kind), no new
                                                    column. */}
                                                <p className="mt-1 text-xs">
                                                    <span className="opacity-60"><Trans>Kategorie</Trans></span>{' '}
                                                    <span data-testid="ea-entry-category">{entry.category?.trim() ? entry.category : '—'}</span>
                                                </p>
                                            </td>
                                            <td className="text-right">{cents(entry.amount_cents)}</td>
                                            <td className="text-right">{entry.business_share} %</td>
                                            <td className="text-right">{cents(entry.business_amount_cents)}</td>
                                            <td>{entry.receipt_no ?? '—'}</td>
                                            <td>
                                                {(entry.checks ?? []).filter((check) => !check.ok).map((check) => (
                                                    // #156: no wrapping inside the fixed-height pill;
                                                    // long messages truncate with the full text in
                                                    // the title (see the mobile card above).
                                                    <span key={check.code}
                                                        className="badge badge-warning badge-outline mr-1 max-w-40 whitespace-nowrap"
                                                        title={check.hint ? `${check.message} — ${check.hint}` : check.message}>
                                                        <span className="truncate">{check.message}</span>
                                                    </span>
                                                ))}
                                            </td>
                                            <td>
                                                <div className="flex flex-wrap gap-1">
                                                    <button type="button" className="btn btn-ghost btn-xs"
                                                        onClick={() => setEditTarget(entry)}>
                                                        <Trans>Bearbeiten</Trans>
                                                    </button>
                                                    <button type="button" className="btn btn-ghost btn-xs"
                                                        onClick={() => setDeleteTarget(entry)}>
                                                        <Trans>Löschen</Trans>
                                                    </button>
                                                    {canCorrect(entry) && (
                                                        <button type="button" className="btn btn-outline btn-xs"
                                                            onClick={() => onCorrect(entry)}>
                                                            <Trans>Korrektur</Trans>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                {editTarget && (
                    <EaEntryEditDialog entry={editTarget} onClose={() => setEditTarget(null)}/>
                )}
                {deleteTarget && (
                    <EntryDeleteDialog entry={deleteTarget} onClose={() => setDeleteTarget(null)}/>
                )}
            </div>
        </div>
    );
}

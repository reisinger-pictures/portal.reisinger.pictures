import { useContext, useId, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Plural, Trans } from '@lingui/react/macro';
import { EA_INTAKE_ACCEPT } from '../../../logic/useEaDocumentIntake';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { formatEuro } from '../../../logic/formatCurrency';
import {
    deleteEaEntry,
    EUR_MONTHS as MONTHS,
    revalidateEa,
    type EaEntriesResponse,
    type EaEntry,
} from '../../../logic/useEa';
import { UIContext } from '../../components/UIContext';
import EaEntryEditDialog from './EaEntryEditDialog';
import EaUploadDropZone from './EaUploadDropZone';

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

/** #181: a section sums only the business amounts of its own direction. */
const sumBusinessAmounts = (rows: EaEntry[]): number =>
    rows.reduce((sum, entry) => sum + entry.business_amount_cents, 0);

/**
 * #262: display-only count of identical receipt numbers across *all* bookings,
 * both directions. A Leistungstausch legitimately shares one number (D-115);
 * the marker states the fact, it does not judge or change the booking.
 */
const countReceipts = (entries: EaEntry[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
        const number = entry.receipt_no?.trim();
        if (!number) continue;
        counts.set(number, (counts.get(number) ?? 0) + 1);
    }
    return counts;
};

interface Props {
    data?: EaEntriesResponse;
    isLoading: boolean;
    error: unknown;
    onRetry: () => void;
    onCreateExpense: () => void;
    onCreateIncome: () => void;
    onCreateLeistungstausch: () => void;
    /** #290: the file goes through classify first; nothing is booked here. */
    onIntakeFile: (file: File) => void;
    onCorrect: (entry: EaEntry) => void;
    /** #264: scope suffix for the section headings, e.g. "September 2026". */
    scopeLabel?: string;
    /** #264: checked state of the "Ganzes Jahr" switch (URL: `zeitraum=jahr`). */
    isYearScope?: boolean;
    /** #264: called with the new scope when the switch is operated. */
    onScopeChange?: (isYear: boolean) => void;
}

/** #88: only a taken-over invoice supports a contextual correction. */
const canCorrect = (entry: EaEntry): boolean => {
    if (entry.direction !== 'income' || typeof entry.receipt_no !== 'string' || entry.receipt_no.trim() === '') {
        return false;
    }
    if (typeof entry.correctable === 'boolean') return entry.correctable;
    // #384: Altbuchungen tragen `invoice:<nummer>`, Vorbereitungen seit #384
    // `invoice-preparation:<id>` — der Fallback kennt beide Identitäten, wie
    // der Korrektur-Endpunkt. Fehlt das Server-Flag, entscheidet die Quelle.
    return typeof entry.external_id === 'string'
        && (entry.external_id.startsWith('invoice:') || entry.external_id.startsWith('invoice-preparation:'));
};

/**
 * RE-02: eine übernommene Rechnung vor der Abschlussvorbereitung (#384) trägt
 * noch keine Nummer und ist daher nicht korrigierbar — anders als eine
 * manuelle Einnahme, die nie korrigierbar ist. Die Liste zeigt dafür ein
 * sichtbares Badge statt kommentarlos keinen Korrektur-Knopf (Muster:
 * „Nummer folgt …" in `EaAssetsPanel`).
 */
const invoiceNumberPending = (entry: EaEntry): boolean => {
    if (entry.direction !== 'income') return false;
    if (typeof entry.receipt_no === 'string' && entry.receipt_no.trim() !== '') return false;
    if (entry.correctable === true) return true;
    return typeof entry.external_id === 'string'
        && (entry.external_id.startsWith('invoice:') || entry.external_id.startsWith('invoice-preparation:'));
};

const invoiceNumberPendingBadge = (entry: EaEntry) => invoiceNumberPending(entry) ? (
    <span className="badge badge-outline badge-warning ml-1 whitespace-normal h-auto focus-visible:ring-2 focus-visible:ring-primary"
        tabIndex={0} role="note"
        aria-label={t`Eine Korrektur ist erst möglich, wenn die Rechnung eine Nummer trägt — sie folgt mit der Abschlussvorbereitung.`}
        title={t`Eine Korrektur ist erst möglich, wenn die Rechnung eine Nummer trägt — sie folgt mit der Abschlussvorbereitung.`}
        data-testid="ea-entry-invoice-number-pending">
        <Trans>Nummer folgt mit der Abschlussvorbereitung</Trans>
    </span>
) : null;

/**
 * Compact check pill; the full text stays in `title` (#156). BE-08: a
 * `title` alone never reaches touch or keyboard users, so the pill itself is
 * focusable and carries the full message plus hint as its accessible name.
 */
function CheckPill({check}: {check: {code: string; message: string; hint: string}}) {
    const fullText = check.hint ? `${check.message} — ${check.hint}` : check.message;
    return (
        <span className="badge badge-warning max-w-40 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-primary"
            tabIndex={0} role="note" aria-label={fullText} title={fullText}>
            <span className="truncate">{check.message}</span>
        </span>
    );
}

interface EntrySectionProps {
    direction: EaEntry['direction'];
    entries: EaEntry[];
    receiptCounts: Map<string, number>;
    scopeLabel?: string;
    onCreate: () => void;
    onEdit: (entry: EaEntry) => void;
    onDelete: (entry: EaEntry) => void;
    onCorrect: (entry: EaEntry) => void;
}

/**
 * #181: one clearly separated section per direction with its own whole-cent
 * sum. The desktop table and the mobile cards follow the same split, and both
 * keep the per-row actions (Bearbeiten, Löschen, Korrektur) of their entries.
 *
 * A Leistungstausch (D-114/D-115) is one income and one expense with a shared
 * receipt number, so it appears in both sections. Each sum only adds the rows
 * of its own direction — the barter is never counted twice in one sum, and the
 * pair cancels out in the balance.
 */
function EntrySection({direction, entries, receiptCounts, scopeLabel, onCreate, onEdit, onDelete, onCorrect}: EntrySectionProps) {
    const headingId = useId();
    const isExpense = direction === 'expense';
    const total = sumBusinessAmounts(entries);
    // #263: both columns were empty in every row. Show them only when a row in
    // this section actually carries a value; the actions then keep one line.
    const hasOwnReceipt = entries.some((entry) =>
        typeof entry.own_receipt_no === 'string' && entry.own_receipt_no.trim() !== '');
    const hasChecks = entries.some((entry) => (entry.checks ?? []).some((check) => !check.ok));

    return (
        <section aria-labelledby={headingId} data-testid={`ea-entries-section-${direction}`} className="mt-6">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-base-300 pb-2">
                <div>
                    <h3 id={headingId} className="text-lg font-semibold" data-testid={`ea-entries-scope-${direction}`}>
                        {isExpense ? <Trans>Ausgaben</Trans> : <Trans>Einnahmen</Trans>}
                        {scopeLabel !== undefined && <> · {scopeLabel}</>}
                    </h3>
                    <p className="text-sm opacity-70">
                        <Plural value={entries.length} one="# Buchung" other="# Buchungen" />
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <p className="text-sm">
                        <span className="opacity-70"><Trans>Summe betrieblich</Trans></span>{' '}
                        <span className={`whitespace-nowrap font-semibold ${isExpense ? 'text-rose-700' : 'text-emerald-700'}`}
                            data-testid={`ea-entries-sum-${direction}`}
                            data-cents={total}>
                            {cents(total)}
                        </span>
                    </p>
                    {/* BE-13: Anlegen ist keine destruktive Aktion — kein Fehlerrot für „+ Ausgabe". */}
                    <button type="button" className={`btn btn-sm min-h-11 md:min-h-0 ${isExpense ? 'btn-primary' : 'btn-success'}`}
                        onClick={onCreate}>
                        {isExpense ? <Trans>+ Ausgabe</Trans> : <Trans>+ Einnahme</Trans>}
                    </button>
                </div>
            </div>

            {entries.length === 0 ? (
                <p className="mt-3 text-sm opacity-70">
                    {isExpense
                        ? <Trans>Noch keine Ausgaben erfasst.</Trans>
                        : <Trans>Noch keine Einnahmen erfasst.</Trans>}
                </p>
            ) : (
                <>
                    {/* BE-12: Karten bis `lg` — im Tablet-Band (768–1023 px) war die
                        7- bis 9-spaltige Tabelle nur horizontal scrollbar, die
                        Aktions-Spalte lag außerhalb des ersten Sichtbereichs. */}
                    <div className="lg:hidden mt-3 space-y-3">
                        {entries.map((entry) => {
                            const receiptNo = entry.receipt_no?.trim() ?? '';
                            const receiptCount = receiptCounts.get(receiptNo) ?? 0;
                            // BE-07: Zeilenaktionen nennen ihre Buchung (Art, Nummer, Betrag).
                            const receiptText = receiptNo === '' ? '—' : receiptNo;
                            const kindTypeText = entry.kind_type;
                            const amountText = cents(entry.amount_cents);
                            return (
                            <article key={entry.id} className="card card-compact bg-base-200 border border-base-300">
                                <div className="card-body gap-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <h4 className="font-semibold">{MONTHS[entry.month - 1]}</h4>
                                        <span className="font-semibold">{cents(entry.amount_cents)}</span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className={`badge ${entry.direction === 'income' ? 'badge-success' : 'badge-error'}`}>
                                            {entry.direction === 'income' ? <Trans>Einnahme</Trans> : <Trans>Ausgabe</Trans>}
                                        </span>
                                        <span>{entry.kind_type}</span>
                                    </div>
                                    {/* #159: the category is a second fact in the same
                                        Art cell; it gets a visible label instead of a
                                        new column. */}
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
                                        {/* BE-12: die Belegnummer ist ein Token und bleibt
                                            in der halbbreiten Karte einzeilig; die Zelle
                                            scrollt horizontal statt das Token zu brechen. */}
                                        <dd className="text-right min-w-0 overflow-x-auto">
                                            <span className="whitespace-nowrap" data-testid="ea-entry-receipt-card">
                                                {entry.receipt_no?.trim() || '—'}
                                                {receiptCount > 1 && (
                                                    <span className="badge badge-warning badge-xs ml-1 focus-visible:ring-2 focus-visible:ring-primary"
                                                        tabIndex={0} role="note"
                                                        aria-label={t`Beleg ${receiptNo} ist auf ${receiptCount} Buchungen verwendet.`}
                                                        title={t`Beleg ${receiptNo} ist auf ${receiptCount} Buchungen verwendet.`}
                                                        data-testid="ea-entry-receipt-multiple">
                                                        <Trans>mehrfach ({receiptCount})</Trans>
                                                    </span>
                                                )}
                                                {invoiceNumberPendingBadge(entry)}
                                            </span>
                                        </dd>
                                        {hasOwnReceipt && (
                                            <>
                                                <dt className="opacity-60"><Trans>Eigene Nr.</Trans></dt>
                                                <dd className="text-right">{entry.own_receipt_no ?? '—'}</dd>
                                            </>
                                        )}
                                    </dl>
                                    {(entry.checks ?? []).filter((check) => !check.ok).length > 0 && (
                                        <div className="flex flex-wrap gap-1">
                                            {(entry.checks ?? []).filter((check) => !check.ok).map((check) => (
                                                <CheckPill key={check.code} check={check}/>
                                            ))}
                                        </div>
                                    )}
                                    <div className="flex flex-wrap gap-1">
                                        <button type="button" className="btn btn-ghost btn-xs min-h-11"
                                            aria-label={t`Bearbeiten: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                            onClick={() => onEdit(entry)}>
                                            <Trans>Bearbeiten</Trans>
                                        </button>
                                        <button type="button" className="btn btn-ghost btn-xs min-h-11"
                                            aria-label={t`Löschen: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                            onClick={() => onDelete(entry)}>
                                            <Trans>Löschen</Trans>
                                        </button>
                                        {canCorrect(entry) && (
                                            <button type="button" className="btn btn-outline btn-xs min-h-11"
                                                aria-label={t`Korrektur: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                                onClick={() => onCorrect(entry)}>
                                                <Trans>Korrektur</Trans>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </article>
                            );
                        })}
                    </div>
                    <div className="hidden lg:block overflow-x-auto mt-3">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Monat</Trans></th>
                                    <th><Trans>Art</Trans></th>
                                    <th className="text-right"><Trans>Betrag</Trans></th>
                                    <th className="text-right"><Trans>Anteil</Trans></th>
                                    <th className="text-right"><Trans>Betrieblich</Trans></th>
                                    <th><Trans>Beleg</Trans></th>
                                    {hasOwnReceipt && <th><Trans>Eigene Nr.</Trans></th>}
                                    {hasChecks && <th><Trans>Prüfung</Trans></th>}
                                    <th><Trans>Aktion</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {entries.map((entry) => {
                                    const receiptNo = entry.receipt_no?.trim() ?? '';
                                    const receiptCount = receiptCounts.get(receiptNo) ?? 0;
                                    // BE-07: Zeilenaktionen nennen ihre Buchung (Art, Nummer, Betrag).
                                    const receiptText = receiptNo === '' ? '—' : receiptNo;
                            const kindTypeText = entry.kind_type;
                                    const amountText = cents(entry.amount_cents);
                                    return (
                                    <tr key={entry.id}>
                                        <td>{MONTHS[entry.month - 1]}</td>
                                        <td>
                                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                <span className={`badge ${entry.direction === 'income' ? 'badge-success' : 'badge-error'}`}>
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
                                        {/* #173: a receipt number is one token; wrapping
                                            it mid-token (`KERSCHI-2026-05`) made it
                                            unreadable. The table scrolls horizontally
                                            instead of breaking the value. */}
                                        <td className="whitespace-nowrap" data-testid="ea-entry-receipt">
                                            {entry.receipt_no?.trim() || '—'}
                                            {receiptCount > 1 && (
                                                <span className="badge badge-warning badge-xs ml-1 focus-visible:ring-2 focus-visible:ring-primary"
                                                    tabIndex={0} role="note"
                                                    aria-label={t`Beleg ${receiptNo} ist auf ${receiptCount} Buchungen verwendet.`}
                                                    title={t`Beleg ${receiptNo} ist auf ${receiptCount} Buchungen verwendet.`}
                                                    data-testid="ea-entry-receipt-multiple">
                                                    <Trans>mehrfach ({receiptCount})</Trans>
                                                </span>
                                            )}
                                            {invoiceNumberPendingBadge(entry)}
                                        </td>
                                        {/* #172/#263: the owner's own reference keeps its
                                            own column, but only when a row carries one. */}
                                        {hasOwnReceipt && (
                                            <td className="whitespace-nowrap" data-testid="ea-entry-own-receipt">{entry.own_receipt_no ?? '—'}</td>
                                        )}
                                        {hasChecks && (
                                            <td>
                                                <div className="flex flex-wrap gap-1">
                                                    {(entry.checks ?? []).filter((check) => !check.ok).map((check) => (
                                                        <CheckPill key={check.code} check={check}/>
                                                    ))}
                                                </div>
                                            </td>
                                        )}
                                        <td>
                                            {/* #263: no wrapping — both actions stay on one line. */}
                                            <div className="flex flex-nowrap gap-1 whitespace-nowrap">
                                                <button type="button" className="btn btn-ghost btn-xs"
                                                    aria-label={t`Bearbeiten: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                                    onClick={() => onEdit(entry)}>
                                                    <Trans>Bearbeiten</Trans>
                                                </button>
                                                <button type="button" className="btn btn-ghost btn-xs"
                                                    aria-label={t`Löschen: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                                    onClick={() => onDelete(entry)}>
                                                    <Trans>Löschen</Trans>
                                                </button>
                                                {canCorrect(entry) && (
                                                    <button type="button" className="btn btn-outline btn-xs"
                                                        aria-label={t`Korrektur: ${kindTypeText}, ${receiptText}, ${amountText}`}
                                                        onClick={() => onCorrect(entry)}>
                                                        <Trans>Korrektur</Trans>
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </section>
    );
}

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
    // BE-02: Erfolgs-Toast über den optionalen UI-Kontext (Muster
    // `useDocumentDrop`) — ohne Provider bleibt er still statt zu werfen.
    const showToast = useContext(UIContext)?.showToast ?? (() => undefined);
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
            // BE-02: sichtbare Rückmeldung mit Betrag und Monat der gelöschten Buchung.
            showToast('success', t`Buchung über ${amount} gelöscht (${monthLabel}).`);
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
                    <Trans>Der Vorgang wird auditiert. Ist der Monat abgeschlossen oder signiert, erscheint die Änderung als „Änderungen nach Signatur“ und verlangt eine signierte Berichtigung.</Trans>
                </p>

                {error && (
                    <div className="alert alert-error mt-4" role="alert"><span>{error}</span></div>
                )}

                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0" onClick={onClose} disabled={isDeleting}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    <button type="button" className="btn btn-error btn-sm min-h-11 md:min-h-0" onClick={() => void confirm()} disabled={isDeleting}>
                        <Trans>Buchung löschen</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function EaEntriesPanel({
    data, isLoading, error, onRetry, onCreateExpense, onCreateIncome, onCreateLeistungstausch,
    onIntakeFile, onCorrect, scopeLabel, isYearScope, onScopeChange,
}: Props) {
    const [editTarget, setEditTarget] = useState<EaEntry | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<EaEntry | null>(null);
    const intakeInputRef = useRef<HTMLInputElement | null>(null);

    // #399/R4: keine Vorprüfung im Panel — `useEaDocumentIntake.start`
    // validiert Accept und 10-MiB-Grenze einmal und zeigt dieselben deutschen
    // Meldungen wie hier zuvor (Picker und Drop laufen denselben Weg).
    const pickIntakeFile = (file: File | undefined) => {
        if (!file) return;
        onIntakeFile(file);
    };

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
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={onRetry}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const expenseEntries = data.entries.filter((entry) => entry.direction === 'expense');
    const incomeEntries = data.entries.filter((entry) => entry.direction === 'income');
    // #262: counted once across both directions, not per section (a barter pair
    // appears in both), so every row with that number gets the same marker.
    const receiptCounts = countReceipts(data.entries);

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
                        {onScopeChange !== undefined && (
                            <label className="flex items-center gap-2 text-sm cursor-pointer min-h-11 md:min-h-0"
                                data-testid="ea-entries-scope-switch">
                                {/*
                                 * Uncontrolled on purpose: the router commits
                                 * the URL in a transition, so a controlled
                                 * toggle would render the old `checked` value
                                 * for one frame and visually snap back. The
                                 * key remounts the input with the URL's value
                                 * once the new location lands.
                                 */}
                                <input type="checkbox" className="toggle toggle-sm toggle-primary"
                                    key={isYearScope === true ? 'jahr' : 'monat'}
                                    defaultChecked={isYearScope ?? false}
                                    onChange={(event) => onScopeChange(event.target.checked)}/>
                                <span><Trans>Ganzes Jahr</Trans></span>
                            </label>
                        )}
                        <button type="button" className="btn btn-info btn-sm min-h-11 md:min-h-0" onClick={onCreateLeistungstausch}>
                            <Trans>+ Leistungstausch</Trans>
                        </button>
                        {/* #290: der versteckte Input braucht einen eigenen
                            Namen, sonst teilt er mit dem sichtbaren Button
                            „Datei hochladen" denselben zugänglichen Namen. */}
                        {/* BE-14: der sichtbare Button aktiviert das Input — es selbst
                            darf kein unsichtbarer Tab-Stopp davor sein. */}
                        <input
                            ref={intakeInputRef}
                            type="file"
                            accept={EA_INTAKE_ACCEPT}
                            tabIndex={-1}
                            className="peer sr-only"
                            aria-label={t`Datei auswählen`}
                            onChange={(event) => {
                                pickIntakeFile(event.target.files?.[0]);
                                event.target.value = '';
                            }}
                        />
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                                onClick={() => intakeInputRef.current?.click()}>
                            <Trans>Datei hochladen</Trans>
                        </button>
                    </div>
                </div>

                <div className="mt-4">
                    <EaUploadDropZone onFile={onIntakeFile}/>
                </div>

                {/*
                 * #181: a barter is booked as one income and one expense with a
                 * shared receipt (D-115), so it legitimately shows up in both
                 * sections. The note makes that explicit instead of leaving the
                 * double appearance unexplained.
                 */}
                <p className="mt-2 text-xs opacity-70" data-testid="ea-entries-barter-note">
                    <Trans>Ein Leistungstausch ist immer zugleich Einnahme und Ausgabe mit gemeinsamer Belegnummer. Jede Summe zählt nur die Buchungen ihrer Richtung; im Saldo wirkt jede Seite mit ihrem eigenen betrieblichen Betrag.</Trans>
                </p>

                {/*
                 * RE-01 (#312): vorbereitete Rechnungen haben bewusst keine
                 * UI-Ansicht — offene Vorbereitungen sind hier unsichtbar und
                 * werden erst mit dem Zahlungsdatum zur Buchung. Der Hinweis
                 * sagt das in der Buchhaltung selbst, statt die Anwenderin
                 * eine fehlende Liste oder einen fehlenden Bezahl-Knopf
                 * suchen zu lassen.
                 */}
                <p className="mt-2 text-xs opacity-70" data-testid="ea-entries-invoice-preparation-note">
                    <Trans>Offene Vorbereitungen sind in der Buchhaltung nicht sichtbar; eine vorbereitete Rechnung wird erst mit dem Zahlungsdatum zur Buchung. Neue Rechnungen erfassen Sie über „Datei hochladen“ oder „+ Einnahme“.</Trans>
                </p>

                {/*
                 * A background revalidation may fail while the last loaded list
                 * is still valid — that is a notice, never a replacement for the
                 * bookings. A successful write revalidates the same keys, which
                 * clears the SWR error again.
                 */}
                {error ? (
                    <div className="alert alert-error mt-4" role="alert" data-testid="ea-entries-refresh-error">
                        <span><Trans>Die Buchungen konnten nicht aktualisiert werden. Der zuletzt geladene Stand bleibt sichtbar.</Trans></span>
                        <button type="button" className="btn btn-sm min-h-11 md:min-h-0" onClick={onRetry}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                ) : null}

                <EntrySection
                    direction="expense"
                    entries={expenseEntries}
                    receiptCounts={receiptCounts}
                    scopeLabel={scopeLabel}
                    onCreate={onCreateExpense}
                    onEdit={setEditTarget}
                    onDelete={setDeleteTarget}
                    onCorrect={onCorrect}
                />
                <EntrySection
                    direction="income"
                    entries={incomeEntries}
                    receiptCounts={receiptCounts}
                    scopeLabel={scopeLabel}
                    onCreate={onCreateIncome}
                    onEdit={setEditTarget}
                    onDelete={setDeleteTarget}
                    onCorrect={onCorrect}
                />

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

import { useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro, formatPercent } from '../../../logic/formatCurrency';
import { useUI } from '../../components/UIContext';
import {
    closeEaMonth,
    e1ByCodeRows,
    EUR_MONTHS as MONTHS,
    useEaMonth,
    type EaMonthLine,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

interface Props {
    year: number;
    month: number;
    onMonthChange: (month: number) => void;
    /**
     * D-136: ein dirty Monat wird nicht mehr über einen eigenen Knopf wieder
     * geöffnet, sondern mit einer signierten Berichtigung neu abgeschlossen.
     * Der Callback öffnet den vorhandenen Signier-Dialog der Monatsübersicht.
     */
    onSignCorrection?: () => void;
    /** MS-17: die View sperrt den zweiten Einstieg, während die Berichtigung entsteht. */
    signCorrectionDisabled?: boolean;
}

function lineTypeLabel(type: EaMonthLine['type']): ReactNode {
    switch (type) {
        case 'E': return <Trans>Einnahme</Trans>;
        case 'A': return <Trans>Ausgabe</Trans>;
        case 'WEB': return <Trans>Wareneingang</Trans>;
        case 'FR': return <Trans>Reisekosten</Trans>;
        default: return type;
    }
}

/** Shared, catalogued labels for every social-insurance key the month endpoint returns. */
function svLabel(key: string): ReactNode {
    switch (key) {
        case 'max_bgl': return <Trans>Maximale Beitragsgrundlage</Trans>;
        case 'kv_min': return <Trans>Krankenversicherung Mindestbeitrag</Trans>;
        case 'gsvg_pv_min': return <Trans>Mindestbeitrag Pensionsversicherung GSVG</Trans>;
        case 'fsvg_pv_min': return <Trans>Mindestbeitrag Pensionsversicherung FSVG</Trans>;
        case 'gsvg_ns_pv_min': return <Trans>Mindestbeitrag Pensionsversicherung GSVG (Neue Selbständige)</Trans>;
        case 'uv_pauschale': return <Trans>Unfallversicherung Pauschale</Trans>;
        case 'kv_satz': return <Trans>Krankenversicherungssatz</Trans>;
        case 'gsvg_pv_satz': return <Trans>Pensionsversicherungssatz GSVG</Trans>;
        case 'fsvg_pv_satz': return <Trans>Pensionsversicherungssatz FSVG</Trans>;
        case 'svs_satz': return <Trans>Satz der Selbständigenvorsorge</Trans>;
        default: return <Trans>Sonstiger Wert</Trans>;
    }
}

/**
 * `report.status` is `open` or `closed` (DB default `open`). D-136: a month
 * changed after its signature stays `open`, but `report.dirty` carries the
 * distinct state shown to the user.
 */
function reportStatusLabel(status: string, dirty: boolean): string {
    if (dirty) return t`Änderungen nach Signatur`;
    switch (status) {
        case 'open': return t`offen`;
        case 'closed': return t`abgeschlossen`;
        default: return t`unbekannt`;
    }
}

/** `signature.status` is `none`, `pending`, `signed` or `failed`. */
function signatureStatusLabel(status: string): string {
    switch (status) {
        case 'none': return t`keine`;
        case 'pending': return t`ausstehend`;
        case 'signed': return t`vorhanden`;
        case 'failed': return t`fehlgeschlagen`;
        default: return t`unbekannt`;
    }
}

/**
 * Der Server liefert je Zeile Strings (`message`/`hint`), ältere Antworten
 * können jedoch noch Check-Objekte enthalten. Beides wird hier ohne `any` auf
 * Text reduziert, bevor die Symbole gesetzt werden.
 */
function messageOf(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && 'message' in value && typeof value.message === 'string') {
        return value.message;
    }
    return t`Hinweis nicht verfügbar`;
}

function hintOf(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && 'hint' in value && typeof value.hint === 'string') {
        return value.hint;
    }
    return t`Hinweis nicht verfügbar`;
}

const withLamp = (value: unknown): string => {
    const text = hintOf(value);
    return text.startsWith('💡') ? text : `💡 ${text}`;
};

const withWarning = (value: unknown): string => {
    const text = messageOf(value);
    return text.startsWith('⚠') ? text : `⚠ ${text}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

interface CloseCompletenessFailure {
    message: string;
    missing: string[];
}

/**
 * #129/D-105: the close endpoint answers an incomplete month with
 * `{message, error, missing_receipts, count}`. `handleApiError` would prefer the
 * short `error`, so the panel reads the substantive body itself and names the
 * missing receipt numbers instead of only a generic sentence.
 */
const readCloseCompletenessFailure = (cause: unknown): CloseCompletenessFailure | null => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (!isRecord(info)) return null;

    const {message, count, missing_receipts: missingReceipts} = info;
    if (typeof message !== 'string' || message.trim() === '') return null;
    if (typeof count !== 'number' && !Array.isArray(missingReceipts)) return null;

    const missing = Array.isArray(missingReceipts)
        ? missingReceipts
            .filter((value): value is string | number => typeof value === 'string' || typeof value === 'number')
            .map(String)
        : [];

    return {message, missing};
};

export default function EaMonthPanel({year, month, onMonthChange, onSignCorrection, signCorrectionDisabled = false}: Props) {
    const monthData = useEaMonth(year, month);
    const { confirm } = useUI();
    const [isClosing, setIsClosing] = useState(false);
    const [closeMessage, setCloseMessage] = useState<string | null>(null);
    const [closeError, setCloseError] = useState<string | null>(null);
    const [closeMissing, setCloseMissing] = useState<string[]>([]);
    const monthLabel = MONTHS[month - 1] ?? String(month);

    // D-97: Der Abschluss ist ein echter Schreibschutz für den Monat und
    // verlangt deshalb eine Bestätigung.
    const close = async () => {
        const confirmed = await confirm({
            title: t`Monat abschließen?`,
            message: t`Soll ${monthLabel} ${year} abgeschlossen werden? Nachträgliche steuerlich relevante Änderungen werden als „Änderungen nach Signatur“ markiert und verlangen eine signierte Berichtigung.`,
            confirmText: t`Abschließen`,
            // #231: both month-lock actions are destructive, so the
            // confirmation button uses the error colour.
            confirmColor: 'error',
        });
        if (!confirmed) return;

        setIsClosing(true);
        setCloseMessage(null);
        setCloseError(null);
        setCloseMissing([]);

        try {
            await closeEaMonth({year, month});
            setCloseMessage(t`Der Monat ist abgeschlossen. Der Vorgang ist im Prüfprotokoll dokumentiert.`);
            void monthData.mutate();
        } catch (cause) {
            // D-105: ein unvollständiger Monat wird vor dem Statuswechsel mit
            // 422 und den fehlenden Belegnummern abgewiesen.
            const failure = readCloseCompletenessFailure(cause);
            if (failure !== null) {
                setCloseError(failure.message);
                setCloseMissing(failure.missing);
            } else {
                setCloseError(t`Der Monat konnte nicht abgeschlossen werden. Prüfen Sie die Hinweise oben und versuchen Sie es erneut.`);
            }
        } finally {
            setIsClosing(false);
        }
    };

    if (monthData.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Monatsdaten werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (monthData.error || !monthData.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Monatsdaten nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Die Monatsdaten konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie den Monat erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={() => void monthData.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const data = monthData.data;
    const totals = data.totals;
    const amounts = Object.entries(data.social_insurance.amounts_cents);
    const rates = Object.entries(data.social_insurance.rates_per_10000);
    // D-136: eine nach der Signatur geänderte Monatsfassung bleibt `open`,
    // ist aber dirty. Sie wird nicht geschlossen, sondern mit einer signierten
    // Berichtigung neu abgeschlossen; ein Wiederöffnen gibt es nicht mehr.
    const isDirty = data.report.dirty === true;
    const needsCorrection = isDirty || data.signature.required === 'correction';
    const isClosed = data.report.status === 'closed' && !isDirty;
    const reportStatus = reportStatusLabel(data.report.status, isDirty);
    const signatureStatus = signatureStatusLabel(data.signature.status);
    const missingList = closeMissing.join(', ');
    // D-124/D-118: der Abschluss ist erst nach der signierten Monatsfassung
    // und ohne offene Prüfung möglich; die Ansicht nennt den Grund.
    const closeBlockers = data.close?.blockers ?? [];
    const closeAllowed = data.close?.allowed ?? false;
    // MS-08: der Abschlusszustand steht kompakt unter der Überschrift — Status,
    // Aktion und Grund sind erreichbar, ohne erst Zeilen/Prüfungen zu überrollen.
    // Auch ohne mitgelieferte Blocker (älterer Cache) bleibt der deaktivierte
    // Knopf nie grundlos: die Werkzeile nennt dann den Ladezustand als Grund.
    const showCloseBlockers = !isClosed && !needsCorrection && !closeAllowed;
    const closeBlockerId = 'ea-month-close-blockers';
    const e1Rows = e1ByCodeRows(data.e1_by_code);

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="card-title text-primary"><Trans>Monatsabschluss</Trans></h2>
                        <p className="text-sm opacity-70">
                            <Trans>Alle Zeilen, Summen und Prüfhinweise des Monats auf einen Blick.</Trans>
                        </p>
                        {data.hint && (
                            <p className="text-sm text-warning-strong mt-1" role="status">{data.hint}</p>
                        )}
                    </div>
                    <label className="form-control">
                        <span className="label-text"><Trans>Monat</Trans></span>
                        <select className="select select-bordered select-sm min-h-11 md:min-h-0" value={month}
                            onChange={(event) => onMonthChange(Number(event.target.value))} required>
                            {MONTHS.map((name, index) => (
                                <option key={name} value={index + 1}>{name}</option>
                            ))}
                        </select>
                    </label>
                </div>

                {/* MS-08: Status/Aktion/Blocker kompakt unter der Überschrift
                    statt erst am Ende des langen Panels. */}
                <div className="mt-4" data-testid="ea-month-close-bar">
                    <div className="form-actions">
                        {isClosed ? (
                            <span className="text-sm opacity-70">
                                <Trans>Der Monat ist abgeschlossen. Nachträgliche Änderungen erscheinen als „Änderungen nach Signatur“ und verlangen eine signierte Berichtigung.</Trans>
                            </span>
                        ) : needsCorrection ? (
                            <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={() => onSignCorrection?.()}
                                disabled={signCorrectionDisabled} aria-busy={signCorrectionDisabled}
                                data-testid="ea-month-sign-correction">
                                <Trans>Berichtigung signieren</Trans>
                            </button>
                        ) : (
                            <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={() => void close()}
                                disabled={isClosing || !closeAllowed} data-testid="ea-month-close"
                                aria-busy={isClosing}
                                aria-describedby={showCloseBlockers ? closeBlockerId : undefined}>
                                {isClosing
                                    ? <><span className="loading loading-spinner loading-sm" aria-hidden="true"/><Trans>Monat wird abgeschlossen …</Trans></>
                                    : <Trans>Monat abschließen</Trans>}
                            </button>
                        )}
                        <span className="text-sm opacity-70">
                            <Trans>Status: {reportStatus} · Signatur: {signatureStatus}</Trans>
                        </span>
                    </div>
                    {needsCorrection && (
                        <div className="alert alert-warning mt-3 text-sm" role="status" data-testid="ea-month-dirty-notice">
                            <p>
                                <Trans>Änderungen nach Signatur: Der Monat wurde nach der Signatur geändert. Die historisch signierte PDF bleibt als Nachweis downloadbar; mit der signierten Berichtigung wird der Monat erneut abgeschlossen.</Trans>
                            </p>
                        </div>
                    )}
                    {showCloseBlockers && (
                        <div className="alert alert-warning mt-3 text-sm" role="status" data-testid="ea-month-close-blocked" id={closeBlockerId}>
                            <div>
                                {closeBlockers.length > 0 ? closeBlockers.map((blocker) => (
                                    <p key={blocker.code}>{blocker.message}</p>
                                )) : (
                                    <p><Trans>Der Monat kann derzeit nicht abgeschlossen werden. Bitte laden Sie den Monat erneut und prüfen Sie die Hinweise im Monatsabschluss.</Trans></p>
                                )}
                            </div>
                        </div>
                    )}
                    {closeMessage && <p className="alert alert-success mt-3" role="status">{closeMessage}</p>}
                    {closeError && (
                        <div className="alert alert-error mt-3" role="alert" data-testid="ea-month-close-error">
                            <span>{closeError}</span>
                            {closeMissing.length > 0 && (
                                <span className="text-sm">
                                    <Trans>Fehlende Belege: {missingList}</Trans>
                                </span>
                            )}
                        </div>
                    )}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-5">
                    <div className="rounded-box border border-base-300 p-3">
                        <div className="text-xs opacity-60"><Trans>Einnahmen</Trans></div>
                        <div className="font-semibold">{cents(totals.income_cents)}</div>
                    </div>
                    <div className="rounded-box border border-base-300 p-3">
                        <div className="text-xs opacity-60"><Trans>Ausgaben inkl. AfA</Trans></div>
                        {/* #253/MS-09: die Kachel zeigt denselben Journalbetrag wie die
                            BA-ART-Prüfung; `expense_cents` lässt die AfA außen vor. */}
                        <div className="font-semibold" data-testid="ea-month-total-expense">
                            {cents(totals.journal_expense_cents ?? totals.expense_cents)}
                        </div>
                    </div>
                    <div className="rounded-box border border-base-300 p-3">
                        <div className="text-xs opacity-60"><Trans>Wareneingang</Trans></div>
                        <div className="font-semibold">{cents(totals.warehouse_cents)}</div>
                    </div>
                    <div className="rounded-box border border-base-300 p-3">
                        <div className="text-xs opacity-60"><Trans>Umsatzsteuer</Trans></div>
                        <div className="font-semibold">{cents(totals.vat_cents)}</div>
                    </div>
                    <div className="rounded-box border border-base-300 p-3">
                        <div className="text-xs opacity-60"><Trans>Stunden</Trans></div>
                        <div className="font-semibold">{Math.floor(totals.hours_minutes / 60)} h {totals.hours_minutes % 60} min</div>
                    </div>
                </div>

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Zeilen des Monats</Trans></h3>
                {data.lines.length === 0 ? (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Für diesen Monat sind noch keine Zeilen vorhanden. Erfassen Sie Buchungen oder Wareneingänge, damit der Monat geprüft werden kann.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-2">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Art</Trans></th>
                                    <th><Trans>Tag</Trans></th>
                                    <th><Trans>Beschreibung</Trans></th>
                                    <th><Trans>Beleg</Trans></th>
                                    <th className="text-right"><Trans>Betrag</Trans></th>
                                    <th className="text-right"><Trans>Betrieblich</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.lines.map((line, index) => (
                                    <tr key={`${line.type}-${line.day ?? 0}-${index}`}>
                                        <td>{lineTypeLabel(line.type)}</td>
                                        <td>{line.day ?? '—'}</td>
                                        <td>
                                            {line.description}
                                            {line.warnings.map((warning, warningIndex) => {
                                                const text = withWarning(warning);
                                                return (
                                                    <div key={`${warningIndex}-${text}`} className="text-xs text-warning-strong">{text}</div>
                                                );
                                            })}
                                            {line.hints.map((hint, hintIndex) => {
                                                const text = withLamp(hint);
                                                return (
                                                    <div key={`${hintIndex}-${text}`} className="text-xs opacity-70">{text}</div>
                                                );
                                            })}
                                        </td>
                                        {/* #173: Belegnummern sind ein Token und brechen nicht um. */}
                                        <td className="whitespace-nowrap" data-testid="ea-month-line-receipt">{line.receipt_no ?? '—'}</td>
                                        <td className="text-right">{cents(line.amount_cents)}</td>
                                        <td className="text-right">{cents(line.business_amount_cents)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Prüfungen</Trans></h3>
                {data.checks.length === 0 ? (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Für diesen Monat sind keine Prüfhinweise hinterlegt.</Trans>
                    </p>
                ) : (
                    <ul className="mt-2 space-y-3">
                        {data.checks.map((check) => (
                            <li key={check.code} className="rounded-box border border-base-300 p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    {/* #163/#164: filled pills — the outline variant paints the
                                        pale fill token as text (1.77:1 / 1.99:1 on white). */}
                                    <span className={`badge ${check.ok ? 'badge-success' : 'badge-warning'}`}>
                                        {check.ok ? <Trans>OK</Trans> : <Trans>Prüfen</Trans>}
                                    </span>
                                    <span className="font-medium">{check.message}</span>
                                </div>
                                {check.hint !== '' && (
                                    <p className="text-sm opacity-80 mt-1">
                                        {/*
                                         * #255: a green "OK" with a hint looked
                                         * like an open check. The label makes
                                         * the hint informational without
                                         * weakening the status.
                                         */}
                                        {check.ok && (
                                            <span className="font-medium"><Trans>Hinweis (informativ): </Trans></span>
                                        )}
                                        {withLamp(check.hint)}
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Sozialversicherung und Einkommensteuer</Trans></h3>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
                    {amounts.map(([key, value]) => (
                        <div key={key} className="rounded-box border border-base-300 p-3">
                            <dt className="text-xs opacity-60">{svLabel(key)}</dt>
                            <dd className="font-semibold">{cents(value)}</dd>
                        </div>
                    ))}
                    {rates.map(([key, value]) => (
                        <div key={key} className="rounded-box border border-base-300 p-3">
                            <dt className="text-xs opacity-60">{svLabel(key)}</dt>
                            <dd className="font-semibold">{formatPercent(value)}</dd>
                        </div>
                    ))}
                    <div className="rounded-box border border-base-300 p-3">
                        <dt className="text-xs opacity-60"><Trans>Steuerlicher Gewinn</Trans></dt>
                        <dd className="font-semibold">{cents(data.income_tax.profit_cents)}</dd>
                    </div>
                    <div className="rounded-box border border-base-300 p-3">
                        <dt className="text-xs opacity-60"><Trans>Geschätzte Einkommensteuer</Trans></dt>
                        <dd className="font-semibold text-primary">{cents(data.income_tax.tax_cents)}</dd>
                    </div>
                </dl>

                {e1Rows.length > 0 && (
                    <>
                        <div className="divider my-4"/>

                        <h3 className="font-semibold"><Trans>E1A/E1B je Kennzahl</Trans></h3>
                        <div className="overflow-x-auto mt-2">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Kennzahl</Trans></th>
                                        <th className="text-right"><Trans>Einnahmen</Trans></th>
                                        <th className="text-right"><Trans>Ausgaben</Trans></th>
                                        <th className="text-right"><Trans>Saldo</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {e1Rows.map((row) => (
                                        <tr key={`${row.group}-${row.code}`} data-testid={`ea-e1-row-${row.group}-${row.code}`}>
                                            <td className="font-mono">{row.group} {row.code}</td>
                                            {/* #252: null (alter Cache) und 0 (gebuchte andere Seite) sind beide kein Betrag. */}
                                            <td className="text-right">
                                                {row.income_cents === null || row.income_cents === 0 ? '—' : cents(row.income_cents)}
                                            </td>
                                            <td className="text-right">
                                                {row.expense_cents === null || row.expense_cents === 0 ? '—' : cents(row.expense_cents)}
                                            </td>
                                            <td
                                                data-testid="ea-e1-saldo"
                                                className={row.saldo_cents < 0
                                                    ? 'text-right font-semibold text-rose-700'
                                                    : row.saldo_cents > 0
                                                        ? 'text-right font-semibold text-emerald-700'
                                                        : 'text-right font-semibold'}
                                            >
                                                {row.saldo_cents > 0 ? `+${cents(row.saldo_cents)}` : cents(row.saldo_cents)}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                {Object.values(data.vat?.kennzahlen ?? {}).some((value) => value !== null) && (
                    <>
                        <div className="divider my-4"/>

                        <h3 className="font-semibold"><Trans>USt-Kennzahlen</Trans></h3>
                        <div className="overflow-x-auto mt-2">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Kennzahl</Trans></th>
                                        <th className="text-right"><Trans>Betrag</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {Object.entries(data.vat?.kennzahlen ?? {})
                                        .filter(([, value]) => value !== null)
                                        .map(([code, value]) => (
                                            <tr key={code}>
                                                <td className="font-mono">{code}</td>
                                                <td className="text-right">{cents(value as number)}</td>
                                            </tr>
                                        ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

            </div>
        </div>
    );
}

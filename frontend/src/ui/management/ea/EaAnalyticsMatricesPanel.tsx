import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {zodResolver} from '@hookform/resolvers/zod';
import {useId, useState} from 'react';
import {useForm} from 'react-hook-form';
import {z} from 'zod';
import {
    createOpeningBalancesSchema,
    formatGermanEuroInput,
    parseGermanEuroCents,
    saveEaPaymentOpeningBalances,
    type EaMonthlyCheck,
    type EaPaymentFlowMonth,
    type EaPaymentFlowReconciliation,
    type EaPaymentFlowRow,
    type EaTypeMatrixExtended,
} from '../../../logic/eaPaymentBalancesApi';
import {formatEuro} from '../../../logic/formatCurrency';
import {usePermissions} from '../../../logic/usePermissions';
import {
    EUR_MONTHS as MONTHS,
    useEaExpenseTypeAnalytics,
    useEaIncomeTypeAnalytics,
    useEaPaymentReconciliation,
    type EaTypeMatrix,
    type EaTypeMatrixRow,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);
const money = (value: number | null | undefined): string => value === null || value === undefined ? '—' : cents(value);

// Die ODS-Matrix rundet den Prozentanteil auf eine Stelle. Dieser Helfer ist
// bewusst lokal: er ist ein Anteil in 0–100 % (kein Basis-Punkte-Wert aus der
// Preisdomäne, für die `formatPercent` zuständig ist).
const SHARE_FORMATTER = new Intl.NumberFormat('de-DE', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
});
// AW-16: a share of an empty total is not 0 % (and the footer is not a
// hard-wired 100,0 %) — there is no basis, so the cell stays empty ('—').
const share = (part: number, total: number): string => total === 0
    ? '—'
    : `${SHARE_FORMATTER.format((part / total) * 100)} %`;

const isRestRow = (row: EaPaymentFlowRow): boolean => row.method.trim().toLowerCase() === 'ohne zahlart';
const isFrType = (type: string): boolean => /fr|fahrt|reise|kilometergeld/i.test(type);

function paymentRows(data: EaPaymentFlowReconciliation): EaPaymentFlowRow[] {
    const rows = [...data.methods];
    const rest = data.unassigned ?? data.rest;
    if (rest && !rows.some(isRestRow)) rows.push(rest);
    return rows;
}

/** Status inklusive E/A-Fehler und Δ kommt aus der API, nicht aus dem Browser. */
function flowStatus(row: {status?: string | null}): string {
    const status = row.status?.trim() ?? '';
    return status === '' ? '—' : status;
}

/** #190: getrennte monatliche Abweichungen der Einnahmen- und Ausgabenseite. */
function flowDeltas(month: EaPaymentFlowMonth | undefined): string {
    if (month?.income_delta_cents === null && month?.expense_delta_cents === null) return '';
    if (month?.income_delta_cents === undefined && month?.expense_delta_cents === undefined) return '';
    const incomeDelta = money(month.income_delta_cents);
    const expenseDelta = money(month.expense_delta_cents);
    return t`ΔE ${incomeDelta} · ΔA ${expenseDelta}`;
}

function monthCheckLabel(check: EaMonthlyCheck | undefined): string {
    if (!check) return '—';
    if (check.status && check.status.trim() !== '') return check.status;
    if (check.match === true) return '✓';
    if (check.match === false) {
        if (check.delta_cents === null || check.delta_cents === undefined) return t`Fehler`;
        const deltaText = cents(check.delta_cents);
        return t`Fehler (Δ ${deltaText})`;
    }
    return '—';
}

interface TypeMatrixTableProps {
    heading: React.ReactNode;
    matrix?: EaTypeMatrix;
    isLoading: boolean;
    error: unknown;
    onRetry: () => void;
}

function TypeMatrixTable({heading, matrix, isLoading, error, onRetry}: TypeMatrixTableProps) {
    const headingId = useId();

    if (isLoading) {
        return (
            <div className="mt-6" role="status">
                <h3 id={headingId} className="font-semibold">{heading}</h3>
                <span className="loading loading-spinner loading-sm mt-2" aria-hidden="true"/>
            </div>
        );
    }

    if (error || !matrix) {
        return (
            <div className="mt-6" role="alert">
                <h3 id={headingId} className="font-semibold">{heading}</h3>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Diese Auswertung konnte nicht geladen werden.</Trans>
                </p>
                <button type="button" className="btn btn-outline btn-sm mt-2" onClick={onRetry}>
                    <Trans>Erneut laden</Trans>
                </button>
            </div>
        );
    }

    const extended = matrix as EaTypeMatrixExtended;
    const checks = extended.month_checks ?? extended.monthly_checks ?? [];
    const checksByMonth = new Map(checks.map((check) => [check.month, check]));
    const withSources = matrix.kind === 'expense';
    // Anteil-0-Arten und die FR-Zeile kommen aus der API; FR kann als eigener
    // `types`-Eintrag oder als gesondertes `fr_row` geliefert werden.
    const hasFrRow = matrix.types.some((row) => isFrType(row.type));
    const rows: EaTypeMatrixRow[] = extended.fr_row && !hasFrRow
        ? [...matrix.types, extended.fr_row]
        : matrix.types;
    const deltaText = cents(matrix.delta_cents);

    return (
        <div className="mt-6">
            <h3 id={headingId} className="font-semibold">{heading}</h3>
            {rows.length === 0 ? (
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Noch keine Buchungen für diese Auswertung vorhanden.</Trans>
                </p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="table table-sm" aria-labelledby={headingId}>
                        <thead>
                            <tr>
                                <th scope="col" className="sticky left-0 z-10 bg-base-100"><Trans>Art</Trans></th>
                                {MONTHS.map((month) => <th key={month} scope="col" className="text-right">{month.slice(0, 3)}</th>)}
                                <th scope="col" className="text-right"><Trans>Summe</Trans></th>
                                <th scope="col" className="text-right"><Trans>Anteil an der Summe</Trans></th>
                                {withSources && <th scope="col" className="text-right"><Trans>Herkunft A/AV/WEB/FR</Trans></th>}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <tr key={row.type}>
                                    <td className="sticky left-0 z-10 bg-base-100">{row.type}</td>
                                    {MONTHS.map((_, index) => (
                                        <td key={index} className="text-right">{cents(row.months[String(index + 1)] ?? 0)}</td>
                                    ))}
                                    <td className="text-right font-semibold">{cents(row.total_cents)}</td>
                                    <td className="text-right">{share(row.total_cents, matrix.total_cents)}</td>
                                    {withSources && (
                                        <td className="text-right">
                                            {row.sources
                                                ? `A ${cents(row.sources.A)} · AV ${cents(row.sources.AV)} · WEB ${cents(row.sources.WEB)} · FR ${cents(row.sources.FR)}`
                                                : '—'}
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="font-semibold">
                                <td className="sticky left-0 z-10 bg-base-100"><Trans>Summe</Trans></td>
                                {MONTHS.map((_, index) => (
                                    <td key={index} className="text-right">{cents(matrix.month_totals[String(index + 1)] ?? 0)}</td>
                                ))}
                                <td className="text-right">{cents(matrix.total_cents)}</td>
                                <td className="text-right">{share(matrix.total_cents, matrix.total_cents)}</td>
                                {withSources && <td/>}
                            </tr>
                            {checks.length > 0 && (
                                <tr>
                                    <th scope="row" className="sticky left-0 z-10 bg-base-100"><Trans>Abgleich je Monat</Trans></th>
                                    {MONTHS.map((_, index) => (
                                        <td key={index} className="text-right">{monthCheckLabel(checksByMonth.get(index + 1))}</td>
                                    ))}
                                    <td colSpan={withSources ? 3 : 2}/>
                                </tr>
                            )}
                        </tfoot>
                    </table>
                </div>
            )}
            <p className={`text-sm mt-2 ${matrix.match ? 'text-success-strong' : 'text-error-strong'}`} role="status">
                {matrix.match
                    ? t`✓✓ Abgleich mit dem Journal: kein Unterschied.`
                    : t`Δ Abweichung zum Journal: ${deltaText}.`}
            </p>
        </div>
    );
}

type OpeningBalancesFormValues = z.infer<ReturnType<typeof createOpeningBalancesSchema>>;

interface PaymentTableProps {
    data: EaPaymentFlowReconciliation;
}

function PaymentTable({data}: PaymentTableProps) {
    // #168: `PUT /ea/settings/payment-opening-balances` ist super_admin-exklusiv.
    // Ohne das Gate war das Formular für jede EA-Rolle bedienbar und der Server
    // antwortete erst beim Speichern mit 403 — derselbe Symptomfall wie bei den
    // EAR-Einstellungen.
    const {isSuperAdmin} = usePermissions();
    const rows = paymentRows(data);
    const editableRows = rows.filter((row) => !isRestRow(row));
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const {register, handleSubmit, reset, formState: {errors, isValid, isDirty}} = useForm<OpeningBalancesFormValues>({
        resolver: zodResolver(createOpeningBalancesSchema()),
        defaultValues: {
            openings: editableRows.map((row) => ({
                method: row.method,
                value: formatGermanEuroInput(row.opening_balance_cents),
            })),
        },
        // `onChange` keeps `isValid` live for the disabled save button.
        mode: 'onChange',
    });

    const submit = async (values: OpeningBalancesFormValues) => {
        if (!isSuperAdmin) return;
        const balances: Record<string, number | null> = {};
        for (const entry of values.openings) {
            balances[entry.method] = parseGermanEuroCents(entry.value);
        }

        setSaving(true);
        try {
            await saveEaPaymentOpeningBalances(balances);
            reset(values);
            setSaved(true);
            setSaveError(null);
        } catch {
            setSaved(false);
            setSaveError(t`Die Startsaldi konnten nicht gespeichert werden.`);
        } finally {
            setSaving(false);
        }
    };

    const fieldIndexByMethod = new Map(editableRows.map((row, index) => [row.method, index]));

    return (
        <form onSubmit={handleSubmit(submit)}>
            <div className="overflow-x-auto">
                <table className="table table-sm">
                    <caption className="sr-only">
                        <Trans>Zahlungsabgleich je Zahlungsart</Trans>
                    </caption>
                    <thead>
                        <tr>
                            <th scope="col" rowSpan={2} className="sticky left-0 z-10 bg-base-100"><Trans>Zahlungsart</Trans></th>
                            <th scope="col" rowSpan={2} className="text-right"><Trans>Startsaldo</Trans></th>
                            {MONTHS.map((month) => <th key={month} scope="col" className="text-center">{month.slice(0, 3)}</th>)}
                            <th scope="col" rowSpan={2} className="text-right"><Trans>SOLL E/A</Trans></th>
                            <th scope="col" rowSpan={2} className="text-right"><Trans>Korrektur</Trans></th>
                            <th scope="col" rowSpan={2} className="text-right"><Trans>Endsaldo</Trans></th>
                            <th scope="col" rowSpan={2} className="text-right"><Trans>Abgleich</Trans></th>
                        </tr>
                        <tr>
                            {MONTHS.map((month) => (
                                <th key={month} scope="col" className="text-center text-xs opacity-70"><Trans>Z / A · SE / SA / K</Trans></th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, rowIndex) => {
                            const method = row.method;
                            const fieldIndex = fieldIndexByMethod.get(method);
                            const error = fieldIndex === undefined
                                ? undefined
                                : errors.openings?.[fieldIndex]?.value?.message;
                            const incomeSollTotal = money(row.soll_income_cents);
                            const expenseSollTotal = money(row.soll_expense_cents);
                            return (
                                <tr key={`${row.method}-${rowIndex}`}>
                                    <td className="sticky left-0 z-10 bg-base-100">{row.method}</td>
                                    <td className="text-right">
                                        {fieldIndex === undefined ? (
                                            money(row.opening_balance_cents)
                                        ) : (
                                            <div className="form-control items-end">
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    aria-label={t`Startsaldo ${method}`}
                                                    disabled={!isSuperAdmin}
                                                    className={error
                                                        ? 'input input-sm w-28 text-right input-error'
                                                        : 'input input-sm w-28 text-right'}
                                                    {...register(`openings.${fieldIndex}.value`)}
                                                />
                                                {error && (
                                                    <span className="validator-hint text-error-strong text-xs" role="alert">{error}</span>
                                                )}
                                            </div>
                                        )}
                                    </td>
                                    {MONTHS.map((_, monthIndex) => {
                                        const month = row.months.find((entry) => entry.month === monthIndex + 1);
                                        const status = month ? flowStatus(month) : '—';
                                        const incomeSoll = money(month?.soll_income_cents);
                                        const expenseSoll = money(month?.soll_expense_cents);
                                        const correction = money(month?.correction_cents);
                                        const deltas = flowDeltas(month);
                                        return (
                                            <td key={monthIndex} className="text-right align-top">
                                                <div>{money(month?.in_cents)}</div>
                                                <div className="opacity-70">{money(month?.out_cents)}</div>
                                                <div className="text-xs opacity-70">
                                                    {t`SE ${incomeSoll} · SA ${expenseSoll} · K ${correction}`}
                                                </div>
                                                {deltas !== '' && (
                                                    <div className="text-xs opacity-70">{deltas}</div>
                                                )}
                                                {status !== '—' && <div className="text-xs">{status}</div>}
                                            </td>
                                        );
                                    })}
                                    <td className="text-right">
                                        {t`SE ${incomeSollTotal} · SA ${expenseSollTotal}`}
                                    </td>
                                    <td className="text-right">{money(row.correction_cents)}</td>
                                    <td className="text-right font-semibold">{money(row.closing_balance_cents)}</td>
                                    <td className="text-right">{flowStatus(row)}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {!isSuperAdmin && (
                <p className="alert alert-info mt-2 text-sm" role="note" data-testid="ea-opening-balances-readonly">
                    <Trans>Nur Super-Admins können die Startsaldi ändern. Die gespeicherten Werte gelten weiterhin für die Auswertung.</Trans>
                </p>
            )}
            <div className="form-actions mt-4">
                <button type="submit" className="btn btn-sm"
                        disabled={!isSuperAdmin || !isValid || !isDirty || saving}>
                    <Trans>Startsaldi speichern</Trans>
                </button>
                {isSuperAdmin && !isValid && (
                    <span className="text-sm text-error-strong" role="status">
                        <Trans>Bitte prüfen Sie die eingegebenen Startsaldi.</Trans>
                    </span>
                )}
                {saveError && <span className="text-sm text-error-strong" role="alert">{saveError}</span>}
                {saved && !saveError && (
                    <span className="text-sm text-success-strong" role="status">
                        <Trans>Die Startsaldi wurden gespeichert.</Trans>
                    </span>
                )}
            </div>
        </form>
    );
}

interface Props {
    year: number;
}

export default function EaAnalyticsMatricesPanel({year}: Props) {
    const income = useEaIncomeTypeAnalytics(year);
    const expense = useEaExpenseTypeAnalytics(year);
    const payment = useEaPaymentReconciliation(year);

    const data = payment.data as EaPaymentFlowReconciliation | undefined;
    const rows = data ? paymentRows(data) : [];
    const balanceSignature = rows.map((row) => `${row.method}:${row.opening_balance_cents ?? 'null'}`).join('|');

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Auswertungsmatrizen (BE-ART / BA-ART / ZA)</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Einnahmen und Ausgaben je Art und Monat sowie der Saldoabgleich je Zahlungsart. Die Beträge stammen aus dem Journal und werden nicht im Browser nachgerechnet. BE-ART ist die Einnahmenmatrix nach Art, BA-ART die Ausgabenmatrix nach Art und ZA die Übersicht je Zahlungsart. In der BA-ART-Spalte „Herkunft“ bedeuten A Ausgabenjournal, AV Anlagenverzeichnis, WEB Wareneingang und FR Reisekosten. Die Zahlungsflüsse sind Bruttoflüsse.</Trans>
                </p>

                <TypeMatrixTable
                    heading={<Trans>Einnahmen nach Art (BE-ART)</Trans>}
                    matrix={income.data}
                    isLoading={income.isLoading}
                    error={income.error}
                    onRetry={() => void income.mutate()}
                />
                <TypeMatrixTable
                    heading={<Trans>Ausgaben nach Art (BA-ART)</Trans>}
                    matrix={expense.data}
                    isLoading={expense.isLoading}
                    error={expense.error}
                    onRetry={() => void expense.mutate()}
                />

                <div className="mt-6">
                    <h3 className="font-semibold"><Trans>Zahlungsart (ZA)</Trans></h3>
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Monatszelle: oben Zahlungseingänge (Z), darunter Zahlungsausgänge (A) und SE/SA/K = Soll-Einnahmen / Soll-Ausgaben / Korrektur; ΔE und ΔA sind die Abweichungen der Einnahmen- beziehungsweise Ausgabenseite zum Journal.</Trans>
                    </p>
                    {payment.isLoading ? (
                        <span className="loading loading-spinner loading-sm mt-2" aria-hidden="true"/>
                    ) : payment.error || !data ? (
                        <div role="alert">
                            <p className="text-sm opacity-70 mt-1">
                                <Trans>Diese Auswertung konnte nicht geladen werden.</Trans>
                            </p>
                            <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => void payment.mutate()}>
                                <Trans>Erneut laden</Trans>
                            </button>
                        </div>
                    ) : rows.length === 0 ? (
                        <p className="text-sm opacity-70 mt-1">
                            <Trans>Noch keine Zahlungsflüsse vorhanden.</Trans>
                        </p>
                    ) : (
                        <PaymentTable key={balanceSignature} data={data}/>
                    )}
                </div>
            </div>
        </div>
    );
}

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useState} from 'react';
import {useAdminPayouts, formatPayoutMonthYear} from '../../logic/usePayouts';
import {parseGermanEuroCents} from '../../logic/eaPaymentBalancesApi';
import {formatMoney} from '../../logic/utils';
import {useUI} from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';

export default function ManagementPayoutsView() {
    const {data, isLoading, error, mutate, calculateMonth, updateStatus} = useAdminPayouts();
    const {showToast, confirm} = useUI();
    // PJ-16: the raw text stays untouched while typing — parsing and
    // validation happen once, on submit, instead of snapping an emptied
    // field back to January / the current year mid-edit.
    const [month, setMonth] = useState(String(new Date().getMonth() + 1));
    const [year, setYear] = useState(String(new Date().getFullYear()));
    const [netPool, setNetPool] = useState('');
    const [isCalculating, setIsCalculating] = useState(false);
    const [pendingStatusId, setPendingStatusId] = useState<string | null>(null);

    if (isLoading) return <div className="p-10 flex justify-center" role="status"><span className="flex flex-col items-center gap-3"><span
        className="loading loading-spinner loading-lg"></span><span><Trans>Abrechnungen werden geladen …</Trans></span></span></div>;
    if (!data || error) return <div className="p-10"><ErrorMessage message={t`Fehler beim Laden der Payouts.`} onRetry={() => void mutate()}/></div>;

    const handleCalculate = async (e: React.FormEvent) => {
        e.preventDefault();
        const parsedMonth = parseInt(month, 10);
        const parsedYear = parseInt(year, 10);
        if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12 || !Number.isInteger(parsedYear) || !/^\d{4}$/.test(year.trim())) {
            showToast('error', t`Bitte Monat (1–12) und ein vierstelliges Jahr angeben.`);
            return;
        }
        const cents = parseGermanEuroCents(netPool);
        if (cents === null || cents < 0) {
            showToast('error', t`Bitte einen Betrag in Euro angeben, z. B. 1.234,56.`);
            return;
        }
        const formattedPayout = formatMoney(cents);
        const periodLabel = formatPayoutMonthYear(parsedMonth, parsedYear);
        if (!(await confirm({
            title: t`Abrechnungslauf starten?`,
            message: t`Möchtest du den Pool für ${periodLabel} wirklich mit ${formattedPayout} berechnen? Bestehende (nicht ausbezahlte) Statements für dieses Monat werden überschrieben.`,
            confirmText: t`Berechnen`
        }))) return;

        setIsCalculating(true);
        try {
            await calculateMonth(parsedMonth, parsedYear, cents);
            showToast('success', t`Abrechnung erfolgreich durchgeführt!`);
        } catch (error: unknown) {
            showToast('error', error instanceof Error ? error.message : t`Fehler bei der Berechnung`);
        }
        setIsCalculating(false);
    };

    const handleApprove = async (id: string) => {
        setPendingStatusId(id);
        try {
            await updateStatus(id, 'approve');
        } catch (error: unknown) {
            showToast('error', error instanceof Error ? error.message : t`Fehler beim Freigeben`);
        } finally {
            setPendingStatusId(null);
        }
    };

    const handlePay = async (stmt: {id: string; sequence_number: string; total_payable_cents: number; user?: {name?: string; email?: string}}) => {
        const payee = stmt.user?.name || stmt.user?.email || t`Unbekannt`;
        const sequenceNumber = stmt.sequence_number;
        const formattedPayout = formatMoney(stmt.total_payable_cents);
        if (!(await confirm({
            title: t`Als bezahlt markieren?`,
            message: t`Soll die Auszahlung an ${payee} für Beleg ${sequenceNumber} über ${formattedPayout} wirklich als bezahlt markiert werden? Dieser Schritt kann nicht rückgängig gemacht werden.`,
            confirmText: t`Als bezahlt markieren`,
            confirmColor: 'warning'
        }))) return;

        setPendingStatusId(stmt.id);
        try {
            await updateStatus(stmt.id, 'pay');
        } catch (error: unknown) {
            showToast('error', error instanceof Error ? error.message : t`Fehler beim Bezahlen`);
        } finally {
            setPendingStatusId(null);
        }
    };

    // PJ-13: the table and its mobile card render the same actions and the
    // same correction lines, so both live in one place.
    const renderActions = (stmt: {id: string; status: string; sequence_number: string; total_payable_cents: number; user?: {name?: string; email?: string}}) => (
        <div className="flex flex-col gap-1 items-start">
            {statusBadge(stmt.status)}
            {stmt.status === 'pending' && (
                <button disabled={pendingStatusId === stmt.id} onClick={() => void handleApprove(stmt.id)}
                        className="btn btn-sm btn-outline mt-1 min-h-11">{pendingStatusId === stmt.id ? <span className="loading loading-spinner loading-xs"></span> : <Trans>Freigeben</Trans>}</button>
            )}
            {stmt.status === 'approved' && (
                <button disabled={pendingStatusId === stmt.id} onClick={() => void handlePay(stmt)}
                        className="btn btn-sm btn-success text-white mt-1 min-h-11">{pendingStatusId === stmt.id ? <span className="loading loading-spinner loading-xs"></span> : <Trans>Als Bezahlt markieren</Trans>}</button>
            )}
        </div>
    );

    const renderCorrections = (stmt: {corrections: {id: string; order_reference: string; closed_month: number; closed_year: number; amount_cents: number}[]}) => (
        stmt.corrections.length > 0 && (
            <ul className="list mt-1 text-xs">
                {stmt.corrections.map(correction => (
                    <li className="list-row gap-2 px-0 py-1" key={correction.id}>
                        <span>
                            <Trans>Korrektur Bestellung</Trans> {correction.order_reference}<br/>
                            <span className="opacity-70"><Trans>Geschlossener Monat:</Trans> {formatPayoutMonthYear(correction.closed_month, correction.closed_year)}</span>
                        </span>
                        <span>{formatMoney(correction.amount_cents)}</span>
                    </li>
                ))}
            </ul>
        )
    );

    const statusBadge = (status: string) => {
        const rolloverThreshold = formatMoney(5000);
        switch (status) {
            case 'pending':
                return <span className="badge badge-warning badge-sm"><Trans>Wartet auf Freigabe</Trans></span>;
            case 'rollover':
                return <span className="badge badge-ghost badge-sm"><Trans>&lt; {rolloverThreshold} (Übertrag ins nächste Monat)</Trans></span>;
            case 'approved':
                return <span className="badge badge-info badge-sm"><Trans>Freigegeben</Trans></span>;
            case 'paid':
                return <span className="badge badge-success badge-sm text-white"><Trans>Ausbezahlt</Trans></span>;
            default:
                return <span className="badge badge-ghost badge-sm">{status}</span>;
        }
    };

    return (
        <div className="p-6 md:p-10 max-w-7xl mx-auto w-full">
            <h1 className="text-4xl font-bold mb-2"><Trans>Abrechnungen (Payouts)</Trans></h1>
            <p className="opacity-70 mb-8"><Trans>Verwalte Flatrate-Pools und Fotografen-Auszahlungen.</Trans></p>

            <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm mb-8">
                <h2 className="font-bold text-xl mb-4"><Trans>Neuen Abrechnungslauf starten</Trans></h2>
                <form onSubmit={handleCalculate} className="flex flex-col md:flex-row items-end gap-4">
                    <div className="form-control w-full md:w-32">
                        <label htmlFor="payout-month" className="label"><span className="label-text font-bold"><Trans>Monat</Trans></span></label>
                        <input id="payout-month" type="number" inputMode="numeric" min="1" max="12" value={month}
                               onChange={e => setMonth(e.target.value)}
                               className="input input-bordered" required/>
                    </div>
                    <div className="form-control w-full md:w-32">
                        <label htmlFor="payout-year" className="label"><span className="label-text font-bold"><Trans>Jahr</Trans></span></label>
                        <input id="payout-year" type="number" inputMode="numeric" min="2024" value={year} onChange={e => setYear(e.target.value)} className="input input-bordered" required/>
                    </div>
                    <div className="form-control w-full md:w-48">
                        <label htmlFor="payout-net-pool" className="label">
                            <span className="label-text font-bold"><Trans>Flatrate</Trans></span>
                        </label>
                        <div className="join w-full">
                            <input id="payout-net-pool" type="text" inputMode="decimal" value={netPool} onChange={e => setNetPool(e.target.value)}
                                    placeholder={t`z.B. 2.500,00`} className="input input-bordered join-item w-full font-mono" required/>
                            <span className="btn btn-disabled join-item px-3 text-sm no-animation">€</span>
                        </div>
                    </div>
                    <button type="submit" disabled={isCalculating}
                            className="btn btn-primary h-10 px-8 w-full md:w-auto">
                        {isCalculating ? <span className="loading loading-spinner"></span> : <Trans>Berechnen</Trans>}
                    </button>
                </form>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
                <div className="xl:col-span-1">
                    <h2 className="font-bold text-xl mb-4"><Trans>Flatrate-Pools</Trans></h2>
                    <div className="flex flex-col gap-4">
                        {data.pools.map(pool => (
                            <div key={pool.id} className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                                <div className="font-bold text-lg mb-2">{formatPayoutMonthYear(pool.month, pool.year)}</div>
                                <div className="grid grid-cols-2 gap-2 text-sm">
                                    <div className="opacity-70"><Trans>Pool:</Trans></div>
                                    <div className="font-mono text-right">{formatMoney(pool.net_pool_cents)}</div>
                                    <div className="opacity-70"><Trans>Unique DLs:</Trans></div>
                                    <div className="font-mono text-right">{pool.total_unique_downloads}</div>
                                    <div className="opacity-70"><Trans>Shares gesamt:</Trans></div>
                                    <div className="font-mono text-right">{pool.total_shares}</div>
                                    <div className="opacity-70 font-bold border-t border-base-300 pt-1 mt-1"><Trans>Wert pro
                                        Share:</Trans>
                                    </div>
                                    <div
                                        className="font-mono text-right text-primary font-bold border-t border-base-300 pt-1 mt-1">{formatMoney(pool.value_per_share_cents)}</div>
                                </div>
                            </div>
                        ))}
                        {data.pools.length === 0 &&
                            <div className="opacity-50 text-sm"><Trans>Noch keine Pools berechnet.</Trans></div>}
                    </div>
                </div>

                <div className="xl:col-span-2">
                    <h2 className="font-bold text-xl mb-4"><Trans>Fotografen Statements</Trans></h2>
                    <div className="hidden md:block overflow-x-auto bg-base-100 rounded-box border border-base-300 shadow-sm" data-testid="payout-statements-table">
                        <table className="table table-zebra w-full table-sm">
                            <thead>
                            <tr>
                                <th><Trans>Zeitraum</Trans></th>
                                <th><Trans>Fotograf</Trans></th>
                                <th><Trans>Shares / Info</Trans></th>
                                <th className="text-right"><Trans>Auszahlung</Trans></th>
                                <th><Trans>Status / Aktion</Trans></th>
                            </tr>
                            </thead>
                            <tbody>
                            {data.statements.map(stmt => {
                                const sharesEarned = stmt.total_shares_earned;
                                const rolledOverAmount = formatMoney(stmt.rolled_over_amount_cents);
                                return (
                                <tr key={stmt.id}>
                                    <td className="whitespace-nowrap font-mono">{formatPayoutMonthYear(stmt.month, stmt.year)}</td>
                                    <td>
                                        <div className="font-bold">{stmt.user?.name || t`Unbekannt`}</div>
                                        <div className="text-sm opacity-70">{stmt.sequence_number}</div>
                                    </td>
                                    <td className="text-sm font-mono">
                                        <Trans>{sharesEarned} Shares</Trans><br/>
                                        <span
                                            className="opacity-50"><Trans>Übertrag: {rolledOverAmount}</Trans></span>
                                        {renderCorrections(stmt)}
                                    </td>
                                    <td className="text-right font-mono font-bold text-base text-primary">
                                        {formatMoney(stmt.total_payable_cents)}
                                    </td>
                                    <td>
                                        {renderActions(stmt)}
                                    </td>
                                </tr>
                                );
                            })}
                            {data.statements.length === 0 && <tr>
                                <td colSpan={5} className="text-center py-6 opacity-50"><Trans>Keine Statements vorhanden.</Trans></td>
                            </tr>}
                            </tbody>
                        </table>
                    </div>

                    {/* PJ-13: below md the five columns become cards — period,
                        total and status first, the composition and the actions
                        below. */}
                    <div className="md:hidden flex flex-col gap-4" data-testid="payout-statements-cards">
                        {data.statements.map(stmt => (
                            <div key={stmt.id} className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <div className="font-mono font-bold">{formatPayoutMonthYear(stmt.month, stmt.year)}</div>
                                        <div className="text-sm">{stmt.user?.name || t`Unbekannt`}</div>
                                        <div className="text-xs opacity-70 font-mono">{stmt.sequence_number}</div>
                                    </div>
                                    <div className="text-right font-mono font-bold text-lg text-primary">
                                        {formatMoney(stmt.total_payable_cents)}
                                    </div>
                                </div>
                                <dl className="text-sm mt-3 space-y-1">
                                    <div className="flex justify-between gap-4">
                                        <dt className="opacity-70"><Trans>Shares</Trans></dt>
                                        <dd className="font-mono">{stmt.total_shares_earned}</dd>
                                    </div>
                                    <div className="flex justify-between gap-4">
                                        <dt className="opacity-70"><Trans>Übertrag</Trans></dt>
                                        <dd className="font-mono">{formatMoney(stmt.rolled_over_amount_cents)}</dd>
                                    </div>
                                </dl>
                                {renderCorrections(stmt)}
                                <div className="mt-3">{renderActions(stmt)}</div>
                            </div>
                        ))}
                        {data.statements.length === 0 && (
                            <div className="text-center py-6 opacity-50"><Trans>Keine Statements vorhanden.</Trans></div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

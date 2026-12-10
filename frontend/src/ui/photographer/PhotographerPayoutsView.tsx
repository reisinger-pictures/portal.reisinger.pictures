import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMyPayouts, formatPayoutMonthYear } from '../../logic/usePayouts';
import { formatMoney } from '../../logic/utils';
import { useBrand } from '../../logic/useBrand';
import ErrorMessage from '../components/ErrorMessage';

export default function PhotographerPayoutsView() {
    const { statements, isLoading, error, mutate } = useMyPayouts();
    const { config } = useBrand();
    // PJ-11: the approved state asks the photographer to write an invoice. The
    // portal has no invoice upload, so the hint names the amount, the receipt
    // number and the configured contact address instead of pointing nowhere.
    const contactAddress = config?.from_address ?? null;

    if (isLoading) return <div className="flex h-full items-center justify-center" role="status"><span className="flex flex-col items-center gap-3"><span className="loading loading-spinner loading-lg"></span><span><Trans>Abrechnungen werden geladen …</Trans></span></span></div>;
    if (!statements || error) return <div className="p-8"><ErrorMessage message={t`Fehler beim Laden der Abrechnungen.`} onRetry={() => void mutate()} /></div>;

    const statusBadge = (status: string) => {
        const rolloverThreshold = formatMoney(5000);
        switch(status) {
            case 'pending': return <span className="badge badge-warning badge-sm"><Trans>In Prüfung</Trans></span>;
            case 'rollover': return <span className="badge badge-ghost badge-sm"><Trans>&lt; {rolloverThreshold} (Übertrag ins nächste Monat)</Trans></span>;
            case 'approved': return <span className="badge badge-info badge-sm"><Trans>Gutschrift erstellt (Bitte Rechnung legen)</Trans></span>;
            case 'paid': return <span className="badge badge-success badge-sm text-white"><Trans>Ausbezahlt</Trans></span>;
            default: return <span className="badge badge-ghost badge-sm">{status}</span>;
        }
    };

    const renderCorrections = (stmt: typeof statements[number]) => stmt.corrections.length > 0 && (
        <ul className="list text-left text-xs">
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
    );

    // PJ-11: the only state that expects an action from the photographer gets
    // the action spelled out. The text stays truthful to the code: there is no
    // in-app invoice submission, so it names the address to send it to.
    const renderNextStep = (stmt: typeof statements[number]) => {
        if (stmt.status !== 'approved') return null;
        // Lingui extracts `${variable}` only, so each value is named first.
        const amount = formatMoney(stmt.total_payable_cents);
        const sequenceNumber = stmt.sequence_number;
        const address = contactAddress ?? 'die im Impressum genannte Adresse';
        return (
            <p className="text-sm mt-2" data-testid="payout-invoice-hint">
                <Trans>Nächster Schritt: Rechnung über {amount} mit der Belegnummer {sequenceNumber} legen und an {address} senden.</Trans>
            </p>
        );
    };

    return (
        <div className="container mx-auto p-4 md:p-8 max-w-5xl">
            <h1 className="text-3xl font-bold mb-2 flex items-center gap-2">
                <span className="iconify mdi--cash-multiple text-primary"></span> <Trans>Meine Abrechnungen</Trans>
            </h1>
            <p className="opacity-70 mb-8"><Trans>Übersicht deiner monatlichen Einnahmen durch Flatrate-Anteile und Aufpreise.</Trans></p>

            {/* PJ-13: the five-column table needs a phone to scroll sideways, so
                below md each statement is a card: period, total and status
                first, the composition and corrections below. */}
            <div className="hidden md:block overflow-x-auto bg-base-100 rounded-box border border-base-300 shadow-sm" data-testid="my-payouts-table">
                <table className="table table-zebra w-full">
                    <thead>
                        <tr>
                            <th><Trans>Zeitraum</Trans></th>
                            <th><Trans>Belegnummer</Trans></th>
                            <th className="text-right"><Trans>Zusammensetzung</Trans></th>
                            <th className="text-right"><Trans>Gesamt (Auszahlung)</Trans></th>
                            <th><Trans>Status</Trans></th>
                        </tr>
                    </thead>
                    <tbody>
                        {statements.map(stmt => (
                            <tr key={stmt.id}>
                                <td className="whitespace-nowrap font-bold">{formatPayoutMonthYear(stmt.month, stmt.year)}</td>
                                <td className="font-mono text-sm opacity-80">{stmt.sequence_number}</td>
                                <td className="text-right text-sm font-mono opacity-80">
                                    <Trans>Pool:</Trans> {formatMoney(stmt.pool_earnings_cents)}<br/>
                                    <Trans>Delta (Aufpreis):</Trans> {formatMoney(stmt.delta_surcharge_earnings_cents)}<br/>
                                    {renderCorrections(stmt)}
                                    <span className="opacity-50"><Trans>Übertrag:</Trans> {formatMoney(stmt.rolled_over_amount_cents)}</span>
                                </td>
                                <td className="text-right font-mono font-bold text-lg text-primary">
                                    {formatMoney(stmt.total_payable_cents)}
                                </td>
                                <td>
                                    {statusBadge(stmt.status)}
                                    {renderNextStep(stmt)}
                                </td>
                            </tr>
                        ))}
                        {statements.length === 0 && <tr><td colSpan={5} className="text-center py-10 opacity-50"><Trans>Du hast bisher noch keine Abrechnungen erhalten.</Trans></td></tr>}
                    </tbody>
                </table>
            </div>

            <div className="md:hidden flex flex-col gap-4" data-testid="my-payouts-cards">
                {statements.map(stmt => (
                    <div key={stmt.id} className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <div className="font-bold">{formatPayoutMonthYear(stmt.month, stmt.year)}</div>
                                <div className="text-xs font-mono opacity-70">{stmt.sequence_number}</div>
                            </div>
                            <div className="text-right font-mono font-bold text-lg text-primary">
                                {formatMoney(stmt.total_payable_cents)}
                            </div>
                        </div>
                        <div className="mt-2">{statusBadge(stmt.status)}</div>
                        <dl className="text-sm mt-3 space-y-1 font-mono">
                            <div className="flex justify-between gap-4">
                                <dt className="opacity-70 font-sans"><Trans>Pool:</Trans></dt>
                                <dd>{formatMoney(stmt.pool_earnings_cents)}</dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="opacity-70 font-sans"><Trans>Delta (Aufpreis):</Trans></dt>
                                <dd>{formatMoney(stmt.delta_surcharge_earnings_cents)}</dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="opacity-70 font-sans"><Trans>Übertrag:</Trans></dt>
                                <dd>{formatMoney(stmt.rolled_over_amount_cents)}</dd>
                            </div>
                        </dl>
                        {renderCorrections(stmt)}
                        {renderNextStep(stmt)}
                    </div>
                ))}
                {statements.length === 0 && (
                    <div className="text-center py-10 opacity-50"><Trans>Du hast bisher noch keine Abrechnungen erhalten.</Trans></div>
                )}
            </div>
        </div>
    );
}

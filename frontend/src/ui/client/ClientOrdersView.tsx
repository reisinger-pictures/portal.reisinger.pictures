import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useBillingDetails } from '../../logic/useLicenseTerms';
import useSWR from 'swr';
import { fetcher } from '../../api';
import PageLayout from '../components/PageLayout';
import ErrorMessage from '../components/ErrorMessage';
import { Order, OrderItem } from '../../api';
import { formatMoney } from '../../logic/utils';

// KK-13: status and tier codes are internal enums — customers see the same
// German words the delivery views use, never the raw stored token.
function blockedStatusLabel(status: string): string {
    switch (status) {
        case 'disputed': return t`bestritten`;
        case 'refunded': return t`erstattet`;
        case 'cancelled': return t`storniert`;
        default: return status;
    }
}

function tierLabel(tier: string | null | undefined): string {
    switch (tier) {
        case 'web': return t`Web & Social`;
        case 'print': return t`Print (A4)`;
        case 'original': return t`Original`;
        default: return tier ?? '';
    }
}

export default function ClientOrdersView() {
    const { data: orders, error, isLoading } = useSWR<Order[]>('/api/orders', fetcher);
    const { billingDetails } = useBillingDetails();

    if (isLoading) return <PageLayout currentView="orders"><div className="flex h-full items-center justify-center"><span className="loading loading-spinner loading-lg"></span></div></PageLayout>;
    if (error) return <PageLayout currentView="orders"><div className="p-8"><ErrorMessage message={t`Fehler beim Laden der Einkäufe.`} /></div></PageLayout>;

    return (
        <PageLayout currentView="orders">
            <div className="container mx-auto p-4 md:p-8 max-w-5xl">
                <h1 className="text-3xl font-bold mb-2 flex items-center gap-2">
                    <span className="iconify mdi--license text-primary"></span> <Trans>Meine Einkäufe & Lizenzen</Trans>
                </h1>
                <p className="opacity-70 mb-8"><Trans>Hier findest du alle deine lizenzierten Bilder und die dazugehörigen Rechnungen.</Trans></p>

                {(!orders || orders.length === 0) ? (
                    <div className="alert shadow-sm bg-base-100 border border-base-300">
                        <span className="iconify mdi--information text-xl"></span>
                        <span><Trans>Du hast bisher keine kostenpflichtigen Lizenzen erworben.</Trans></span>
                    </div>
                ) : (
                    <div className="space-y-6">
                        {orders.map(order => {
                            const snap = order.invoice_snapshot;
                            const date = snap?.created_at ? new Date(snap.created_at).toLocaleDateString('de-DE') : '';
                            const isQuote = order.is_quote_request;
                            const isPendingQuote = isQuote && order.status === 'pending';
                            const isBlocked = ['disputed', 'refunded', 'cancelled'].includes(order.status);
                            const isPendingPayment = order.status === 'pending_payment';
                            const orderStatus = order.status;
                            const blockedLabel = blockedStatusLabel(orderStatus);
                            return (
                                <div key={order.id} className="card bg-base-100 border border-base-300 shadow-sm overflow-hidden">
                                    <div className="bg-base-200/50 p-4 border-b border-base-300 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                                        <div>
                                            <h2 className="font-bold text-lg">{isQuote ? <Trans>Angebotsanfrage</Trans> : <Trans>Bestellung</Trans>} vom {date}</h2>
                                            <p className="text-sm opacity-70">{isQuote ? t`Anfrage` : t`Rechnung`}: {snap?.invoice_number}</p>
                                        </div>
                                        <div className="flex items-center gap-4 w-full sm:w-auto">
                                            <div className="text-right flex-1 sm:flex-none">
                                                <div className="font-mono font-bold text-lg text-primary">{isQuote ? <Trans>Unverbindliche Angebotsanfrage</Trans> : formatMoney(Number(snap?.total_gross))}</div>
                                                {isQuote && <div className="text-xs opacity-70"><Trans>Keine Zahlung fällig</Trans></div>}
                                            </div>
{isPendingQuote ? <span className="badge badge-warning font-bold p-3"><Trans>Angebot ausständig</Trans></span> : 
isBlocked ? <span className="badge badge-error font-bold p-3"><Trans>Zugriff gesperrt ({blockedLabel})</Trans></span> :
                                            <>
                                                {/* KK-10: real links (download attribute) instead of
                                                    window.open buttons — copyable, middle-clickable,
                                                    popup-blocker proof. Availability is stated, not
                                                    implied by a missing button. */}
                                                {orderStatus === 'paid' && (
                                                    <span className="badge badge-success font-bold p-3"><Trans>Bezahlt</Trans></span>
                                                )}
                                                {!isPendingPayment ? (
                                                    <a href={'/api/orders/' + order.id + '/download-zip'} download target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm min-h-11 min-w-11 shrink-0" title={t`Lizenzierte Bilder als ZIP herunterladen`}>
                                                        <span className="iconify mdi--zip-box"></span> <Trans>Bilder ZIP</Trans>
                                                    </a>
                                                ) : (
                                                    <span className="text-xs opacity-70 max-w-40"><Trans>Download nach Zahlungseingang verfügbar</Trans></span>
                                                )}
                                                <a href={'/api/orders/' + order.id + '/invoice'} download target="_blank" rel="noopener noreferrer" className="btn btn-outline btn-sm min-h-11 min-w-11 shrink-0" title={t`Rechnung als PDF herunterladen`}>
                                                    <span className="iconify mdi--file-pdf-box text-error"></span> <Trans>Beleg</Trans>
                                                </a>
                                            </>}
                                        </div>
                                    </div>
                                    {order.status === 'invoice_created' && (
                                        <div className="bg-warning/10 border-y border-warning/20 p-4 text-sm">
                                            <p className="font-bold mb-1 flex items-center gap-2"><span className="iconify mdi--bank text-warning"></span> <Trans>Zahlung ausständig (Kauf auf Rechnung)</Trans></p>
                                            <p className="opacity-80 mb-2"><Trans>Bitte überweise den Rechnungsbetrag zeitnah. Gib als Verwendungszweck die Belegnummer an.</Trans></p>
                                            <div className="font-mono text-sm opacity-90 bg-base-100 p-2 rounded inline-block shadow-sm">
                                                <div><Trans>Empfänger:</Trans> <strong>{billingDetails?.bank_holder}</strong></div>
                                                <div>IBAN: <strong>{billingDetails?.bank_iban}</strong></div>
                                                <div>BIC: <strong>{billingDetails?.bank_bic}</strong></div>
                                            </div>
                                        </div>
                                    )}
                                    <div className="p-0 overflow-x-auto">
                                        <table className="table table-sm w-full">
                                            <thead className="bg-base-100">
                                                <tr>
                                                    <th><Trans>Datei</Trans></th>
                                                    <th><Trans>Lizenz (Auflösung)</Trans></th>
                                                    <th className="text-right"><Trans>Preis</Trans></th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {(typeof snap?.customer_details === 'object' && snap?.customer_details?.items) ? snap?.customer_details?.items?.map((item: OrderItem, idx: number) => (
                                                    <tr key={idx}>
                                                        <td className="font-mono text-sm break-all">{item.filename}</td>
                                                        <td><span className="badge badge-ghost badge-sm whitespace-nowrap">{tierLabel(item.tier)}</span></td>
                                                        <td className="text-right font-mono text-sm">{formatMoney(Number(item.price))}{isQuote && <span className="text-xs opacity-60 block"><Trans>(nur zur Information)</Trans></span>}</td>
                                                    </tr>
                                                )) : null}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </PageLayout>
    );
}

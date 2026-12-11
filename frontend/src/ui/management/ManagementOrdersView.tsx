import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from 'react';
import useSWR from 'swr';
import { fetcher, apiMutate } from '../../api';
import { useUI } from '../components/UIContext';
import { Order, OrderItem } from '../../api';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../logic/eaPaymentBalancesApi';
import { useActionDraftPrefill } from '../../logic/useActionDraftPrefill';
import { useProjectsBoard } from '../../logic/useProjectsBoard';
import { formatMoney } from '../../logic/utils';
import WysiwygEditor from '../components/WysiwygEditor';
import ModalShell from '../components/ModalShell';



export default function ManagementOrdersView() {
    const { data: response, error, isLoading, mutate } = useSWR<{ data: Order[] } | Order[]>('/api/management/orders', fetcher);
    const orders = Array.isArray(response) ? response : response?.data;
    // PB-15: the board projects an order can link to. The hook is the
    // board's own scoped list, so only projects of this brand that the
    // actor may see are offered; the server re-checks the brand match.
    const { projects: boardProjects } = useProjectsBoard();
    const { showToast } = useUI();

    const [quoteOrder, setQuoteOrder] = useState<Order | null>(null);
    const [customPrice, setCustomPrice] = useState<string>('');
    const [quoteMessage, setQuoteMessage] = useState<string>('');
    const [rightsText, setRightsText] = useState<string>('');
    const [isGenerating, setIsGenerating] = useState(false);

    // `?draft=` opens this order view with the quote prefilled. A draft whose
    // action or order does not match is reported, never executed silently.
    const quotePrefill = useActionDraftPrefill('draft');
    const [appliedQuoteDraftId, setAppliedQuoteDraftId] = useState('');
    const completedQuoteDraftIdRef = useRef('');
    const draftOrderId = typeof quotePrefill.payload.order_id === 'string'
        ? quotePrefill.payload.order_id.trim()
        : '';
    const draftOrder = orders?.find(order => order.id === draftOrderId) ?? null;
    const quotePrefillActive = quotePrefill.draft?.action === 'quote' && draftOrder !== null;
    const quotePrefillNotice = quotePrefill.draft !== null && !quotePrefillActive
        ? t`Der Angebots-Entwurf gehört zu einer anderen Aktion oder einem unbekannten Auftrag. Es wurde nichts gesendet.`
        : '';
    const quotePrefillMessage = quotePrefill.error?.message ?? quotePrefillNotice;

    if (isLoading) return <div className="p-10 flex justify-center"><span className="loading loading-spinner loading-lg"></span></div>;
    if (error) return <div className="p-10 text-error"><Trans>Fehler beim Laden der Bestellungen.</Trans></div>;

    // The draft arrives after the first render. Applying it once keeps a human
    // edit in place and prevents a closed dialog from reopening on every render.
    if (quotePrefillActive && appliedQuoteDraftId !== quotePrefill.draft?.id) {
        setAppliedQuoteDraftId(quotePrefill.draft?.id ?? '');
        setQuoteOrder(draftOrder);
        const cents = quotePrefill.payload.custom_price_cents;
        setCustomPrice(
            typeof cents === 'number' && Number.isSafeInteger(cents) ? formatGermanEuroInput(cents) : '',
        );
        const message = quotePrefill.payload.body;
        setQuoteMessage(typeof message === 'string' ? message : '');
        const rights = quotePrefill.payload.rights_text;
        setRightsText(typeof rights === 'string' ? rights : '');
    }

    const closeQuoteModal = () => {
        setQuoteOrder(null);
        // Only a send reached from this draft may complete it. Closing without
        // sending keeps the draft untouched and says so.
        if (quotePrefillActive && completedQuoteDraftIdRef.current !== quotePrefill.draft?.id) {
            showToast('info', t`Der Entwurf wurde nicht ausgeführt.`);
        }
        quotePrefill.clearParam();
    };

    const handleStatusChange = async (id: string, newStatus: string) => {
        try {
            await apiMutate(`/api/management/orders/${id}/status`, 'PUT', { status: newStatus });
            showToast('success', t`Status aktualisiert`);
            mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
        }
    };

    const handleWorkflowProjectChange = async (id: string, value: string) => {
        try {
            await apiMutate(`/api/management/orders/${id}/workflow-project`, 'PUT', { workflow_project_id: value === '' ? null : value });
            showToast('success', t`Board-Projekt gespeichert`);
            mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
        }
    };

    const handleSendQuote = async () => {
        const priceCents = parseGermanEuroCents(customPrice);
        if (!quoteOrder || priceCents === null || priceCents < 1 || !quoteMessage) return;
        setIsGenerating(true);
        try {
            await apiMutate(`/api/management/orders/${quoteOrder.id}/send-quote`, 'POST', {
                custom_price: priceCents,
                message: quoteMessage,
                rights_text: rightsText || null,
            });
            showToast('success', t`Angebot per E-Mail gesendet!`);
            if (quotePrefillActive) {
                completedQuoteDraftIdRef.current = quotePrefill.draft?.id ?? '';
                await quotePrefill.completeDraft();
            }
            setQuoteOrder(null);
            mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Senden`);
        } finally {
            setIsGenerating(false);
        }
    };

    const statusLabels: Record<string, { label: string, color: string, textColor: string }> = {
        'pending': { label: t`Ausständig / Angebot`, color: 'badge-neutral', textColor: 'text-neutral' },
        'invoice_created': { label: t`Offen / Rechnung`, color: 'badge-warning', textColor: 'text-warning' },
        'paid': { label: t`Bezahlt`, color: 'badge-success text-white', textColor: 'text-success' },
        'overdue': { label: t`Überfällig`, color: 'badge-error text-white', textColor: 'text-error' },
        'cancelled': { label: t`Storniert`, color: 'badge-neutral', textColor: 'text-neutral' }
    };

    return (
        <div className="p-6 md:p-10 max-w-7xl mx-auto w-full relative">
            {quotePrefillMessage !== '' && (
                <div role="alert" className="alert alert-error mb-6" data-testid="quote-prefill-alert">
                    <span>{quotePrefillMessage}</span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={quotePrefill.clearParam}>
                        <Trans>Hinweis schließen</Trans>
                    </button>
                </div>
            )}
            <h1 className="text-4xl font-bold mb-8"><Trans>Bestellungen & Anfragen</Trans></h1>

            <div className="overflow-x-auto bg-base-100 rounded-box border border-base-300 shadow-sm">
                <table className="table table-zebra w-full">
                    <thead>
                        <tr>
                            <th><Trans>Datum</Trans></th>
                            <th><Trans>Beleg / Typ</Trans></th>
                            <th><Trans>Kunde</Trans></th>
                            <th><Trans>Betrag</Trans></th>
                            <th><Trans>Status / Aktion</Trans></th>
                        </tr>
                    </thead>
                    <tbody>
                        {orders?.map(order => (
                            <tr key={order.id}>
                                <td className="whitespace-nowrap text-sm">{new Date(order.created_at).toLocaleDateString('de-DE')}</td>
                                <td>
                                    <div className="font-mono text-sm font-bold">{order.invoice_snapshot?.invoice_number}</div>
                                    {order.is_quote_request ? <div className="badge badge-info badge-sm mt-1"><Trans>Angebot</Trans></div> : null}
                                </td>
                                <td>
                                    <div className="font-bold">{order.user?.name}</div>
                                    <div className="text-sm opacity-70">{order.user?.email}</div>
                                </td>
                                <td className="font-mono">{order.is_quote_request && order.status === 'pending' ? <Trans>Auf Anfrage</Trans> : formatMoney(Number(order.total_gross))}</td>
                                <td>
                                    <div className="flex flex-col gap-2 items-start">
                                        <select
                                            aria-label={t`Bestellstatus`}
                                            className={`select select-sm select-bordered ${statusLabels[order.status]?.textColor || ''}`}
                                            value={order.status}
                                            onChange={(e) => handleStatusChange(order.id, e.target.value)}
                                        >
                                            <option value="pending"><Trans>Ausständig / Angebot</Trans></option>
                                            <option value="invoice_created"><Trans>Offen / Rechnung</Trans></option>
                                            <option value="paid"><Trans>Bezahlt</Trans></option>
                                            <option value="overdue"><Trans>Überfällig</Trans></option>
                                            <option value="cancelled"><Trans>Storniert</Trans></option>
                                        </select>
                                        <label className="form-control w-full">
                                            <span className="label-text text-xs"><Trans>Board-Projekt</Trans></span>
                                            <select
                                                data-testid="order-workflow-project-select"
                                                className="select select-sm select-bordered w-full"
                                                value={order.workflow_project_id ?? ''}
                                                onChange={(e) => handleWorkflowProjectChange(order.id, e.target.value)}
                                            >
                                                <option value=""><Trans>— kein Board-Projekt —</Trans></option>
                                                {order.workflow_project_id && !boardProjects?.some(project => project.id === order.workflow_project_id) ? (
                                                    <option value={order.workflow_project_id}>{order.workflow_project?.name?.trim() ? order.workflow_project.name : order.workflow_project_id}</option>
                                                ) : null}
                                                {boardProjects?.map(project => (
                                                    <option key={project.id} value={project.id}>{project.name?.trim() ? project.name : t`Unbenannt`}</option>
                                                ))}
                                            </select>
                                        </label>
                                        {order.is_quote_request && order.status === 'pending' ? (
                                            <button onClick={() => { setQuoteOrder(order); setCustomPrice(''); setQuoteMessage(''); setRightsText(''); }} className="btn btn-xs btn-primary">
                                                <Trans>Kalkulieren & Antworten</Trans>
                                            </button>
                                        ) : null}
                                    </div>
                                </td>
                            </tr>
                        ))}
                        {orders?.length === 0 && <tr><td colSpan={5} className="text-center py-10 opacity-50"><Trans>Noch keine Bestellungen im System.</Trans></td></tr>}
                    </tbody>
                </table>
            </div>

            {quoteOrder && (
                // `ModalShell`, not `ModalDialogShell`: the fields are driven
                // by `useState` and the primary action is an `onClick`, so this
                // is a viewer/editor with no form to submit. Its footer is
                // therefore passed in rather than generated — the send button's
                // `disabled` rule is this view's own and must not be replaced by
                // the shell's `isSubmitting` shorthand.
                <ModalShell
                    title={<Trans>Angebot kalkulieren & senden</Trans>}
                    onClose={closeQuoteModal}
                    className="z-50"
                    footer={
                        <div className="form-actions col-span-full mt-6">
                            <button className="btn btn-ghost" onClick={closeQuoteModal}><Trans>Abbrechen</Trans></button>
                            <button className="btn btn-primary" onClick={handleSendQuote} disabled={!customPrice || !quoteMessage || isGenerating}>
                                {isGenerating ? <span className="loading loading-spinner"></span> : <Trans>Kalkulieren & E-Mail senden</Trans>}
                            </button>
                        </div>
                    }
                >
                        <p className="text-sm opacity-80 mb-4"><Trans>Lege einen Gesamtpreis für die angefragten Bilder fest und verfasse eine Nachricht an den Kunden.</Trans></p>

                        <div className="bg-base-200 p-4 rounded-box mb-4 text-sm max-h-40 overflow-y-auto">
                            <strong className="block mb-2"><Trans>Anforderungen des Kunden:</Trans></strong>
                            <div className="opacity-70 mb-2 italic">{(typeof quoteOrder.invoice_snapshot?.customer_details === 'object' ? quoteOrder.invoice_snapshot?.customer_details?.quote_message : null) || t`Keine generelle Nachricht`}</div>
                            {(typeof quoteOrder.invoice_snapshot?.customer_details === 'object' ? (quoteOrder.invoice_snapshot?.customer_details?.items || []) : []).map((item: OrderItem, idx: number) => (
                                <div key={idx} className="mb-2 pb-2 border-b border-base-300 last:border-0 last:mb-0 last:pb-0">
                                    <div className="font-mono font-bold">{item.filename}</div>
                                    <div className="opacity-70">{item.notes || '-'}</div>
                                </div>
                            ))}
                        </div>

                        <div className="form-control mb-4">
                            <label className="label"><span className="label-text font-bold"><Trans>Pauschalpreis</Trans></span></label>
                            <div className="join w-full">
                                <input type="text" inputMode="decimal" data-testid="quote-custom-price" value={customPrice} onChange={e => setCustomPrice(e.target.value)} className="input input-bordered join-item w-full font-mono" placeholder={t`z.B. 450,00`} autoFocus />
                                <span className="btn btn-disabled join-item px-3 text-sm no-animation">€</span>
                            </div>
                        </div>

                        <div className="form-control mb-4">
                            <label className="label"><span className="label-text font-bold"><Trans>Nachricht an den Kunden</Trans></span></label>
                            <textarea data-testid="quote-message" value={quoteMessage} onChange={e => setQuoteMessage(e.target.value)} className="textarea textarea-bordered w-full h-24"                                 placeholder={t`Hallo, hier ist mein Angebot...`}></textarea>
                        </div>

                        <div className="form-control mb-4" data-testid="quote-rights">
                            <label className="label"><span className="label-text font-bold"><Trans>Nutzungsrechte</Trans></span></label>
                            <WysiwygEditor value={rightsText} onChange={setRightsText} />
                        </div>
                </ModalShell>
            )}
        </div>
    );
}
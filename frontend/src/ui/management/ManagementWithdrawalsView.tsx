import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { usePermissions } from '../../logic/usePermissions';
import { formatEuro } from '../../logic/formatCurrency';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../logic/eaPaymentBalancesApi';
import {
    recordWithdrawalRefund,
    resendWithdrawalConfirmation,
    updateWithdrawalStatus,
    useManagementWithdrawal,
    useManagementWithdrawals,
    type ManagementWithdrawalDetail,
} from '../../logic/useWithdrawal';
import EmptyState from '../components/EmptyState';
import ErrorMessage from '../components/ErrorMessage';
import { useUI } from '../components/UIContext';

/** Lingui macros must run inside a function, never at module scope. */
function withdrawalStatusLabel(status: string): string {
    switch (status) {
        case 'received':
            return t`Eingegangen`;
        case 'in_review':
            return t`In Prüfung`;
        case 'settled':
            return t`Abgeschlossen`;
        default:
            return status;
    }
}

function withdrawalStatusBadge(status: string): string {
    switch (status) {
        case 'received':
            return 'badge-info';
        case 'in_review':
            return 'badge-warning';
        case 'settled':
            return 'badge-success';
        default:
            return 'badge-ghost';
    }
}

function formatDateTime(value: string | null | undefined): string {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('de-DE');
}

const createRefundSchema = () => z.object({
    amountEuro: z.string()
        .trim()
        .min(1, t`Bitte gib den Rückerstattungsbetrag an.`)
        .refine(raw => {
            const cents = parseGermanEuroCents(raw);
            return cents !== null && cents > 0;
        }, t`Bitte einen Betrag in Euro angeben, z. B. 1.234,56.`),
    refunded_at: z.string().trim().min(1, t`Bitte gib das Datum der Rückerstattung an.`),
    internal_note: z.string(),
});

type RefundFormValues = z.infer<ReturnType<typeof createRefundSchema>>;

function RefundSection({
    withdrawal,
    busy,
    onRecord,
}: {
    withdrawal: ManagementWithdrawalDetail;
    busy: boolean;
    onRecord: (values: RefundFormValues) => void;
}) {
    const {
        register,
        handleSubmit,
        formState: { errors },
    } = useForm<RefundFormValues>({
        resolver: zodResolver(createRefundSchema()),
        defaultValues: {
            amountEuro: withdrawal.refund_amount_cents ? formatGermanEuroInput(withdrawal.refund_amount_cents) : '',
            refunded_at: withdrawal.refunded_at ? withdrawal.refunded_at.slice(0, 10) : '',
            internal_note: withdrawal.internal_note ?? '',
        },
    });

    return (
        <form onSubmit={handleSubmit(values => { if (!busy) onRecord(values); })} className="mt-4 grid grid-cols-1 gap-3" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="form-control">
                    <label className="label py-1" htmlFor="withdrawal-refund-amount">
                        <span className="label-text text-sm font-bold"><Trans>Rückerstattungsbetrag (Euro)</Trans></span>
                    </label>
                    <input id="withdrawal-refund-amount" type="text" inputMode="decimal" required
                           placeholder={t`z. B. 149,00`}
                           {...register('amountEuro')}
                           aria-invalid={errors.amountEuro ? true : undefined}
                           aria-describedby={errors.amountEuro ? 'withdrawal-refund-amount-error' : undefined}
                           className={errors.amountEuro ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}/>
                    {errors.amountEuro && <p id="withdrawal-refund-amount-error" role="alert" className="text-error-strong text-sm mt-1">{errors.amountEuro.message}</p>}
                </div>
                <div className="form-control">
                    <label className="label py-1" htmlFor="withdrawal-refund-date">
                        <span className="label-text text-sm font-bold"><Trans>Datum der Rückerstattung</Trans></span>
                    </label>
                    <input id="withdrawal-refund-date" type="date" required
                           {...register('refunded_at')}
                           aria-invalid={errors.refunded_at ? true : undefined}
                           aria-describedby={errors.refunded_at ? 'withdrawal-refund-date-error' : undefined}
                           className={errors.refunded_at ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}/>
                    {errors.refunded_at && <p id="withdrawal-refund-date-error" role="alert" className="text-error-strong text-sm mt-1">{errors.refunded_at.message}</p>}
                </div>
            </div>
            <div className="form-control">
                <label className="label py-1" htmlFor="withdrawal-refund-note">
                    <span className="label-text text-sm font-bold"><Trans>Interne Notiz</Trans></span>
                </label>
                <textarea id="withdrawal-refund-note" rows={2} {...register('internal_note')}
                          className="textarea textarea-bordered"/>
            </div>
            <button type="submit" aria-disabled={busy} aria-busy={busy || undefined} className="btn btn-primary min-h-11 sm:w-auto w-full">
                <span className="iconify mdi--cash-refund" aria-hidden="true"></span>
                <Trans>Rückerstattung erfassen</Trans>
            </button>
        </form>
    );
}

export default function ManagementWithdrawalsView() {
    const { isSuperAdmin } = usePermissions();
    const { showToast } = useUI();

    const [statusFilter, setStatusFilter] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const detailHeadingRef = useRef<HTMLHeadingElement>(null);
    const focusedSelectionRef = useRef<string | null>(null);

    const {
        withdrawals,
        error: listError,
        isLoading: listLoading,
        mutate: mutateList,
        isReachingEnd,
        loadMore,
    } = useManagementWithdrawals(statusFilter);
    const { withdrawal, error: detailError, isLoading: detailLoading, mutate: mutateDetail } = useManagementWithdrawal(selectedId);

    useEffect(() => {
        if (selectedId && !detailLoading && withdrawal?.id === selectedId && focusedSelectionRef.current !== selectedId) {
            focusedSelectionRef.current = selectedId;
            detailHeadingRef.current?.focus();
        }
    }, [selectedId, detailLoading, withdrawal]);

    const runAction = async (action: () => Promise<unknown>, successMessage: string) => {
        if (busy) return;
        setBusy(true);
        try {
            await action();
            await mutateList();
            if (selectedId) await mutateDetail();
            showToast('success', successMessage);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Die Aktion konnte nicht ausgeführt werden.`);
        }
        setBusy(false);
    };

    const setStatus = (status: 'in_review' | 'settled') => {
        if (!selectedId || busy) return;
        void runAction(
            () => updateWithdrawalStatus(selectedId, status),
            status === 'in_review' ? t`Widerruf in Prüfung gesetzt.` : t`Rückabwicklung abgeschlossen.`,
        );
    };

    const handleRecordRefund = (values: RefundFormValues) => {
        if (!selectedId || busy) return;
        const amountCents = parseGermanEuroCents(values.amountEuro);
        if (amountCents === null) {
            showToast('error', t`Bitte einen Betrag in Euro angeben, z. B. 1.234,56.`);
            return;
        }
        void runAction(
            () => recordWithdrawalRefund(selectedId, {
                amount_cents: amountCents,
                refunded_at: values.refunded_at,
                internal_note: values.internal_note.trim() || null,
            }),
            t`Rückerstattung wurde erfasst.`,
        );
    };

    const handleResendConfirmation = () => {
        if (!selectedId || busy) return;
        void runAction(
            () => resendWithdrawalConfirmation(selectedId),
            t`Bestätigung wurde erneut gesendet.`,
        );
    };

    if (!isSuperAdmin) return <div className="p-8"><ErrorMessage message={t`Keine Berechtigung.`}/></div>;

    return (
        <div className="p-6 md:p-10 max-w-6xl mx-auto w-full space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <h1 className="text-2xl font-bold flex items-center gap-2">
                    <span className="iconify mdi--undo-variant text-primary" aria-hidden="true"></span>
                    <Trans>Widerrufe</Trans>
                </h1>
                <div className="form-control">
                    <label className="label py-1" htmlFor="withdrawal-status-filter">
                        <span className="label-text text-sm font-bold"><Trans>Status</Trans></span>
                    </label>
                    <select id="withdrawal-status-filter" className="select select-sm select-bordered"
                            value={statusFilter}
                            onChange={e => setStatusFilter(e.target.value)}>
                        <option value=""><Trans>Alle</Trans></option>
                        <option value="received"><Trans>Eingegangen</Trans></option>
                        <option value="in_review"><Trans>In Prüfung</Trans></option>
                        <option value="settled"><Trans>Abgeschlossen</Trans></option>
                    </select>
                </div>
            </div>

            <div role="note" className="alert alert-info" data-testid="withdrawal-effectiveness-note">
                <span className="iconify mdi--information-outline text-xl" aria-hidden="true"></span>
                <span><Trans>Der Widerruf ist mit dem Eingang wirksam. Die Bearbeitung ändert die Wirksamkeit nicht.</Trans></span>
            </div>

            {listError && <ErrorMessage message={listError instanceof Error ? listError.message : t`Die Widerrufe konnten nicht geladen werden.`}/>}

            {listLoading ? (
                <div className="flex justify-center py-12" role="status">
                    <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
                    <span className="sr-only"><Trans>Widerrufe werden geladen…</Trans></span>
                </div>
            ) : withdrawals.length === 0 ? (
                <EmptyState title={t`Keine Widerrufe`} message={t`Es liegen keine Widerrufe für den gewählten Status vor.`}/>
            ) : (
                <div className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                    <div className="overflow-x-auto">
                        <table className="table table-sm w-full min-w-max">
                            <thead>
                            <tr>
                                <th><Trans>Vertragsnummer</Trans></th>
                                <th><Trans>Verbraucher</Trans></th>
                                <th><Trans>Eingegangen</Trans></th>
                                <th><Trans>Status</Trans></th>
                                <th><Trans>Rückerstattung</Trans></th>
                                <th><span className="sr-only"><Trans>Aktionen</Trans></span></th>
                            </tr>
                            </thead>
                            <tbody>
                            {withdrawals.map(item => {
                                const reference = item.contract_reference || '';
                                const openLabel = t`Widerruf ${reference} öffnen`;
                                return (
                                    <tr key={item.id} data-testid="management-withdrawal-row"
                                        className={`hover:bg-base-200 ${selectedId === item.id ? 'bg-base-200' : ''}`}>
                                        <td className="font-mono text-xs">{item.contract_reference || '—'}</td>
                                        <td>
                                            <p className="font-medium">{item.consumer_name || '—'}</p>
                                            <p className="text-xs opacity-70">{item.consumer_email || '—'}</p>
                                        </td>
                                        <td className="text-xs opacity-70">{formatDateTime(item.received_at)}</td>
                                        <td><span className={`badge ${withdrawalStatusBadge(item.status)} badge-sm`} data-testid="withdrawal-status-badge">{withdrawalStatusLabel(item.status)}</span></td>
                                        <td className="text-xs opacity-70">
                                            {typeof item.refund_amount_cents === 'number'
                                                ? formatEuro(item.refund_amount_cents / 100)
                                                : '—'}
                                        </td>
                                        <td>
                                            <button type="button"
                                                    aria-label={openLabel}
                                                    aria-expanded={selectedId === item.id}
                                                    aria-controls={selectedId === item.id ? 'management-withdrawal-detail' : undefined}
                                                    className="btn btn-ghost btn-sm min-h-11 min-w-11"
                                                    onClick={() => setSelectedId(item.id)}>
                                                <span className="iconify mdi--chevron-right opacity-40" aria-hidden="true"></span>
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                            </tbody>
                        </table>
                    </div>
                    <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                    {!isReachingEnd && (
                        <div className="mt-3 flex justify-center">
                            <button type="button" className="btn btn-outline min-h-11" onClick={loadMore}>
                                <Trans>Mehr laden</Trans>
                            </button>
                        </div>
                    )}
                </div>
            )}

            {selectedId && (
                <div id="management-withdrawal-detail"
                     role="region"
                     aria-labelledby={withdrawal ? 'management-withdrawal-detail-heading' : undefined}
                     className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm space-y-4"
                     data-testid="management-withdrawal-detail">
                    {detailLoading ? (
                        <div className="flex justify-center py-6" role="status">
                            <span className="loading loading-spinner text-primary" aria-hidden="true"></span>
                            <span className="sr-only"><Trans>Widerruf wird geladen…</Trans></span>
                        </div>
                    ) : detailError ? (
                        <ErrorMessage message={detailError instanceof Error ? detailError.message : t`Der Widerruf konnte nicht geladen werden.`}/>
                    ) : withdrawal ? (
                        <>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <h2 ref={detailHeadingRef} id="management-withdrawal-detail-heading" tabIndex={-1} className="font-bold text-xl">
                                        <Trans>Widerruf</Trans> {withdrawal.contract_reference}
                                    </h2>
                                    <p className="text-sm opacity-70">{withdrawal.consumer_name} · {withdrawal.consumer_email}</p>
                                </div>
                                <span className={`badge ${withdrawalStatusBadge(withdrawal.status)}`} data-testid="withdrawal-status-badge">
                                    {withdrawalStatusLabel(withdrawal.status)}
                                </span>
                            </div>

                            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                                <div>
                                    <dt className="font-bold"><Trans>Eingegangen am</Trans></dt>
                                    <dd>{formatDateTime(withdrawal.received_at)}</dd>
                                </div>
                                <div>
                                    <dt className="font-bold"><Trans>Bestätigung gesendet</Trans></dt>
                                    <dd>{formatDateTime(withdrawal.confirmation_sent_at)}</dd>
                                </div>
                                <div>
                                    <dt className="font-bold"><Trans>Rückerstattet am</Trans></dt>
                                    <dd>{formatDateTime(withdrawal.refunded_at)}</dd>
                                </div>
                                <div>
                                    <dt className="font-bold"><Trans>Rückerstattungsbetrag</Trans></dt>
                                    <dd data-testid="withdrawal-refund-amount">
                                        {typeof withdrawal.refund_amount_cents === 'number'
                                            ? formatEuro(withdrawal.refund_amount_cents / 100)
                                            : '—'}
                                    </dd>
                                </div>
                                <div>
                                    <dt className="font-bold"><Trans>Abgeschlossen am</Trans></dt>
                                    <dd>{formatDateTime(withdrawal.settled_at)}</dd>
                                </div>
                            </dl>

                            <div>
                                <h3 className="font-bold"><Trans>Erklärung des Verbrauchers</Trans></h3>
                                <p className="whitespace-pre-wrap text-sm bg-base-200 rounded-box p-3 mt-1" data-testid="withdrawal-statement">
                                    {withdrawal.statement_text || '—'}
                                </p>
                            </div>

                            {withdrawal.internal_note && (
                                <div>
                                    <h3 className="font-bold"><Trans>Interne Notiz</Trans></h3>
                                    <p className="whitespace-pre-wrap text-sm bg-base-200 rounded-box p-3 mt-1">{withdrawal.internal_note}</p>
                                </div>
                            )}

                            <div className="flex flex-wrap gap-2 border-t border-base-300 pt-4">
                                <button type="button" aria-disabled={busy} aria-busy={busy || undefined}
                                        className="btn btn-warning min-h-11"
                                        onClick={() => setStatus('in_review')}>
                                    <span className="iconify mdi--magnify" aria-hidden="true"></span>
                                    <Trans>In Prüfung setzen</Trans>
                                </button>
                                <button type="button" aria-disabled={busy} aria-busy={busy || undefined}
                                        className="btn btn-success min-h-11"
                                        onClick={() => setStatus('settled')}>
                                    <span className="iconify mdi--check-circle-outline" aria-hidden="true"></span>
                                    <Trans>Rückabwicklung abschließen</Trans>
                                </button>
                                <button type="button" aria-disabled={busy} aria-busy={busy || undefined}
                                        className="btn btn-outline min-h-11"
                                        onClick={handleResendConfirmation}>
                                    <span className="iconify mdi--email-send-outline" aria-hidden="true"></span>
                                    <Trans>Bestätigung erneut senden</Trans>
                                </button>
                            </div>

                            <div className="border-t border-base-300 pt-4">
                                <h3 className="font-bold"><Trans>Rückerstattung</Trans></h3>
                                <RefundSection key={withdrawal.id} withdrawal={withdrawal} busy={busy} onRecord={handleRecordRefund}/>
                            </div>
                        </>
                    ) : null}
                </div>
            )}
        </div>
    );
}

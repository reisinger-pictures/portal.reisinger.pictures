import {t} from "@lingui/core/macro";
import {Trans} from "@lingui/react/macro";
import {useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {useContracts, reopenContract, type Contract} from '../../logic/useContractManagement';
import {formatEuro} from '../../logic/formatCurrency';
import {openPdfPreview} from '../../logic/pdfPreview';
import {apiDownload} from '../../api';
import {useUI} from '../components/UIContext';
import {canReopenContract, contractCustomerLabel, contractTitleLabel} from './contractManagementHelpers';

function statusBadge(s: Contract['status']): React.ReactNode {
    const map: Record<string, string> = {
        draft: 'badge-ghost',
        active: 'badge-success',
        closed: 'badge-warning',
        cancelled: 'badge-error',
    };
    const labels: Record<string, string> = {
        draft: t`Entwurf`,
        active: t`Aktiv`,
        closed: t`Geschlossen`,
        cancelled: t`Storniert`,
    };

    return <span className={`badge ${map[s] || 'badge-ghost'} badge-sm`}>{labels[s] || s}</span>;
}

/** #531: the contract overview is a standalone page with useful columns and row actions. */
export default function ManagementContractsOverview() {
    const {contracts, isLoading: loadingContracts, mutate: mutateList} = useContracts();
    const {showToast, confirm} = useUI();
    const navigate = useNavigate();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [previewingId, setPreviewingId] = useState<string | null>(null);

    const contractTarget = (contract: Contract) => (
        contract.status === 'closed' || contract.status === 'cancelled'
            ? `/admin-contracts/view/${contract.id}`
            : `/admin-contracts?contract=${contract.id}`
    );

    const handleReopen = async (contract: Contract) => {
        const ok = await confirm({
            title: t`Vertrag wieder öffnen`,
            message: t`Der Vertrag wird wieder in den Entwurfsstatus gesetzt. Bestehende Unterschriften werden zurückgesetzt, damit beim erneuten Veröffentlichen die aktuelle Fassung unterschrieben wird. Eine bereits erstellte Rechnung wird nicht dupliziert. Fortfahren?`,
            confirmText: t`Wieder öffnen`,
            confirmColor: 'warning',
        });
        if (!ok) return;

        setBusyId(contract.id);
        try {
            await reopenContract(contract.id);
            showToast('success', t`Vertrag wurde wieder geöffnet und befindet sich jetzt im Entwurfsstatus.`);
            await mutateList();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Wiederöffnen.`);
        } finally {
            setBusyId(null);
        }
    };

    const handlePreviewPdf = async (contract: Contract) => {
        if (previewingId !== null) return;
        const previewWindow = window.open('', '_blank');
        setPreviewingId(contract.id);
        try {
            const {blob} = await apiDownload(`/api/management/contracts/${contract.id}/preview-pdf`);
            openPdfPreview(blob, previewWindow);
        } catch (err: unknown) {
            previewWindow?.close();
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Erstellen der Vorschau.`);
        } finally {
            setPreviewingId(null);
        }
    };

    return (
        <div className="p-6 md:p-10 max-w-6xl mx-auto w-full space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <h1 className="text-2xl font-bold flex items-center gap-2">
                    <span className="iconify mdi--file-sign text-primary"></span>
                    <Trans>Vertragsmanagement</Trans>
                </h1>
                <Link to="/admin-contracts/new"
                      className="btn btn-primary btn-sm min-h-11" data-testid="new-contract-button">
                    <span className="iconify mdi--plus"></span> <Trans>Neuer Vertrag</Trans>
                </Link>
            </div>

            {loadingContracts ? (
                <div className="flex justify-center py-12" role="status">
                    <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
                    <span className="sr-only"><Trans>Verträge werden geladen…</Trans></span>
                </div>
            ) : (
                <div className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                    <div className="overflow-x-auto">
                        {contracts.length === 0 ? (
                            <p className="text-sm opacity-50 italic p-4"><Trans>Noch keine Verträge vorhanden.</Trans></p>
                        ) : (
                            <table className="table table-sm w-full min-w-max">
                                <thead>
                                <tr>
                                    <th scope="col"><Trans>Titel</Trans></th>
                                    <th scope="col"><Trans>Kunde(n)</Trans></th>
                                    <th scope="col"><Trans>Summe</Trans></th>
                                    <th scope="col"><Trans>Status</Trans></th>
                                    <th scope="col"><Trans>Typ</Trans></th>
                                    <th scope="col"><Trans>Erstellt</Trans></th>
                                    <th scope="col"><Trans>Aktionen</Trans></th>
                                </tr>
                                </thead>
                                <tbody>
                                {contracts.map(c => {
                                    const title = contractTitleLabel(c);
                                    const target = contractTarget(c);
                                    return (
                                        <tr key={c.id}
                                            data-testid={`contract-row-${c.id}`}
                                            className={`cursor-pointer hover:bg-base-200 ${busyId === c.id ? 'opacity-60' : ''}`}
                                            onClick={() => navigate(target)}>
                                            <td>
                                                <Link to={target}
                                                      onClick={event => event.stopPropagation()}
                                                      className="font-medium link link-hover"
                                                      data-testid={`contract-title-${c.id}`}>
                                                    {title}
                                                </Link>
                                                {c.title?.trim() && c.contract_number && (
                                                    <div className="font-mono text-xs opacity-60">{c.contract_number}</div>
                                                )}
                                            </td>
                                            <td data-testid={`contract-customers-${c.id}`}>{contractCustomerLabel(c)}</td>
                                            <td className="text-right whitespace-nowrap" data-testid={`contract-total-${c.id}`}>
                                                {formatEuro(c.total / 100)}
                                            </td>
                                            <td>{statusBadge(c.status)}</td>
                                            <td><span className="badge badge-sm">{c.type === 'template' ? t`Vorlage` : t`Vertrag`}</span></td>
                                            <td className="text-xs opacity-60">{new Date(c.created_at).toLocaleDateString('de-DE')}</td>
                                            <td onClick={event => event.stopPropagation()}>
                                                <div className="flex flex-wrap items-center gap-1">
                                                    <Link to={`/admin-contracts/view/${c.id}`}
                                                          aria-label={t`Vertrag ansehen: ${title}`}
                                                          data-testid={`contract-view-${c.id}`}
                                                          className="btn btn-ghost btn-sm min-h-11 min-w-11"
                                                          title={t`Ansehen`}>
                                                        <span className="iconify mdi--eye-outline" aria-hidden="true"></span>
                                                    </Link>
                                                    {(c.status === 'draft' || c.status === 'active') && (
                                                        <Link to={`/admin-contracts?contract=${c.id}`}
                                                              aria-label={t`Vertrag bearbeiten: ${title}`}
                                                              data-testid={`contract-edit-${c.id}`}
                                                              className="btn btn-ghost btn-sm min-h-11 min-w-11"
                                                              title={t`Bearbeiten`}>
                                                            <span className="iconify mdi--pencil" aria-hidden="true"></span>
                                                        </Link>
                                                    )}
                                                    {canReopenContract(c) && (
                                                        <button type="button"
                                                                aria-label={t`Vertrag wieder öffnen: ${title}`}
                                                                data-testid={`contract-reopen-${c.id}`}
                                                                disabled={busyId === c.id}
                                                                onClick={() => void handleReopen(c)}
                                                                className="btn btn-ghost btn-sm min-h-11"
                                                                title={t`Wieder öffnen`}>
                                                            <span className="iconify mdi--reload" aria-hidden="true"></span>
                                                            <Trans>Wieder öffnen</Trans>
                                                        </button>
                                                    )}
                                                    {['draft', 'active', 'closed'].includes(c.status) && (
                                                        <button type="button"
                                                                aria-label={t`PDF-Vorschau: ${title}`}
                                                                data-testid={`contract-pdf-preview-${c.id}`}
                                                                disabled={previewingId !== null}
                                                                onClick={() => void handlePreviewPdf(c)}
                                                                className="btn btn-ghost btn-sm min-h-11 min-w-11"
                                                                title={t`PDF-Vorschau`}>
                                                            <span className="iconify mdi--file-document-outline" aria-hidden="true"></span>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                </tbody>
                            </table>
                        )}
                    </div>
                    {contracts.length > 0 && (
                        <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                    )}
                </div>
            )}
        </div>
    );
}

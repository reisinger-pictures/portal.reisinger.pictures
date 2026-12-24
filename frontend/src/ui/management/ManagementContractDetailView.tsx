import {t} from "@lingui/core/macro";
import {Trans} from "@lingui/react/macro";
import {useState} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {mutate as globalMutate} from 'swr';
import {
    CONTRACT_LIST_KEY,
    useContract,
    getContractSignerLink,
    reopenContract,
    resendContractSignerInvitation,
    type Contract,
} from '../../logic/useContractManagement';
import {calculateContractTotal, normalizeContractSnapshot} from '../../logic/contractPricing';
import {formatEuro, formatPercent} from '../../logic/formatCurrency';
import {sanitizeHtml} from '../../logic/sanitizeHtml';
import {openPdfPreview} from '../../logic/pdfPreview';
import {apiDownload} from '../../api';
import {useUI} from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';
import {
    canReopenContract,
    canResendInvitation,
    contractCustomerLabel,
    contractTitleLabel,
    signerDeliveryLabel,
} from './contractManagementHelpers';

/** #531: read-only contract view with signature status, link/e-mail delivery and PDF preview. */
export default function ManagementContractDetailView() {
    const {contractId = null} = useParams<{contractId: string}>();
    const {contract, error, isLoading, mutate: mutateContract} = useContract(contractId);
    const {showToast, confirm} = useUI();
    const navigate = useNavigate();

    const [loadingLinkId, setLoadingLinkId] = useState<string | null>(null);
    const [linkPanel, setLinkPanel] = useState<{signerName: string; link: string} | null>(null);
    const [linkError, setLinkError] = useState<string | null>(null);
    const [resendingId, setResendingId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [previewing, setPreviewing] = useState(false);

    const handleCopyText = async (value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            showToast('success', t`Link wurde kopiert.`);
        } catch {
            showToast('error', t`Konnte Link nicht kopieren.`);
        }
    };

    const handleShowLink = async (signerName: string, signerId: string) => {
        if (!contract || loadingLinkId !== null) return;
        setLoadingLinkId(signerId);
        setLinkError(null);
        setLinkPanel(null);
        try {
            const result = await getContractSignerLink(contract.id, signerId);
            setLinkPanel({signerName, link: result.sign_link});
        } catch (err: unknown) {
            setLinkError(err instanceof Error ? err.message : t`Fehler beim Laden des Links.`);
        } finally {
            setLoadingLinkId(null);
        }
    };

    const handleResend = async (signerName: string, signerId: string) => {
        if (!contract || resendingId !== null) return;
        setResendingId(signerId);
        try {
            await resendContractSignerInvitation(contract.id, signerId);
            showToast('success', t`Einladung wurde erneut per E-Mail an ${signerName} eingereiht.`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim erneuten Senden.`);
        } finally {
            setResendingId(null);
        }
    };

    const handleReopen = async () => {
        if (!contract || busy) return;
        const ok = await confirm({
            title: t`Vertrag wieder öffnen`,
            message: t`Der Vertrag wird wieder in den Entwurfsstatus gesetzt. Bestehende Unterschriften werden zurückgesetzt, damit beim erneuten Veröffentlichen die aktuelle Fassung unterschrieben wird. Eine bereits erstellte Rechnung wird nicht dupliziert. Fortfahren?`,
            confirmText: t`Wieder öffnen`,
            confirmColor: 'warning',
        });
        if (!ok) return;

        setBusy(true);
        try {
            const result = await reopenContract(contract.id);
            showToast('success', t`Vertrag wurde wieder geöffnet und befindet sich jetzt im Entwurfsstatus.`);
            // The editor mounts on the list cache: replace the closed entry with
            // the authoritative reopened contract before navigating, since no
            // useContracts() revalidator is mounted on this deep link yet.
            await globalMutate(
                CONTRACT_LIST_KEY,
                (cached: Contract[] | undefined) =>
                    cached?.map(entry => (entry.id === contract.id ? result.contract : entry)),
                {revalidate: false},
            );
            await mutateContract();
            navigate(`/admin-contracts?contract=${contract.id}`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Wiederöffnen.`);
        } finally {
            setBusy(false);
        }
    };

    const handlePreviewPdf = async () => {
        if (!contract || previewing) return;
        const previewWindow = window.open('', '_blank');
        setPreviewing(true);
        try {
            const {blob} = await apiDownload(`/api/management/contracts/${contract.id}/preview-pdf`);
            openPdfPreview(blob, previewWindow);
        } catch (err: unknown) {
            previewWindow?.close();
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Erstellen der Vorschau.`);
        } finally {
            setPreviewing(false);
        }
    };

    const handleDownload = async () => {
        if (!contract || busy) return;
        setBusy(true);
        try {
            const {blob, filename} = await apiDownload(`/api/management/contracts/${contract.id}/download`);
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = filename ?? `Vertrag_${contract.id}.pdf`;
            anchor.rel = 'noopener';
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            URL.revokeObjectURL(objectUrl);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Herunterladen.`);
        } finally {
            setBusy(false);
        }
    };

    if (isLoading) {
        return <div className="p-6 md:p-10 max-w-6xl mx-auto flex justify-center py-12" role="status">
            <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
            <span className="sr-only"><Trans>Vertrag wird geladen…</Trans></span>
        </div>;
    }

    if (error || !contract) {
        return <div className="p-6 md:p-10 max-w-6xl mx-auto">
            <ErrorMessage message={error instanceof Error ? error.message : t`Der Vertrag wurde nicht gefunden.`}/>
        </div>;
    }

    const total = typeof contract.total === 'number'
        ? contract.total
        : calculateContractTotal(normalizeContractSnapshot(contract.items, contract.discounts));
    const signers = contract.signers ?? [];
    const linkPanelSignerName = linkPanel?.signerName ?? '';

    return (
        <div className="p-6 md:p-10 max-w-6xl mx-auto w-full space-y-6" data-testid="contract-detail-view">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-3">
                    <Link to="/admin-contracts" className="btn btn-ghost btn-sm min-h-11" data-testid="back-to-overview">
                        <span className="iconify mdi--arrow-left" aria-hidden="true"></span>
                        <Trans>Übersicht</Trans>
                    </Link>
                    <h1 className="text-2xl font-bold flex items-center gap-2">
                        <span className="iconify mdi--file-sign text-primary"></span>
                        {contractTitleLabel(contract)}
                    </h1>
                </div>
                {(contract.status === 'draft' || contract.status === 'active') && (
                    <Link to={`/admin-contracts?contract=${contract.id}`} className="btn btn-primary btn-sm min-h-11"
                          data-testid="edit-contract-button">
                        <span className="iconify mdi--pencil" aria-hidden="true"></span>
                        <Trans>Bearbeiten</Trans>
                    </Link>
                )}
            </div>

            <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-sm">
                <div>
                    <p className="opacity-60 text-xs font-bold"><Trans>Status</Trans></p>
                    <p className="font-medium">{contract.status === 'closed' ? t`Geschlossen`
                        : contract.status === 'active' ? t`Aktiv`
                            : contract.status === 'draft' ? t`Entwurf` : t`Storniert`}</p>
                </div>
                <div>
                    <p className="opacity-60 text-xs font-bold"><Trans>Kunde(n)</Trans></p>
                    <p data-testid="detail-contract-customers">{contractCustomerLabel(contract)}</p>
                </div>
                <div>
                    <p className="opacity-60 text-xs font-bold"><Trans>Summe</Trans></p>
                    <p className="font-bold" data-testid="detail-contract-total">{formatEuro(total / 100)}</p>
                </div>
                <div>
                    <p className="opacity-60 text-xs font-bold"><Trans>Vertragsnummer</Trans></p>
                    <p className="font-mono">{contract.contract_number ?? '—'}</p>
                </div>
            </div>

            <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                <h2 className="font-bold text-xl mb-4"><Trans>Allgemeine Vertragsbedingungen</Trans></h2>
                {contract.terms_html?.trim() ? (
                    <div className="editor-content prose max-w-none" data-testid="detail-contract-terms"
                         dangerouslySetInnerHTML={{__html: sanitizeHtml(contract.terms_html)}} />
                ) : (
                    <p className="text-sm opacity-60 italic"><Trans>Noch kein Vertragstext hinterlegt.</Trans></p>
                )}
            </div>

            {(contract.items.length > 0 || contract.discounts.length > 0) && (
                <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                    <h2 className="font-bold text-xl mb-4"><Trans>Positionen</Trans></h2>
                    <div className="overflow-x-auto">
                        <table className="table table-sm w-full min-w-max">
                            <thead>
                            <tr>
                                <th scope="col"><Trans>Bezeichnung</Trans></th>
                                <th scope="col" className="text-right"><Trans>Menge</Trans></th>
                                <th scope="col" className="text-right"><Trans>Preis / Rabatt</Trans></th>
                            </tr>
                            </thead>
                            <tbody>
                            {contract.items.map((item, index) => (
                                <tr key={`item-${index}`}>
                                    <td>{item.description}</td>
                                    <td className="text-right">{item.qty}</td>
                                    <td className="text-right">{formatEuro(item.price / 100)}</td>
                                </tr>
                            ))}
                            {contract.discounts.map((discount, index) => (
                                <tr key={`discount-${index}`}>
                                    <td>{discount.description}</td>
                                    <td className="text-right">—</td>
                                    <td className="text-right">
                                        {discount.type === 'discount_percent'
                                            ? formatPercent(discount.price)
                                            : `− ${formatEuro(discount.price / 100)}`}
                                    </td>
                                </tr>
                            ))}
                            <tr className="font-bold">
                                <td colSpan={2}><Trans>Gesamtsumme</Trans></td>
                                <td className="text-right">{formatEuro(total / 100)}</td>
                            </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                </div>
            )}

            <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                <h2 className="font-bold text-xl mb-4"><Trans>Unterzeichner & Status</Trans></h2>
                {signers.length === 0 ? (
                    <p className="text-sm opacity-60 italic"><Trans>Noch keine Unterzeichner hinzugefügt.</Trans></p>
                ) : (
                    <>
                        <div className="overflow-x-auto">
                        <table className="table table-sm w-full min-w-max">
                            <thead>
                            <tr>
                                <th scope="col"><Trans>Name</Trans></th>
                                <th scope="col"><Trans>E-Mail</Trans></th>
                                <th scope="col"><Trans>Zustellung</Trans></th>
                                <th scope="col"><Trans>Status</Trans></th>
                                <th scope="col"><Trans>Unterschrieben am</Trans></th>
                                <th scope="col"><Trans>Aktionen</Trans></th>
                            </tr>
                            </thead>
                            <tbody>
                            {signers.map(s => {
                                const delivery = signerDeliveryLabel(s);
                                const signerName = s.name;
                                return (
                                    <tr key={s.id} data-testid={`detail-signer-${s.id}`}>
                                        <td className="font-medium">{s.name}</td>
                                        <td className="text-sm opacity-70">{s.email ?? t`Keine E-Mail-Adresse`}</td>
                                        <td>
                                            <span className={delivery === 'email' ? 'badge badge-info badge-sm' : 'badge badge-ghost badge-sm'}>
                                                {delivery === 'email' ? <Trans>E-Mail</Trans> : <Trans>Link</Trans>}
                                            </span>
                                        </td>
                                        <td>
                                            {s.status === 'signed'
                                                ? <span className="badge badge-success badge-sm"><Trans>Unterschrieben</Trans></span>
                                                : s.status === 'joined'
                                                    ? <span className="badge badge-info badge-sm"><Trans>Beigetreten</Trans></span>
                                                    : <span className="badge badge-ghost badge-sm"><Trans>Eingeladen</Trans></span>}
                                        </td>
                                        <td className="text-xs opacity-60">{s.signed_at ? new Date(s.signed_at).toLocaleDateString('de-DE') : '—'}</td>
                                        <td>
                                            <div className="flex flex-wrap items-center gap-1">
                                                {contract.type === 'contract' && s.status !== 'signed' && (
                                                    <button type="button"
                                                            aria-label={t`Link für ${signerName} anzeigen`}
                                                            data-testid={`detail-signer-link-${s.id}`}
                                                            disabled={loadingLinkId !== null}
                                                            onClick={() => void handleShowLink(s.name, s.id)}
                                                            className="btn btn-outline btn-sm min-h-11">
                                                        <span className="iconify mdi--link-variant" aria-hidden="true"></span>
                                                        <Trans>Link</Trans>
                                                    </button>
                                                )}
                                                {canResendInvitation(contract, s) && (
                                                    <button type="button"
                                                            aria-label={t`Erneut senden an ${signerName}`}
                                                            data-testid={`detail-signer-resend-${s.id}`}
                                                            disabled={resendingId !== null}
                                                            onClick={() => void handleResend(s.name, s.id)}
                                                            className="btn btn-outline btn-sm min-h-11">
                                                        <span className="iconify mdi--email-send" aria-hidden="true"></span>
                                                        <Trans>Erneut senden</Trans>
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
                        <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                    </>
                )}
                {linkError && (
                    <div role="alert" data-testid="detail-link-error" className="alert alert-error mt-3">
                        <span>{linkError}</span>
                    </div>
                )}
                {linkPanel && (
                    <div role="status" data-testid="detail-link-panel" className="mt-3 rounded-box bg-base-200 p-3">
                        <p className="text-sm font-bold mb-2">{t`Persönlicher Link für ${linkPanelSignerName}`}</p>
                        <div className="join w-full">
                            <input type="text" readOnly value={linkPanel.link}
                                   aria-label={t`Persönlicher Unterschrifts-Link`}
                                   data-testid="detail-personal-link"
                                   className="input input-bordered join-item w-full font-mono text-sm"/>
                            <button type="button" onClick={() => void handleCopyText(linkPanel.link)}
                                    className="btn btn-primary join-item min-h-11">
                                <span className="iconify mdi--clipboard-text" aria-hidden="true"></span>
                                <Trans>Kopieren</Trans>
                            </button>
                        </div>
                    </div>
                )}
            </div>

            <div className="form-actions pt-4 pb-20 flex-wrap">
                {['draft', 'active', 'closed'].includes(contract.status) && (
                    <button type="button" onClick={() => void handlePreviewPdf()} disabled={previewing}
                            className="btn btn-outline min-h-11" data-testid="detail-pdf-preview">
                        <span className="iconify mdi--file-document-outline" aria-hidden="true"></span>
                        <Trans>PDF-Vorschau</Trans>
                    </button>
                )}
                {contract.status === 'closed' && (
                    <button type="button" onClick={() => void handleDownload()} disabled={busy}
                            className="btn btn-primary min-h-11" data-testid="detail-contract-download">
                        <span className="iconify mdi--download" aria-hidden="true"></span>
                        <Trans>Vertrag herunterladen</Trans>
                    </button>
                )}
                {canReopenContract(contract) && (
                    <button type="button" onClick={() => void handleReopen()} disabled={busy}
                            className="btn btn-warning min-h-11" data-testid="detail-reopen-button">
                        <span className="iconify mdi--reload" aria-hidden="true"></span>
                        <Trans>Vertrag wieder öffnen</Trans>
                    </button>
                )}
            </div>
        </div>
    );
}

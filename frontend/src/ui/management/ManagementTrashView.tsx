import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import type { TrashDomain, TrashItem } from '../../api';
import { hasManagementAccess } from '../../logic/permissionsPolicy';
import { usePermissions } from '../../logic/usePermissions';
import { formatTrashDate, TRASH_DOMAINS, useTrash } from '../../logic/useTrash';
import EmptyState from '../components/EmptyState';
import ModalShell from '../components/ModalShell';
import PageLayout from '../components/PageLayout';
import { useUI } from '../components/UIContext';

function errorMessage(cause: unknown, fallback: string): string {
    return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** Called from the render body: Lingui's `t` must never run at module scope. */
function domainLabel(domain: TrashDomain): string {
    switch (domain) {
        case 'workflow_project': return t`Workflow-Projekte`;
        case 'workflow_photo_job': return t`Workflow-Fotoaufträge`;
        case 'action_draft': return t`Aktions-Entwürfe`;
        case 'ea_invoice_preparation': return t`Rechnungsvorbereitung`;
        case 'ea_entry': return t`EA-Buchungen`;
        case 'gallery_group': return t`Galerie-Ordner`;
        case 'product': return t`Produkte & Leistungen`;
        case 'text_snippet': return t`Textbausteine`;
        case 'coupon': return t`Gutscheincode`;
        case 'lightroom_catalog': return t`Lightroom-Kataloge`;
        default: return domain;
    }
}

/** Management page for soft-deleted rows. Restore is the only destructive-to-trash action here. */
export default function ManagementTrashView() {
    const isManagement = hasManagementAccess(usePermissions());
    const { showToast } = useUI();
    const [domain, setDomain] = useState<TrashDomain>('workflow_project');
    const { items, error, isLoading, reload, restoreItem } = useTrash(domain, isManagement);
    const [pendingRestore, setPendingRestore] = useState<TrashItem | null>(null);
    const [restoredIds, setRestoredIds] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    if (!isManagement) return <Navigate to="/" replace/>;

    const visibleItems = items.filter(item => !restoredIds.includes(`${item.domain}:${item.id}`));
    const pendingLabel = pendingRestore?.label ?? '';

    /** The row leaves the table only after the server has confirmed the restore. */
    const onRestore = async () => {
        if (!pendingRestore || busy) return;
        const item = pendingRestore;
        const label = item.label;
        setBusy(true);
        setActionError(null);
        try {
            await restoreItem(item);
            setRestoredIds(previous => [...previous, `${item.domain}:${item.id}`]);
            showToast('success', t`„${label}“ wurde wiederhergestellt.`);
            setPendingRestore(null);
        } catch (cause) {
            const message = errorMessage(cause, t`Eintrag konnte nicht wiederhergestellt werden.`);
            setActionError(message);
            showToast('error', message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <PageLayout currentView="trash">
            <div className="p-4 md:p-8 w-full max-w-6xl mx-auto flex flex-col gap-6" data-testid="trash-view">
                <header className="flex flex-col gap-3">
                    <div>
                        <h1 className="text-3xl font-bold"><Trans>Papierkorb</Trans></h1>
                        <p className="mt-2 opacity-80">
                            <Trans>
                                Gelöschte Einträge nach Bereich ansehen und einzeln wiederherstellen.
                                Ein Eintrag wird erst nach deiner ausdrücklichen Bestätigung wiederhergestellt.
                            </Trans>
                        </p>
                        <p className="alert alert-info mt-3">
                            <Trans>Einträge werden 30 Tage nach dem Löschen automatisch endgültig entfernt. Bis dahin kannst du sie wiederherstellen.</Trans>
                        </p>
                    </div>
                </header>

                {actionError && !pendingRestore && <p role="alert" className="alert alert-error">{actionError}</p>}
                {error && (
                    <div role="alert" className="alert alert-error flex flex-wrap items-center justify-between gap-3">
                        <Trans>Einträge konnten nicht geladen werden.</Trans>
                        <button type="button" className="btn btn-outline min-h-11" onClick={() => void reload()}>
                            <Trans>Erneut versuchen</Trans>
                        </button>
                    </div>
                )}

                <div className="form-control max-w-xs">
                    <label className="label" htmlFor="trash-domain-filter">
                        <span className="label-text font-bold"><Trans>Bereich</Trans></span>
                    </label>
                    <select
                        id="trash-domain-filter"
                        className="select select-bordered w-full"
                        value={domain}
                        onChange={event => {
                            const next = event.target.value;
                            if (TRASH_DOMAINS.some(value => value === next)) setDomain(next as TrashDomain);
                        }}
                    >
                        {TRASH_DOMAINS.map(value => (
                            <option key={value} value={value}>{domainLabel(value)}</option>
                        ))}
                    </select>
                </div>

                {isLoading && <p role="status"><Trans>Einträge werden geladen …</Trans></p>}
                {!isLoading && !error && visibleItems.length === 0 && (
                    <EmptyState
                        icon="mdi--trash-can-outline"
                        title={t`Für diesen Bereich gibt es keine gelöschten Einträge.`}
                        message={t`In diesem Bereich gibt es aktuell keine wiederherstellbaren Einträge.`}
                    />
                )}
                {!isLoading && !error && visibleItems.length > 0 && (
                    <>
                    <div className="md:hidden space-y-3">
                        {visibleItems.map(item => {
                            const label = item.label;
                            return (
                            <article key={`${item.domain}:${item.id}`} className="card bg-base-100 border border-base-300" data-testid="trash-card">
                                <div className="card-body gap-3">
                                    <h2 className="font-bold break-words">{item.label}</h2>
                                    <dl className="grid grid-cols-2 gap-2 text-sm">
                                        <dt className="font-semibold"><Trans>Bereich</Trans></dt>
                                        <dd>{domainLabel(item.domain)}</dd>
                                        <dt className="font-semibold"><Trans>Gelöscht</Trans></dt>
                                        <dd>{formatTrashDate(item.deleted_at)}</dd>
                                        <dt className="font-semibold"><Trans>Gelöscht von</Trans></dt>
                                        <dd className="break-all">{item.deleted_by_label || '—'}</dd>
                                    </dl>
                                    <button
                                        type="button"
                                        className="btn btn-primary min-h-11"
                                        aria-label={t`Eintrag ${label} wiederherstellen`}
                                        onClick={() => { setActionError(null); setPendingRestore(item); }}
                                    >
                                        <Trans>Wiederherstellen</Trans>
                                    </button>
                                </div>
                            </article>
                            );
                        })}
                    </div>
                    <div className="hidden md:block overflow-x-auto">
                        <table className="table table-zebra table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Bezeichnung</Trans></th>
                                    <th><Trans>Bereich</Trans></th>
                                    <th><Trans>Gelöscht</Trans></th>
                                    <th><Trans>Gelöscht von</Trans></th>
                                    <th><Trans>Aktionen</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleItems.map(item => {
                                    const label = item.label;
                                    const deletedBy = item.deleted_by_label || '—';
                                    return (
                                        <tr key={String(item.id)} data-testid="trash-row">
                                            <td className="font-bold break-words">{label}</td>
                                            <td>{domainLabel(item.domain)}</td>
                                            <td>{formatTrashDate(item.deleted_at)}</td>
                                            <td className="break-all">{deletedBy}</td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="btn btn-sm btn-primary min-h-11"
                                                    aria-label={t`Eintrag ${label} wiederherstellen`}
                                                    onClick={() => { setActionError(null); setPendingRestore(item); }}
                                                >
                                                    <Trans>Wiederherstellen</Trans>
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    </>
                )}

                {pendingRestore && (
                    <ModalShell
                        title={<Trans>Eintrag wiederherstellen</Trans>}
                        onClose={() => { setPendingRestore(null); setActionError(null); }}
                        testId="trash-restore-dialog"
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => { setPendingRestore(null); setActionError(null); }}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onRestore()}>
                                    <Trans>Wiederherstellen</Trans>
                                </button>
                            </div>
                        }
                    >
                        {actionError && <p role="alert" className="alert alert-error mb-4">{actionError}</p>}
                        <p><Trans>Soll „{pendingLabel}“ wirklich wiederhergestellt werden?</Trans></p>
                    </ModalShell>
                )}
            </div>
        </PageLayout>
    );
}

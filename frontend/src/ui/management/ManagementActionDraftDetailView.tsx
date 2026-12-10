import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Link, Navigate, useParams } from 'react-router-dom';
import { hasManagementAccess } from '../../logic/permissionsPolicy';
import { sanitizeHtml } from '../../logic/sanitizeHtml';
import {
    actionDraftActionLabel,
    actionDraftDisplayStatus,
    actionDraftStatusLabel,
    formatActionDraftDate,
    formatActionDraftDateTime,
    isExecutedActionDraft,
} from '../../logic/useActionDrafts';
import { useActionDraftDetail } from '../../logic/useActionDraftDetail';
import { usePermissions } from '../../logic/usePermissions';
import ModalShell from '../components/ModalShell';
import PageLayout from '../components/PageLayout';
import { useUI } from '../components/UIContext';

/**
 * Only same-origin http(s) links are accepted; no javascript:/foreign target.
 * The confirmation parameter is kept: the domain view consumes it itself and
 * opens the prefilled action, so stripping it would lose the draft id here.
 */
function safeActionHref(value: string | null | undefined): string | null {
    if (!value || value.trim() === '') return null;
    try {
        const url = new URL(value, window.location.origin);
        if (url.origin !== window.location.origin) return null;
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
        return `${url.pathname}${url.search}${url.hash}`;
    } catch {
        return null;
    }
}

/** Review surface for one pre-filled business action; the domain UI performs it. */
export default function ManagementActionDraftDetailView() {
    const { id } = useParams<{ id: string }>();
    const draftId = id ?? '';
    const isManagement = hasManagementAccess(usePermissions());
    const { showToast } = useUI();
    const [pendingAction, setPendingAction] = useState<'complete' | 'cancel' | null>(null);
    const {
        draft,
        preview,
        confirmationUrl,
        detailError,
        previewError,
        reloadDetail,
        reloadPreview,
        isLoading,
        complete,
        cancel,
        isMutating,
        mutationError,
    } = useActionDraftDetail(draftId, isManagement && draftId !== '');

    if (!isManagement) return <Navigate to="/" replace/>;

    const executed = draft !== null && isExecutedActionDraft(draft);
    const cancelled = draft !== null && draft.status === 'cancelled';
    const actionHref = safeActionHref(confirmationUrl);
    const previewHtml = preview ? sanitizeHtml(preview.payload_preview ?? '') : '';

    return (
        <PageLayout currentView="actions">
            <div className="p-4 md:p-8 w-full max-w-4xl mx-auto flex flex-col gap-6"
                 data-testid="action-draft-detail-view">
                <Link to="/aktionen" className="link link-primary self-start" data-testid="action-draft-back-link">
                    <Trans>← Zurück zur Übersicht</Trans>
                </Link>

                <header>
                    <h1 className="text-3xl font-bold"><Trans>Aktions-Entwurf prüfen</Trans></h1>
                    <p className="mt-2 opacity-80">
                        <Trans>
                            Prüfe die vorbefüllten Angaben und führe die Aktion anschließend im passenden Fachbereich aus.
                        </Trans>
                    </p>
                </header>

                {isLoading && <p role="status"><Trans>Aktions-Entwurf wird geladen …</Trans></p>}
                {(detailError || (!isLoading && draft === null)) && (
                    <p role="alert" className="alert alert-error" data-testid="action-draft-unknown">
                        <span><Trans>Aktions-Entwurf konnte nicht geladen werden.</Trans></span>
                        <button type="button" className="btn btn-outline min-h-11" onClick={() => void reloadDetail()}>
                            <Trans>Erneut versuchen</Trans>
                        </button>
                    </p>
                )}

                {draft !== null && (
                    <section className="card bg-base-100 border border-base-300" data-testid="action-draft-detail-summary">
                        <div className="card-body">
                            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <dt className="font-bold"><Trans>Aktion</Trans></dt>
                                <dd>{actionDraftActionLabel(draft.action)}</dd>
                                <dt className="font-bold"><Trans>Zusammenfassung</Trans></dt>
                                <dd>{draft.summary}</dd>
                                <dt className="font-bold"><Trans>Status</Trans></dt>
                                <dd>{actionDraftStatusLabel(actionDraftDisplayStatus(draft))}</dd>
                                <dt className="font-bold"><Trans>Erstellt</Trans></dt>
                                <dd>{formatActionDraftDate(draft.created_at)}</dd>
                                <dt className="font-bold"><Trans>Erstellt von</Trans></dt>
                                <dd className="break-all">{draft.created_by_label ?? '—'}</dd>
                            </dl>

                            <h2 className="card-title mt-4"><Trans>Vorschau der Angaben</Trans></h2>
                            {previewError ? (
                                <div role="alert" className="alert alert-error">
                                    <span><Trans>Die Vorschau der Angaben konnte nicht geladen werden.</Trans></span>
                                    <button type="button" className="btn btn-outline min-h-11" onClick={() => void reloadPreview()}>
                                        <Trans>Erneut versuchen</Trans>
                                    </button>
                                </div>
                            ) : (
                                <div
                                    className="prose max-w-none rounded-box border border-base-300 p-4"
                                    data-testid="action-draft-detail-preview"
                                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                                />
                            )}

                            {executed && (
                                <p role="status" className="alert alert-success mt-4" data-testid="action-draft-executed">
                                    <Trans>Bereits ausgeführt</Trans>
                                    {draft.sent_at ? ` — ${formatActionDraftDateTime(draft.sent_at)}` : ''}
                                </p>
                            )}
                            {cancelled && (
                                <p role="status" className="alert mt-4" data-testid="action-draft-cancelled">
                                    <Trans>Dieser Entwurf wurde verworfen.</Trans>
                                </p>
                            )}
                        </div>
                    </section>
                )}

                {draft !== null && !executed && !cancelled && (
                    <section className="card bg-base-200 border border-base-300" data-testid="action-draft-action-slot">
                        <div className="card-body">
                            <h2 className="card-title"><Trans>Fachliche Aktion</Trans></h2>
                            {actionHref !== null ? (
                                <a href={actionHref} className="btn btn-primary self-start"
                                   data-testid="action-draft-confirm-link">
                                    <Trans>Zur fachlichen Aktion</Trans>
                                </a>
                            ) : (
                                <p className="opacity-70" data-testid="action-draft-no-action">
                                    <Trans>Für diesen Entwurf ist keine fachliche Aktion verknüpft.</Trans>
                                </p>
                            )}

                            <p className="mt-4 text-sm opacity-80">
                                <Trans>
                                    Führe die Aktion im Fachbereich aus und markiere den Entwurf danach als ausgeführt.
                                    Das Portal protokolliert nur die Bestätigung und versendet nichts.
                                </Trans>
                            </p>

                            {mutationError !== null && (
                                <p role="alert" className="alert alert-error mt-2" data-testid="action-draft-mutation-error">
                                    {mutationError.message}
                                </p>
                            )}

                            <div className="mt-2 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    className="btn btn-success"
                                    disabled={isMutating}
                                    data-testid="action-draft-complete"
                                    onClick={() => setPendingAction('complete')}
                                >
                                    <Trans>Als ausgeführt markieren</Trans>
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    disabled={isMutating}
                                    data-testid="action-draft-cancel"
                                    onClick={() => setPendingAction('cancel')}
                                >
                                    <Trans>Entwurf verwerfen</Trans>
                                </button>
                            </div>
                        </div>
                    </section>
                )}

                {pendingAction !== null && (
                    <ModalShell
                        title={pendingAction === 'complete' ? <Trans>Als ausgeführt markieren?</Trans> : <Trans>Entwurf verwerfen?</Trans>}
                        onClose={() => setPendingAction(null)}
                        testId="action-draft-confirm-dialog"
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => setPendingAction(null)}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button
                                    type="button"
                                    className={pendingAction === 'cancel' ? 'btn btn-error' : 'btn btn-success'}
                                    disabled={isMutating}
                                    onClick={async () => {
                                        const action = pendingAction;
                                        setPendingAction(null);
                                        const succeeded = action === 'complete' ? await complete() : await cancel();
                                        if (succeeded) {
                                            showToast('success', action === 'complete' ? t`Entwurf als ausgeführt markiert` : t`Entwurf verworfen`);
                                        }
                                    }}
                                >
                                    {pendingAction === 'complete' ? <Trans>Als ausgeführt markieren</Trans> : <Trans>Entwurf verwerfen</Trans>}
                                </button>
                            </div>
                        }
                    >
                        {pendingAction === 'complete' ? (
                            <p><Trans>Bestätige erst, wenn du die Aktion im Fachbereich wirklich ausgeführt hast. Das Portal protokolliert nur die Bestätigung und versendet nichts.</Trans></p>
                        ) : (
                            <p><Trans>Der Entwurf wird als abgebrochen markiert. Es wird keine Nachricht versendet. Dieser Schritt kann nicht rückgängig gemacht werden.</Trans></p>
                        )}
                    </ModalShell>
                )}
            </div>
        </PageLayout>
    );
}

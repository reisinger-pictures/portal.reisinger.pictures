import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useId, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { ActionDraft, ActionDraftDetail } from '../../api';
import { hasManagementAccess } from '../../logic/permissionsPolicy';
import { usePermissions } from '../../logic/usePermissions';
import {
    ACTION_DRAFT_ACTION_VALUES,
    actionDraftActionLabel,
    actionDraftDisplayStatus,
    actionDraftExcerpt,
    actionDraftStatusLabel,
    formatActionDraftDate,
    isExecutedActionDraft,
    useActionDrafts,
} from '../../logic/useActionDrafts';
import EmptyState from '../components/EmptyState';
import ModalShell from '../components/ModalShell';
import { useGuardedClose } from '../components/ModalConfirmContext';
import PageLayout from '../components/PageLayout';
import { useUI } from '../components/UIContext';

/** Schemas are factories: Lingui's `t` must never run at module scope. */
const createDraftFormSchema = () => z.object({
    action: z.enum(ACTION_DRAFT_ACTION_VALUES),
    summary: z.string().trim().min(1, t`Bitte gib eine Zusammenfassung ein.`),
    payload: z.string().refine(value => parsePayload(value) !== null, t`Bitte gib ein gültiges JSON-Objekt ein.`),
});
type DraftFormValues = z.infer<ReturnType<typeof createDraftFormSchema>>;

function isJsonObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePayload(value: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(value);
        return isJsonObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function errorMessage(cause: unknown, fallback: string): string {
    return cause instanceof Error ? cause.message : fallback;
}

/**
 * Compact overview of business-action drafts. Every row deep-links to its own
 * detail page; this list has no inline preview and no send/release surface.
 */
export default function ManagementActionDraftsView() {
    "use no memo";
    const isManagement = hasManagementAccess(usePermissions());
    const { showToast } = useUI();
    const { drafts, error, isLoading, reload, loadDraft, createDraft, updateDraft, deleteDraft } = useActionDrafts(isManagement);

    const formId = useId();
    const [isCreateOpen, setCreateOpen] = useState(false);
    const [editing, setEditing] = useState<ActionDraftDetail | null>(null);
    const [pendingDelete, setPendingDelete] = useState<ActionDraft | null>(null);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    const form = useForm<DraftFormValues>({
        resolver: zodResolver(createDraftFormSchema()),
        defaultValues: { action: 'quote', summary: '', payload: '{}' },
    });
    const errors = form.formState.errors;

    const closeDialog = () => {
        setCreateOpen(false);
        setEditing(null);
        setActionError(null);
    };

    const openCreate = () => {
        setActionError(null);
        form.reset({ action: 'quote', summary: '', payload: '{}' });
        setCreateOpen(true);
    };

    const openEdit = async (draft: ActionDraft) => {
        setActionError(null);
        try {
            const full = await loadDraft(draft.id);
            form.reset({
                // The action is fixed after creation; PUT never changes it.
                action: 'quote',
                summary: full.summary,
                payload: JSON.stringify(full.payload ?? {}, null, 2),
            });
            setEditing(full);
        } catch (cause) {
            setActionError(errorMessage(cause, t`Aktions-Entwurf konnte nicht geladen werden.`));
        }
    };

    const onSubmit = async (values: DraftFormValues) => {
        if (busy) return;
        const payload = parsePayload(values.payload);
        if (payload === null) return;
        setBusy(true);
        setActionError(null);
        try {
            if (editing !== null) {
                await updateDraft(editing.id, { summary: values.summary, payload });
                showToast('success', t`Aktions-Entwurf gespeichert`);
            } else {
                await createDraft({ action: values.action, summary: values.summary, payload });
                showToast('success', t`Aktions-Entwurf erstellt`);
            }
            closeDialog();
        } catch (cause) {
            const message = errorMessage(cause, t`Aktions-Entwurf konnte nicht gespeichert werden.`);
            setActionError(message);
            showToast('error', message);
        } finally {
            setBusy(false);
        }
    };

    const onDelete = async () => {
        if (!pendingDelete || busy) return;
        setBusy(true);
        setActionError(null);
        try {
            await deleteDraft(pendingDelete.id);
            showToast('success', t`Aktions-Entwurf in den Papierkorb verschoben`);
            setPendingDelete(null);
        } catch (cause) {
            const message = errorMessage(cause, t`Aktions-Entwurf konnte nicht in den Papierkorb verschoben werden.`);
            setActionError(message);
            showToast('error', message);
        } finally {
            setBusy(false);
        }
    };

    const dialogOpen = isCreateOpen || editing !== null;
    const requestClose = useGuardedClose(closeDialog, form.formState.isDirty);
    if (!isManagement) return <Navigate to="/" replace/>;
    const pendingDeleteSummary = pendingDelete?.summary ?? '';
    const dialogTitle = editing !== null
        ? <Trans>Aktions-Entwurf bearbeiten</Trans>
        : <Trans>Neuen Aktions-Entwurf erstellen</Trans>;

    return (
        <PageLayout currentView="actions">
            <div className="p-4 md:p-8 w-full max-w-6xl mx-auto flex flex-col gap-6" data-testid="action-drafts-view">
                <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                        <h1 className="text-3xl font-bold"><Trans>Aktions-Entwürfe</Trans></h1>
                        <p className="mt-2 opacity-80">
                            <Trans>
                                Vorbereitete fachliche Aktionen. Öffne einen Entwurf, um die Angaben zu prüfen und die
                                Aktion im passenden Fachbereich auszuführen.
                            </Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-primary shrink-0" onClick={openCreate}>
                        <Trans>Entwurf erstellen</Trans>
                    </button>
                </header>

                {actionError && !dialogOpen && !pendingDelete && <p role="alert" className="alert alert-error">{actionError}</p>}
                {error && (
                    <div role="alert" className="alert alert-error flex flex-wrap items-center justify-between gap-3">
                        <Trans>Aktions-Entwürfe konnten nicht geladen werden.</Trans>
                        <button type="button" className="btn btn-outline min-h-11" onClick={() => void reload()}>
                            <Trans>Erneut versuchen</Trans>
                        </button>
                    </div>
                )}

                {isLoading && <p role="status"><Trans>Aktions-Entwürfe werden geladen …</Trans></p>}
                {!isLoading && !error && drafts.length === 0 && (
                    <EmptyState
                        icon="mdi--file-document-edit-outline"
                        title={t`Noch keine Aktions-Entwürfe vorhanden.`}
                        message={t`Bereite eine fachliche Aktion vor, ohne sie bereits auszuführen.`}
                    >
                        <button type="button" className="btn btn-primary mt-4 min-h-11" onClick={openCreate}>
                            <Trans>Entwurf erstellen</Trans>
                        </button>
                    </EmptyState>
                )}

                {!isLoading && !error && drafts.length > 0 && (
                    <>
                    <div className="md:hidden space-y-3">
                        {drafts.map(draft => {
                            const summary = draft.summary;
                            const executed = isExecutedActionDraft(draft);
                            const cancelled = actionDraftDisplayStatus(draft) === 'cancelled';
                            const readOnly = executed || cancelled;
                            const excerpt = actionDraftExcerpt(draft.payload_excerpt ?? summary) || '—';
                            return (
                                <article key={draft.id} className="card bg-base-100 border border-base-300" data-testid="action-draft-card">
                                    <div className="card-body gap-3">
                                        <div className="flex items-start justify-between gap-3">
                                            <div>
                                                <h2 className="font-bold">{summary}</h2>
                                                <p className="text-sm opacity-70">{actionDraftActionLabel(draft.action)} · {formatActionDraftDate(draft.created_at)}</p>
                                            </div>
                                            <span className={`badge ${executed ? 'badge-success' : cancelled ? 'badge-ghost' : 'badge-warning'}`}>
                                                {actionDraftStatusLabel(actionDraftDisplayStatus(draft))}
                                            </span>
                                        </div>
                                        <p className="text-sm break-words">{excerpt}</p>
                                        <div className="flex flex-wrap gap-2">
                                            <Link to={`/aktionen/${draft.id}`} className="btn btn-sm btn-outline min-h-11" aria-label={t`Aktions-Entwurf ${summary} öffnen`}>
                                                <Trans>Öffnen</Trans>
                                            </Link>
                                            {!readOnly && (
                                                <>
                                                    <button type="button" className="btn btn-sm btn-outline min-h-11" aria-label={t`Aktions-Entwurf ${summary} bearbeiten`} onClick={() => void openEdit(draft)}>
                                                        <Trans>Bearbeiten</Trans>
                                                    </button>
                                                    <button type="button" className="btn btn-sm btn-error min-h-11" aria-label={t`Aktions-Entwurf ${summary} in den Papierkorb verschieben`} onClick={() => { setActionError(null); setPendingDelete(draft); }}>
                                                        <Trans>In Papierkorb verschieben</Trans>
                                                    </button>
                                                </>
                                            )}
                                            {cancelled && <span className="text-sm opacity-70"><Trans>Abgebrochen</Trans></span>}
                                        </div>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                    <div className="hidden md:block overflow-x-auto">
                        <table className="table table-zebra table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Aktion</Trans></th>
                                    <th><Trans>Zusammenfassung</Trans></th>
                                    <th><Trans>Status</Trans></th>
                                    <th><Trans>Erstellt</Trans></th>
                                    <th><Trans>Erstellt von</Trans></th>
                                    <th><Trans>Auszug</Trans></th>
                                    <th><Trans>Aktionen</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {drafts.map(draft => {
                                    const summary = draft.summary;
                                    const executed = isExecutedActionDraft(draft);
                                    const cancelled = actionDraftDisplayStatus(draft) === 'cancelled';
                                    const readOnly = executed || cancelled;
                                    const excerpt = actionDraftExcerpt(draft.payload_excerpt ?? summary) || '—';
                                    return (
                                        <tr key={draft.id} data-testid="action-draft-row">
                                            <td>{actionDraftActionLabel(draft.action)}</td>
                                            <td>
                                                <Link
                                                    to={`/aktionen/${draft.id}`}
                                                    className="link link-primary font-bold break-words"
                                                    data-testid="action-draft-summary-link"
                                                >
                                                    {summary}
                                                </Link>
                                            </td>
                                            <td>
                                                <span className={`badge ${executed ? 'badge-success' : cancelled ? 'badge-ghost' : 'badge-warning'}`}>
                                                    {actionDraftStatusLabel(actionDraftDisplayStatus(draft))}
                                                </span>
                                            </td>
                                            <td>{formatActionDraftDate(draft.created_at)}</td>
                                            <td className="break-all">{draft.created_by_label ?? '—'}</td>
                                            <td className="max-w-64 text-sm opacity-70" data-testid="action-draft-excerpt">
                                                {excerpt}
                                            </td>
                                            <td>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <Link
                                                        to={`/aktionen/${draft.id}`}
                                                    className="btn btn-sm btn-outline min-h-11"
                                                        data-testid="action-draft-open-link"
                                                        aria-label={t`Aktions-Entwurf ${summary} öffnen`}
                                                    >
                                                        <Trans>Öffnen</Trans>
                                                    </Link>
                                                    {cancelled && (
                                                        <span className="text-sm opacity-70" data-testid="action-draft-cancelled-hint">
                                                            <Trans>Abgebrochen</Trans>
                                                        </span>
                                                    )}
                                                    {!readOnly && (
                                                        <>
                                                            <button
                                                                type="button"
                                                                className="btn btn-sm btn-outline min-h-11"
                                                                aria-label={t`Aktions-Entwurf ${summary} bearbeiten`}
                                                                onClick={() => void openEdit(draft)}
                                                            >
                                                                <Trans>Bearbeiten</Trans>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="btn btn-sm btn-error min-h-11"
                                                                aria-label={t`Aktions-Entwurf ${summary} in den Papierkorb verschieben`}
                                                                onClick={() => { setActionError(null); setPendingDelete(draft); }}
                                                            >
                                                                <Trans>In Papierkorb verschieben</Trans>
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    </>
                )}

                {dialogOpen && (
                    <ModalShell
                        title={dialogTitle}
                        onClose={closeDialog}
                        isDirty={form.formState.isDirty}
                        testId={editing !== null ? 'action-draft-edit-dialog' : 'action-draft-create-dialog'}
                        boxClassName="max-w-3xl"
                        scrollableBody
                        noValidate
                        onFormSubmit={form.handleSubmit(onSubmit)}
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={requestClose}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="submit" className="btn btn-primary" disabled={busy}>
                                    <Trans>Als Entwurf speichern</Trans>
                                </button>
                            </div>
                        }
                    >
                        {actionError && <p role="alert" className="alert alert-error mb-4">{actionError}</p>}
                        <div className="grid grid-cols-1 gap-4">
                            <div className="form-control max-w-xs">
                                {editing !== null ? (
                                    <span className="label"><span className="label-text font-bold"><Trans>Aktion</Trans></span></span>
                                ) : (
                                    <label className="label" htmlFor={`${formId}-action`}>
                                        <span className="label-text font-bold"><Trans>Aktion</Trans></span>
                                    </label>
                                )}
                                {editing !== null ? (
                                    <p className="font-bold">
                                        {actionDraftActionLabel(editing.action)}
                                    </p>
                                ) : (
                                    <select
                                        id={`${formId}-action`}
                                        className="select select-bordered w-full"
                                        required
                                        {...form.register('action')}
                                    >
                                        {ACTION_DRAFT_ACTION_VALUES.map(action => (
                                            <option key={action} value={action}>{actionDraftActionLabel(action)}</option>
                                        ))}
                                    </select>
                                )}
                            </div>
                            <div className="form-control">
                                <label className="label" htmlFor={`${formId}-summary`}>
                                    <span className="label-text font-bold"><Trans>Zusammenfassung</Trans></span>
                                </label>
                                <input
                                    id={`${formId}-summary`}
                                    type="text"
                                    required
                                    className={`input input-bordered w-full ${errors.summary ? 'input-error' : ''}`}
                                    aria-invalid={Boolean(errors.summary)}
                                    aria-describedby={errors.summary ? `${formId}-summary-error` : undefined}
                                    {...form.register('summary')}
                                />
                                {errors.summary && <span id={`${formId}-summary-error`} role="alert" className="text-error text-sm mt-1">{errors.summary.message}</span>}
                            </div>
                            <div className="form-control">
                                <label className="label" htmlFor={`${formId}-payload`}>
                                    <span className="label-text font-bold"><Trans>Vorbefüllte Angaben</Trans></span>
                                </label>
                                <textarea
                                    id={`${formId}-payload`}
                                    rows={10}
                                    required
                                    className={`textarea textarea-bordered w-full font-mono ${errors.payload ? 'input-error' : ''}`}
                                    placeholder={JSON.stringify({ order_id: 123 })}
                                    aria-invalid={Boolean(errors.payload)}
                                    aria-describedby={errors.payload ? `${formId}-payload-error` : undefined}
                                    {...form.register('payload')}
                                />
                                {errors.payload && <span id={`${formId}-payload-error`} role="alert" className="text-error text-sm mt-1">{errors.payload.message}</span>}
                                <p className="text-sm opacity-70">
                                    <Trans>
                                        Angaben der fachlichen Aktion als JSON-Objekt. Es wird nur der Entwurf gespeichert.
                                    </Trans>
                                </p>
                            </div>
                        </div>
                    </ModalShell>
                )}

                {pendingDelete && (
                    <ModalShell
                        title={<Trans>Aktions-Entwurf in den Papierkorb verschieben</Trans>}
                        onClose={() => { setPendingDelete(null); setActionError(null); }}
                        testId="action-draft-delete-dialog"
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => { setPendingDelete(null); setActionError(null); }}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="button" className="btn btn-error" disabled={busy} onClick={() => void onDelete()}>
                                    <Trans>In Papierkorb verschieben</Trans>
                                </button>
                            </div>
                        }
                    >
                        {actionError && <p role="alert" className="alert alert-error mb-4">{actionError}</p>}
                        <p><Trans>Der Entwurf „{pendingDeleteSummary}“ wird in den Papierkorb verschoben und kann dort wiederhergestellt werden.</Trans></p>
                    </ModalShell>
                )}
            </div>
        </PageLayout>
    );
}

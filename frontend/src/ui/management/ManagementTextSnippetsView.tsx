import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import useSWR from 'swr';
import { fetcher, apiMutate } from '../../api';
import { useUI } from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';
import TextSnippetModal from './components/TextSnippetModal';
import { TextSnippet } from '../../api';
import EmptyState from '../components/EmptyState';
import { sanitizeHtml } from '../../logic/sanitizeHtml';



export default function ManagementTextSnippetsView() {
    const { data: snippets, error, isLoading, mutate } = useSWR<TextSnippet[]>('/api/management/text-snippets', fetcher);
    const { showToast, confirm } = useUI();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingSnippet, setEditingSnippet] = useState<TextSnippet | null>(null);

    const handleSave = async (data: Partial<TextSnippet>) => {
        try {
            if (editingSnippet) {
                await apiMutate(`/api/management/text-snippets/${editingSnippet.id}`, 'PUT', data);
                showToast('success', t`Baustein aktualisiert`);
            } else {
                await apiMutate('/api/management/text-snippets', 'POST', data);
                showToast('success', t`Baustein angelegt`);
            }
            mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
            throw e;
        }
    };

    const openEdit = (s: TextSnippet) => {
        setEditingSnippet(s);
        setIsModalOpen(true);
    };

    const handleDelete = async (id: string) => {
        if (!(await confirm({ title: t`Textbaustein löschen?`, message: t`Möchtest du diesen Baustein wirklich löschen?`, confirmColor: 'error' }))) return;
        try {
            await apiMutate(`/api/management/text-snippets/${id}`, 'DELETE');
            mutate();
            showToast('success', t`Baustein gelöscht`);
        } catch {
            showToast('error', t`Fehler beim Löschen`);
        }
    };

    if (isLoading) return <div className="p-10 flex justify-center"><span className="loading loading-spinner loading-lg"></span></div>;
    if (error) return <div className="p-10"><ErrorMessage message={t`Fehler beim Laden der Textbausteine.`} /></div>;

    return (
        <div className="p-6 md:p-10 max-w-5xl mx-auto w-full">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
                <div>
                    <h1 className="text-4xl font-bold mb-2"><Trans>Textbausteine</Trans></h1>
                    <p className="opacity-70"><Trans>Verwalte Vorlagen für Verträge und Sonderkonditionen.</Trans></p>
                </div>
                <button className="btn btn-primary min-h-11" onClick={() => { setEditingSnippet(null); setIsModalOpen(true); }}>+ <Trans>Neuer Baustein</Trans></button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {snippets?.map(s => {
                    // Lingui requires a variable inside t`…`.
                    const title = s.title;
                    return (
                    <div key={s.id} className="card bg-base-100 border border-base-300 shadow-sm">
                        <div className="card-body p-5">
                            <div className="flex justify-between items-start">
                                <h2 className="card-title text-primary">{s.title}</h2>
                                <div className="flex gap-1">
                                    <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11" aria-label={t`Bearbeiten: ${title}`} title={t`Bearbeiten`} onClick={() => openEdit(s)}><span className="iconify mdi--pencil text-base"></span></button>
                                    <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error" aria-label={t`Löschen: ${title}`} onClick={() => handleDelete(s.id)} title={t`Löschen`}><span className="iconify mdi--trash-can text-base"></span></button>
                                </div>
                            </div>
                            {s.shortcut && <code className="text-sm bg-base-200 p-1 rounded w-fit mt-1">/{s.shortcut}</code>}
                            <div className="mt-4 p-3 bg-base-200/50 rounded-box border border-base-300 opacity-80 text-sm line-clamp-3 prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: sanitizeHtml(s.content_html) }}></div>
                        </div>
                    </div>
                    );
                })}
                {snippets?.length === 0 && (
                    <EmptyState title={t`Keine Textbausteine vorhanden.`} className="col-span-full py-12 border-dashed" />
                )}
            </div>
            <TextSnippetModal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} editingSnippet={editingSnippet} onSave={handleSave} />
        </div>
    );
}
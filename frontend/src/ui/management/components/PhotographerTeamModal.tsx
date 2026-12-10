import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import useSWR from 'swr';
import { fetcher, apiMutate } from '../../../api';
import { useUI } from '../../components/UIContext';
import ModalShell from '../../components/ModalShell';
import { Gallery, GalleryGroup } from '../../../logic/useGalleries';
import { UserDetailed } from '../../../logic/useUsers';

interface Props {
    isOpen: boolean;
    onClose: () => void;
    item: Gallery | GalleryGroup | null;
    isGroup: boolean;
    onUpdateState: () => void;
}

export default function PhotographerTeamModal({ isOpen, onClose, item, isGroup, onUpdateState }: Props) {
    const { data: response, isLoading, mutate } = useSWR<{data: UserDetailed[]} | UserDetailed[]>('/api/management/users', fetcher);
    const { showToast } = useUI();
    const [status, setStatus] = useState<'null' | 'true' | 'false'>('null');
    const [isSaving, setIsSaving] = useState(false);
    const [savingUserIds, setSavingUserIds] = useState<string[]>([]);

    const users = Array.isArray(response) ? response : response?.data;

    const [prevItemId, setPrevItemId] = useState<string | null>(null);

    if (item && item.id !== prevItemId) {
        setPrevItemId(item.id);
        setStatus(item.restricted_photographers === null ? 'null' : (item.restricted_photographers ? 'true' : 'false'));
    } else if (!item && prevItemId !== null) {
        setPrevItemId(null);
    }

    if (!isOpen || !item) return null;
    if (isLoading) return <div className="flex justify-center p-8"><span className="loading loading-spinner loading-lg"></span></div>;

    const photographers = users?.filter(u => u.is_photographer && !u.is_super_admin) || [];
    const isEffectivelyRestricted = status === 'true' || (status === 'null' && item.effective_restricted_photographers);

    const handleStatusChange = async (newStatus: 'null' | 'true' | 'false') => {
        const previousStatus = status;
        setStatus(newStatus);
        setIsSaving(true);
        const val = newStatus === 'null' ? null : newStatus === 'true';
        const endpoint = isGroup ? `/api/management/gallery-groups/${item.id}` : `/api/management/galleries/${item.id}`;
        try {
            await apiMutate(endpoint, 'PUT', { name: item.name, restricted_photographers: val });
            onUpdateState();
            showToast('success', t`Status gespeichert`);
        } catch (e: unknown) {
            setStatus(previousStatus);
            showToast('error', e instanceof Error ? e.message : 'Fehler beim Speichern');
        } finally {
            setIsSaving(false);
        }
    };

    const toggleAccess = async (userId: string, hasAccess: boolean) => {
        const endpoint = isGroup ? `/api/management/gallery-groups/${item.id}/sync-photographers` : `/api/management/galleries/${item.id}/sync-photographers`;
        setSavingUserIds(ids => ids.includes(userId) ? ids : [...ids, userId]);
        try {
            await apiMutate(endpoint, 'POST', { user_id: userId, action: hasAccess ? 'detach' : 'attach' });
            mutate();
            showToast('success', hasAccess ? t`Zugriff entfernt` : t`Zugriff erteilt`);
        } catch(e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
        } finally {
            setSavingUserIds(ids => ids.filter(id => id !== userId));
        }
    };

    return (
        // Migrated onto the shell's bounded layout. The gallery line and the
        // access-status select are the head: they stay put while the list moves
        // below them — a select that scrolls away is a select you cannot change.
        // The bound is named (`height="80vh"`) rather than stacked, so 80vh does
        // not fight the shell's 90vh default in the stylesheet.
        <ModalShell
            title={<Trans>Fotografen-Team</Trans>}
            icon="mdi--camera-account"
            onClose={onClose}
            boxClassName="max-w-2xl"
            height="80vh"
            scrollableBody
            bodyClassName={isEffectivelyRestricted ? 'border border-base-300 rounded-box p-2' : ''}
            bodyHead={
                <>
                    <p className="text-sm opacity-70 mb-4">{isGroup ? <Trans>Ordner</Trans> : <Trans>Galerie</Trans>}: <strong>{item.name}</strong></p>

                    <div className="form-control w-full mb-6">
                        <label className="label" htmlFor="photographer-access-status"><span className="label-text font-bold"><Trans>Zugriffs-Status (Fotografen)</Trans></span></label>
                        <select id="photographer-access-status" className="select select-bordered w-full" value={status} onChange={e => handleStatusChange(e.target.value as 'null' | 'true' | 'false')} disabled={isSaving} aria-busy={isSaving}>
                            <option value="null">{t`Erben (Aktuell:`} {item.effective_restricted_photographers ? t`Restriktiv` : t`Offen`})</option>
                            <option value="false"><Trans>Offen (Jeder Fotograf hat Zugriff)</Trans></option>
                            <option value="true"><Trans>Restriktiv (Nur zugewiesene Fotografen)</Trans></option>
                        </select>
                    </div>
                </>
            }
        >
                {isEffectivelyRestricted ? (
                    <div className="flex flex-col gap-1">
                        {isLoading ? (
                            <div className="flex justify-center p-8"><span className="loading loading-spinner"></span></div>
                        ) : (
                            photographers.map(u => {
                                const hasAccess = isGroup
                                    ? u.photographer_gallery_groups?.some(g => g.id === item.id)
                                    : u.photographer_galleries?.some(g => g.id === item.id);
                                const name = u.name;
                                return (
                                    <div key={u.id} className="flex items-center justify-between p-2 hover:bg-base-200 rounded">
                                        <div>
                                            <div className="font-bold">{u.name}</div>
                                            <div className="text-sm opacity-70">{u.email}</div>
                                        </div>
                                        <button
                                            type="button"
                                            className={`btn btn-sm w-28 ${hasAccess ? 'btn-error btn-outline' : 'btn-primary'}`}
                                            disabled={savingUserIds.includes(u.id)}
                                            aria-label={hasAccess ? t`Zugriff für ${name} entfernen` : t`Zugriff für ${name} erteilen`}
                                            onClick={() => toggleAccess(u.id, !!hasAccess)}
                                        >
                                            {hasAccess ? <Trans>Entfernen</Trans> : <Trans>Hinzufügen</Trans>}
                                        </button>
                                    </div>
                                );
                            })
                        )}
                    </div>
                ) : (
                    <div className="alert alert-info shadow-sm">
                        <span className="iconify mdi--information text-xl"></span>
                        <span><Trans>Dieser Bereich ist aktuell für <strong>alle Fotografen</strong> freigegeben. Du musst keine expliziten Zuweisungen vornehmen.</Trans></span>
                    </div>
                )}
        </ModalShell>
    );
}

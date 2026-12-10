import useSWR from 'swr';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from '../components/ErrorMessage';
import { fetcher, apiMutate } from '../../api';
import PageLayout from '../components/PageLayout';
import { useUI } from '../components/UIContext';

interface PrefItem {
    id: string;
    name: string;
    type: 'gallery' | 'group';
    gallery_type?: 'selection' | 'delivery';
    wants_notifications: boolean;
}

interface PreferencesData {
    galleries: PrefItem[];
    groups: PrefItem[];
}

export default function ClientNotificationsView() {
    const { data, error, isLoading, mutate } = useSWR<PreferencesData>('/api/notifications/preferences', fetcher);
    const { showToast } = useUI();

    const toggleOptIn = async (id: string, type: 'gallery' | 'group', currentValue: boolean) => {
        const endpoint = type === 'gallery' ? `/api/galleries/${id}/opt-in` : `/api/gallery-groups/${id}/opt-in`;

        // Optimistic UI update with fresh nested objects; the SWR cache value
        // must never be mutated in place before `mutate` broadcasts it.
        if (data) {
            const nextData: PreferencesData = type === 'gallery'
                ? {
                    ...data,
                    galleries: data.galleries.map(item => (
                        item.id === id ? {...item, wants_notifications: !currentValue} : item
                    )),
                }
                : {
                    ...data,
                    groups: data.groups.map(item => (
                        item.id === id ? {...item, wants_notifications: !currentValue} : item
                    )),
                };
            mutate(nextData, false);
        }

        try {
            await apiMutate(endpoint, 'POST', { wants_notifications: !currentValue });
            mutate();
        } catch {
            showToast('error', t`Fehler beim Speichern der Einstellung.`);
            mutate();
        }
    };

    if (isLoading) return <PageLayout><div className="flex h-full items-center justify-center"><span className="loading loading-spinner loading-lg"></span></div></PageLayout>;
    if (error || !data) return <PageLayout><div className="p-8"><ErrorMessage message={t`Daten konnten nicht geladen werden.`} /></div></PageLayout>;

    const hasNoAccess = data.galleries.length === 0 && data.groups.length === 0;

    return (
        <PageLayout currentView="notifications">
            <div className="container mx-auto p-4 md:p-8 max-w-4xl">
                <h1 className="text-3xl font-bold mb-2 flex items-center gap-2">
                    <span className="iconify mdi--bell-ring text-primary"></span> <Trans>Benachrichtigungen</Trans>
                </h1>
                <p className="opacity-70 mb-8"><Trans>Verwalte hier, für welche Galerien und Ordner du E-Mail-Updates erhalten möchtest.</Trans></p>

                {hasNoAccess ? (
                    <div className="alert shadow-sm bg-base-100 border border-base-300">
                        <span className="iconify mdi--information text-xl"></span>
                        <span><Trans>Du bist aktuell keinen speziellen Ordnern oder privaten Galerien zugewiesen.</Trans></span>
                    </div>
                ) : (
                    <div className="space-y-8">
                        {data.groups.length > 0 && (
                            <div>
                                <h2 className="text-xl font-bold mb-4 flex items-center gap-2 border-b border-base-300 pb-2">
                                    <span className="iconify mdi--folder-multiple text-primary"></span> <Trans>Abonnierte Ordner (Meta-Galerien)</Trans>
                                </h2>
                                <div className="bg-base-100 rounded-box border border-base-300 shadow-sm overflow-hidden">
                                    {data.groups.map(group => {
                                        const groupName = group.name;
                                        return (
                                            <div key={group.id} className="flex justify-between items-center p-4 border-b border-base-300 last:border-b-0 hover:bg-base-200/50 transition-colors">
                                                <label htmlFor={`notification-group-${group.id}`} className="cursor-pointer min-h-11 flex flex-col justify-center">
                                                    <div className="font-bold text-lg">{groupName}</div>
                                                    <div className="text-sm opacity-70"><Trans>Benachrichtigt bei neuen Galerien in diesem Ordner.</Trans></div>
                                                </label>
                                                <input
                                                    id={`notification-group-${group.id}`}
                                                    type="checkbox"
                                                    className="toggle toggle-primary"
                                                    aria-label={t`Benachrichtigungen für Ordner ${groupName}`}
                                                    checked={group.wants_notifications}
                                                    onChange={() => toggleOptIn(group.id, 'group', group.wants_notifications)}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {data.galleries.length > 0 && (
                            <div>
                                <h2 className="text-xl font-bold mb-4 flex items-center gap-2 border-b border-base-300 pb-2">
                                    <span className="iconify mdi--image-multiple text-primary"></span> <Trans>Abonnierte Einzel-Galerien</Trans>
                                </h2>
                                <div className="bg-base-100 rounded-box border border-base-300 shadow-sm overflow-hidden">
                                    {data.galleries.map(gallery => {
                                        const galleryName = gallery.name;
                                        return (
                                            <div key={gallery.id} className="flex justify-between items-center p-4 border-b border-base-300 last:border-b-0 hover:bg-base-200/50 transition-colors">
                                                <label htmlFor={`notification-gallery-${gallery.id}`} className="cursor-pointer min-h-11 flex flex-col justify-center">
                                                    <div className="font-bold text-lg flex items-center gap-2">
                                                        {galleryName}
                                                        <span className="badge badge-sm badge-ghost">{gallery.gallery_type === 'selection' ? t`Auswahl` : t`Download`}</span>
                                                    </div>
                                                    <div className="text-sm opacity-70"><Trans>Benachrichtigt bei neuen Fotos in dieser Galerie.</Trans></div>
                                                </label>
                                                <input
                                                    id={`notification-gallery-${gallery.id}`}
                                                    type="checkbox"
                                                    className="toggle toggle-primary"
                                                    aria-label={t`Benachrichtigungen für Galerie ${galleryName}`}
                                                    checked={gallery.wants_notifications}
                                                    onChange={() => toggleOptIn(gallery.id, 'gallery', gallery.wants_notifications)}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </PageLayout>
    );
}

import {useEffect, useRef, useState} from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from './components/ErrorMessage';
import {Link, useNavigate, useParams} from 'react-router-dom';
import useSWR from 'swr';
import {fetcher} from '../api';
import {Photo} from '../logic/useGallery';
import {useAuth} from '../logic/useAuth';
import {usePermissions} from '../logic/usePermissions';
import {usePhoto} from '../logic/usePhoto';
import PageLayout from './components/PageLayout';
import IptcMetadataEditor from './components/IptcMetadataEditor';
import { IptcData } from '../logic/usePhoto';
import ResponsiveImage from './components/ResponsiveImage';
import PhotoHistoryModal from './components/PhotoHistoryModal';
import { useUI } from './components/UIContext';
import { useAI } from '../logic/useAI';
import LicenseSelectorCard from './client/components/LicenseSelectorCard';
import VolumeLicensingCard from './client/components/VolumeLicensingCard';
import {useLicensingModeStatus} from '../logic/useLicensingMode';
import { BreadcrumbItem } from '../api';

interface PhotoContextData {
    photo: Photo;
    breadcrumbs: BreadcrumbItem[];
    downloads_count: number;
    // FS-03: visible neighbours in gallery listing order (id desc), or null
    // at the ends of the gallery. Absent on older payloads.
    previous_photo_id?: string | null;
    next_photo_id?: string | null;
}

export default function PhotoDetailView() {
    const {id} = useParams<{ id: string }>();
    const navigate = useNavigate();
    const {user} = useAuth();
    const {isSuperAdmin, isAdmin, isPhotographer, canEditMetadata} = usePermissions();
    const {updateMetadata, deletePhoto} = usePhoto();
    const { isAvailable, generateMetadata } = useAI();
    const { showToast, confirm } = useUI();
    const {data, error, isLoading, mutate} = useSWR<PhotoContextData>(id ? '/api/photos/' + id + '/context' : null, fetcher);

    const [iptcData, setIptcData] = useState<IptcData>({});
    const [saving, setSaving] = useState(false);
    const [isHistoryOpen, setIsHistoryOpen] = useState(false);
    const [prevPhotoId, setPrevPhotoId] = useState<string | undefined>(undefined);
    const [aiContext, setAiContext] = useState('');
    const [isAiGenerating, setIsAiGenerating] = useState(false);
    const licensingMode = useLicensingModeStatus(data?.photo.gallery_id);

    const photoId = data?.photo?.id;
    if (photoId && photoId !== prevPhotoId) {
        setPrevPhotoId(photoId);
        setIptcData({
            title: data.photo.title || '',
            description: data.photo.description || '',
            artist: data.photo.artist || '',
            headline: data.photo.headline || '',
            keywords: data.photo.keywords || '',
            location: data.photo.location || '',
            city: data.photo.city || '',
            state: data.photo.state || '',
            country: data.photo.country || '',
            iso_country: data.photo.iso_country || '',
            is_editorial_only: data.photo.is_editorial_only || false,
            effective_is_editorial_only: data.photo.effective_is_editorial_only || false
        });
    }

    // FS-03: arrow-key navigation within the gallery. Typing in a metadata
    // field (incl. the IPTC editor and the AI context) must never navigate.
    const previousPhotoId = data?.previous_photo_id ?? null;
    const nextPhotoId = data?.next_photo_id ?? null;
    useEffect(() => {
        if (!previousPhotoId && !nextPhotoId) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (isHistoryOpen) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
            if (e.key === 'ArrowLeft' && previousPhotoId) navigate('/photos/' + previousPhotoId);
            if (e.key === 'ArrowRight' && nextPhotoId) navigate('/photos/' + nextPhotoId);
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [previousPhotoId, nextPhotoId, isHistoryOpen, navigate]);

    // FS-03: swipe on the main image (touch counterpart to the arrow keys).
    const touchStartXRef = useRef<number | null>(null);
    const handleTouchStart = (e: React.TouchEvent) => {
        touchStartXRef.current = e.touches[0]?.clientX ?? null;
    };
    const handleTouchEnd = (e: React.TouchEvent) => {
        const startX = touchStartXRef.current;
        touchStartXRef.current = null;
        if (startX === null) return;
        const deltaX = (e.changedTouches[0]?.clientX ?? startX) - startX;
        if (deltaX <= -50 && nextPhotoId) navigate('/photos/' + nextPhotoId);
        else if (deltaX >= 50 && previousPhotoId) navigate('/photos/' + previousPhotoId);
    };

    if (isLoading) return <PageLayout><div className="flex h-full items-center justify-center"><span role="status" className="flex flex-col items-center gap-3"><span className="loading loading-spinner loading-lg"></span><span><Trans>Wird geladen …</Trans></span></span></div></PageLayout>;
    // FS-09: the error state names the next step (back / retry) instead of
    // only stating that loading or permission may have failed.
    if (error || !data) return <PageLayout><div className="p-8"><ErrorMessage message={t`Foto konnte nicht geladen werden oder keine Berechtigung.`} /><div className="form-actions mt-4"><button type="button" className="btn btn-outline min-h-11" onClick={() => navigate('/')}><Trans>Zurück zum Dashboard</Trans></button><button type="button" className="btn btn-primary min-h-11" onClick={() => void mutate()}><Trans>Erneut versuchen</Trans></button></div></div></PageLayout>;

    const {photo, breadcrumbs} = data;
    const isPhotographerUser = isSuperAdmin || isAdmin || (isPhotographer && data?.photo && (user?.my_galleries?.some(g => g.id === data.photo.gallery_id) || user?.photographer_galleries?.some(g => g.id === data.photo.gallery_id)));
    const canEdit = isPhotographerUser || ((canEditMetadata || user?.transient_meta_galleries?.includes(data?.photo?.gallery_id)) && data?.photo?.gallery?.allow_client_metadata_edit);

    const galleryDefaults = data?.photo?.gallery
        ? [data.photo.gallery.default_title, data.photo.gallery.default_description, data.photo.gallery.default_keywords]
            .filter(Boolean)
            .join(' | ')
        : '';

    // A deep link or reload enters at history index 0, where navigate(-1)
    // would leave the app or do nothing. Fall back to the gallery named in
    // the breadcrumbs, else the dashboard (FS-02).
    const galleryCrumb = [...breadcrumbs].reverse().find(bc => bc.type === 'gallery' && bc.full_path);
    const galleryName = galleryCrumb?.name || '';
    const backTarget = galleryCrumb ? '/' + galleryCrumb.full_path : '/';
    const historyState = window.history.state as { idx?: unknown } | null;
    const hasInAppHistory = typeof historyState?.idx === 'number' && historyState.idx > 0;
    const backLabel = hasInAppHistory
        ? t`Zurück zur vorherigen Seite`
        : galleryCrumb
            ? t`Zurück zu ${galleryName}`
            : t`Zurück zum Dashboard`;
    // Lingui extracts `${variable}`, not member expressions or calls.
    const downloadsCount = data.downloads_count;
    const starRating = Number(photo.rating);

    const handleBack = () => {
        if (hasInAppHistory) navigate(-1);
        else navigate(backTarget);
    };

    const handleSaveMeta = async () => {
        setSaving(true);
        try {
            await updateMetadata(photo.id, iptcData);
            await mutate();
            showToast('success', t`Metadaten gespeichert`);
        } catch {
            showToast('error', t`Fehler beim Speichern.`);
        }
        setSaving(false);
    };

    const handleDelete = async () => {
        if (!(await confirm({ title: t`Bild löschen?`, message: t`Möchtest du dieses Bild wirklich endgültig löschen?`, confirmText: t`Löschen`, confirmColor: 'error' }))) return;
        try {
            await deletePhoto(photo.id);
            handleBack();
        } catch {
            showToast('error', t`Fehler beim Löschen`);
        }
    };

    const handleAiGenerate = async () => {
        setIsAiGenerating(true);
        try {
            const result = await generateMetadata(photo.id, galleryDefaults, aiContext);
            setIptcData(prev => ({
                ...prev,
                title: result.title || prev.title,
                description: result.description || prev.description,
                keywords: result.keywords || prev.keywords,
                location: result.location || prev.location
            }));
            showToast('success', t`KI-Vorschlag geladen — jetzt prüfen und speichern.`);
        } catch {
            showToast('error', t`KI-Generierung fehlgeschlagen.`);
        }
        setIsAiGenerating(false);
    };

    return (
        <PageLayout>
            <div className="container mx-auto p-4 md:p-8">
                <div className="flex items-center mb-6 gap-4">
                    <button type="button" onClick={handleBack} aria-label={backLabel} className="btn btn-circle btn-ghost shrink-0"><span aria-hidden="true" className="iconify mdi--arrow-left text-2xl"></span></button>
                    <div className="text-sm breadcrumbs flex-1 overflow-hidden whitespace-nowrap">
                        <ul>
                            <li><Link to="/"><Trans>Dashboard</Trans></Link></li>
                            {breadcrumbs.map((bc, idx) => (
                                <li key={idx}>
                                    {bc.type === 'gallery' && bc.full_path ? <Link to={'/' + bc.full_path} title={bc.name} className="font-semibold text-base-content opacity-80 hover:opacity-100">{bc.name}</Link> : <span className="opacity-70" title={bc.name}>{bc.name}</span>}
                                </li>
                            ))}
                            <li className="truncate max-w-48 opacity-50"><Trans>Bilddetails</Trans></li>
                        </ul>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 mb-6">
                    <h1 className="text-2xl font-bold">{photo.title || t`Bilddetails`}</h1>
                    {data.downloads_count > 0 && (
                        <span className="badge badge-ghost font-normal"><span className="iconify mdi--download mr-1"></span>{t`${downloadsCount} Downloads`}</span>
                    )}
                </div>

                <div className="flex flex-col gap-8 items-start">
                    <div className="w-full flex flex-col gap-4">
                        {/* FS-07: the main image is the LCP element — eager +
                            high priority with the responsive srcset instead of
                            the lazy thumbnail default; the box only reserves
                            the full height from md up. */}
                        <div className="bg-base-200 rounded-box flex items-center justify-center p-4 min-h-64 md:min-h-96 overflow-hidden" onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd}>
                            <ResponsiveImage src={photo.url} srcSet={photo.srcset} loading="eager" fetchPriority="high" alt={photo.title || photo.filename || t`Bild`} containerClassName="flex items-center justify-center w-full h-full min-h-64 md:min-h-96 bg-transparent" className="max-w-full h-auto max-h-screen object-contain rounded drop-shadow-xl" />
                        </div>
                        {(previousPhotoId || nextPhotoId) && (
                            <div className="flex items-center justify-between gap-3">
                                <button type="button" disabled={!previousPhotoId} onClick={() => previousPhotoId && navigate('/photos/' + previousPhotoId)} aria-label={t`Vorheriges Bild`} className="btn btn-outline min-h-11 min-w-11">
                                    <span className="iconify mdi--chevron-left text-xl" aria-hidden="true"></span><span className="hidden sm:inline"><Trans>Vorheriges Bild</Trans></span>
                                </button>
                                <button type="button" disabled={!nextPhotoId} onClick={() => nextPhotoId && navigate('/photos/' + nextPhotoId)} aria-label={t`Nächstes Bild`} className="btn btn-outline min-h-11 min-w-11">
                                    <span className="hidden sm:inline"><Trans>Nächstes Bild</Trans></span><span className="iconify mdi--chevron-right text-xl" aria-hidden="true"></span>
                                </button>
                            </div>
                        )}
                        {/* FS-15: an existing rating/comment is visible here
                            instead of only inside the selection grid/lightbox;
                            changing it happens in the selection gallery. */}
                        {(Number(photo.rating) > 0 || photo.comment) && (
                            <div className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                                <h2 className="font-bold flex items-center gap-2"><span className="iconify mdi--star text-primary"></span><Trans>Bewertung</Trans></h2>
                                {Number(photo.rating) > 0 && (
                                    <p className="mt-1">{t`${starRating} von 5 Sternen`}</p>
                                )}
                                {photo.comment && <p className="mt-1 text-sm opacity-80 whitespace-pre-wrap">{photo.comment}</p>}
                                {data.photo.gallery?.type === 'selection' && (
                                    <p className="mt-2 text-sm opacity-70"><Trans>Die Bewertung kannst du in der Auswahl-Galerie ändern.</Trans></p>
                                )}
                            </div>
                        )}
                        {isPhotographerUser && (<div className="form-actions w-full bg-base-100 p-4 rounded-box border border-base-300 shadow-sm mt-2"><button onClick={handleDelete} className="btn btn-outline btn-error shrink-0 whitespace-nowrap"><span className="iconify mdi--trash-can"></span> <Trans>Bild löschen</Trans></button></div>)}
                    </div>

                    <div className="w-full grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
                        {data.photo.gallery?.type === 'delivery' && (
                            licensingMode.isLoading ? (
                                <div
                                    data-testid="licensing-loading"
                                    className="bg-base-100 rounded-box border border-base-300 shadow-sm p-5 md:p-6 flex items-center justify-center min-h-40"
                                >
                                    <span className="loading loading-spinner loading-lg"></span>
                                </div>
                            ) : licensingMode.mode === 'volume_licensing' ? (
                                <VolumeLicensingCard photo={data.photo} onAddToCart={() => {}} />
                            ) : (
                                <LicenseSelectorCard photo={data.photo} />
                            )
                        )}
                        <IptcMetadataEditor data={iptcData} onChange={setIptcData} disabled={!canEdit} showArtist={isPhotographerUser} showEditorialFlag={true} capturedAt={data.photo.captured_at}>
                            {canEdit && (
                                <>
                                    <div className="mt-4 p-3 bg-base-200 rounded-box border border-base-300">
                                        <div className="form-actions">
                                            <label htmlFor="photo-ai-context" className="sr-only"><Trans>Zusätzlicher Kontext für KI</Trans></label>
                                            <input
                                                id="photo-ai-context"
                                                type="text"
                                                value={aiContext}
                                                onChange={e => setAiContext(e.target.value)}
                                                placeholder={t`Zusätzlicher Kontext für KI`}
                                                className="input input-sm input-bordered min-h-11"
                                            />
                                            <button
                                                onClick={handleAiGenerate}
                                                disabled={!isAvailable || isAiGenerating}
                                                className="btn btn-sm btn-primary min-h-11"
                                            >
                                                {isAiGenerating ? (
                                                    <span className="loading loading-spinner loading-xs"></span>
                                                ) : (
                                                    <><span className="iconify mdi--auto-fix"></span> <Trans>KI generieren</Trans></>
                                                )}
                                            </button>
                                        </div>
                                        {galleryDefaults && (
                                            <p className="text-xs opacity-50 mt-1"><Trans>Galerie-Kontext: {galleryDefaults}</Trans></p>
                                        )}
                                    </div>
                                    <div className="form-actions mt-6 pt-4 border-t border-base-300">
                                        <button onClick={handleSaveMeta} disabled={saving} className="btn btn-primary">{saving ? <span className="loading loading-spinner"></span> : <Trans>Speichern</Trans>}</button>
                                        {isPhotographerUser && (<button onClick={() => setIsHistoryOpen(true)} className="btn btn-outline" title={t`Änderungshistorie anzeigen`}><span className="iconify mdi--history"></span> <Trans>Historie</Trans></button>)}
                                    </div>
                                </>
                            )}
                        </IptcMetadataEditor>
                    </div>
                </div>
            </div>

            <PhotoHistoryModal photoId={photo.id} isOpen={isHistoryOpen} onClose={() => setIsHistoryOpen(false)} onReverted={async () => {
                const newData = await mutate();
                if (newData?.photo) {
                    setIptcData({
                        title: newData.photo.title || '', description: newData.photo.description || '', artist: newData.photo.artist || '',
                        headline: newData.photo.headline || '', keywords: newData.photo.keywords || '', location: newData.photo.location || '',
                        city: newData.photo.city || '', state: newData.photo.state || '', country: newData.photo.country || '',
                        iso_country: newData.photo.iso_country || '', is_editorial_only: newData.photo.is_editorial_only || false, effective_is_editorial_only: newData.photo.effective_is_editorial_only || false
                    });
                }
            }} />
        </PageLayout>
    );
}

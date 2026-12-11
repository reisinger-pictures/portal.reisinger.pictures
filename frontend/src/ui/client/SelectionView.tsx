import { useGallery, Photo } from '../../logic/useGallery';
import ResponsiveImage from '../components/ResponsiveImage';
import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { usePhotoSwipe } from '../../logic/usePhotoSwipe';
import { createPortal } from 'react-dom';
import DaisyUIRatingBridge from './components/DaisyUIRatingBridge';
import GridPhotoActions from './components/GridPhotoActions';
import { useAuth } from '../../logic/useAuth';
import { apiMutate } from '../../api';
import PageLayout from '../components/PageLayout';
import GalleryHeader from '../components/GalleryHeader';
import { useUI } from '../components/UIContext';
import SelectionFilterBar from './components/SelectionFilterBar';
import EmptyState from '../components/EmptyState';
import NotificationsOptIn from '../components/NotificationsOptIn';

export interface SelectionViewProps {
    galleryData: ReturnType<typeof useGallery>;
}

export default function SelectionView({ galleryData }: SelectionViewProps) {
    const { gallery, photos, isLoading, ratePhoto, size, setSize, isReachingEnd } = galleryData;
    const { user } = useAuth();
    const { showToast, confirm } = useUI();
    const galleryRef = useRef<HTMLDivElement>(null);
    const [finishing, setFinishing] = useState(false);
    // KK-12: after a successful finish the action stays visibly done instead
    // of silently re-enabling for another send.
    const [finishedGalleryId, setFinishedGalleryId] = useState<string | null>(null);
    const finished = gallery !== null && gallery !== undefined && finishedGalleryId === gallery.id;

    const [ratingFilter, setRatingFilter] = useState<string>('all');
    const filteredPhotos = photos.filter((p: Photo) => {
        if (ratingFilter === 'rated') return p.rating && Number(p.rating) > 0;
        if (ratingFilter === 'unrated') return p.rating === null || p.rating === undefined;
        if (ratingFilter === '0') return Number(p.rating) === 0;
        if (ratingFilter === '1') return Number(p.rating) === 1;
        if (ratingFilter === '2') return Number(p.rating) === 2;
        if (ratingFilter === '3') return Number(p.rating) === 3;
        if (ratingFilter === '4') return Number(p.rating) === 4;
        if (ratingFilter === '5') return Number(p.rating) === 5;
        return true;
    });

    // KK-12: visible progress ("3 von 12 bewertet") instead of only the
    // generic subtitle.
    const ratedCount = photos.filter((p: Photo) => Number(p.rating) > 0).length;
    // Lingui extracts `${variable}`; a member expression in <Trans> is rejected
    // by the no-expression-in-message rule.
    const photoCount = photos.length;

    const latestDataRef = useRef({ photos: filteredPhotos, ratePhoto });
    useEffect(() => {
        latestDataRef.current = { photos: filteredPhotos, ratePhoto };
    }, [filteredPhotos, ratePhoto]);

    const handleRatePhoto = async (photoId: string, rating: number, comment: string) => {
        try {
            await latestDataRef.current.ratePhoto(photoId, rating, comment);
            return true;
        } catch (error) {
            if (typeof error === 'object' && error !== null && 'status' in error && error.status === 0) return false;
            showToast('error', error instanceof Error ? error.message : t`Bewertung konnte nicht gespeichert werden.`);
            return false;
        }
    };

    const [currentPhotoId, setCurrentPhotoId] = useState<string | null>(null);
    const currentPhotoInLightbox = currentPhotoId ? filteredPhotos.find((p: Photo) => p.id === currentPhotoId) : null;

    useEffect(() => {
        const handleContextMenu = (e: MouseEvent) => {
            if (e.target instanceof HTMLImageElement) {
                e.preventDefault();
            }
        };
        document.addEventListener('contextmenu', handleContextMenu);
        return () => document.removeEventListener('contextmenu', handleContextMenu);
    }, []);

    usePhotoSwipe({
        galleryRef,
        trigger: `${filteredPhotos.length}-${user?.id}`,
        onInit: (lightbox) => {
            lightbox.on('uiRegister', function () {
                if (user) {
                    lightbox.pswp!.ui!.registerElement({
                        name: 'rating-portal-container',
                        order: 10,
                        isButton: false,
                        appendTo: 'wrapper',
                        html: '<div id="rating-portal-anchor" class="absolute bottom-10 left-1/2 -translate-x-1/2 w-full max-w-xl p-4 z-50 pointer-events-none flex flex-col justify-end"></div>',
                    });
                }
            });

            lightbox.on('change', () => {
                const currPhotoId = lightbox.pswp!.currSlide?.data?.element?.dataset.photoId;
                setCurrentPhotoId(currPhotoId ? currPhotoId : null);
            });

            lightbox.on('afterInit', () => {
                const currPhotoId = lightbox.pswp!.currSlide?.data?.element?.dataset.photoId;
                setCurrentPhotoId(currPhotoId ? currPhotoId : null);
            });

            lightbox.on('close', () => setCurrentPhotoId(null));
            lightbox.on('destroy', () => setCurrentPhotoId(null));

            const handleKeyDown = (e: KeyboardEvent) => {
                if (!user || !lightbox?.pswp?.isOpen) return;
                if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

                const key = parseInt(e.key, 10);
                if (key >= 0 && key <= 5) {
                    const currPhotoId = lightbox.pswp!.currSlide?.data?.element?.dataset.photoId;
                    if (currPhotoId) {
                        const photo = latestDataRef.current.photos.find((p: Photo) => p.id === currPhotoId);
                        handleRatePhoto(currPhotoId, key, photo?.comment || '');
                        lightbox.pswp!.next();
                    }
                }
            };

            lightbox.on('beforeOpen', () => {
                if (user) document.addEventListener('keydown', handleKeyDown);
            });
            lightbox.on('close', () => document.removeEventListener('keydown', handleKeyDown));
            lightbox.on('destroy', () => document.removeEventListener('keydown', handleKeyDown));
        }
    });

    if (!gallery) return null;

    const handleFinishRating = async () => {
        if (!(await confirm({ title: t`Auswahl abschließen?`, message: t`Möchtest du deine Auswahl wirklich abschließen? Der Fotograf wird benachrichtigt.`, confirmText: t`Abschließen`, confirmColor: 'success' }))) return;
        setFinishing(true);
        try {
            await apiMutate('/api/galleries/' + gallery.id + '/finish-rating', 'POST');
            showToast('success', t`Der Fotograf wurde erfolgreich benachrichtigt!`);
            setFinishedGalleryId(gallery.id);
        } catch {
            showToast('error', t`Fehler beim Senden der Benachrichtigung.`);
        }
        setFinishing(false);
    };

    return (
        <PageLayout>
            <div className="container mx-auto p-4 md:p-8 relative">
                <GalleryHeader gallery={gallery} breadcrumbs={galleryData.breadcrumbs} canManage={galleryData.canManage} />
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
                    <div>
                        <h1 className="text-3xl font-bold mb-2">{gallery.name}</h1>
                        <p className="opacity-70"><Trans>Wähle deine Favoriten aus.</Trans></p> 
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3 md:gap-4">
                        {user && (
                            <NotificationsOptIn checked={galleryData.wantsNotifications} onChange={(checked) => galleryData.toggleOptIn(gallery.id, checked)} />
                        )}
                        {user && (
                            <button onClick={handleFinishRating} disabled={finishing || finished} className="btn btn-success text-white">
                                {finishing ? <span className="loading loading-spinner"></span> : <span className="iconify mdi--check-all mr-1"></span>}
                                {finished ? <Trans>Auswahl wurde übermittelt</Trans> : <Trans>Auswahl abschließen</Trans>}
                            </button>
                        )}
                    </div>
                </div>

                {user && photos.length > 0 && (
                    <SelectionFilterBar ratingFilter={ratingFilter} setRatingFilter={setRatingFilter} />
                )}

                {user && photos.length > 0 && (
                    <p role="status" data-testid="selection-progress" className="text-sm opacity-70 mb-4">
                        <Trans>{ratedCount} von {photoCount} bewertet</Trans>
                    </p>
                )}

                {/* FS-13: the fastest rating path (keys 0–5 with auto-advance)
                    must be discoverable without hovering a star. */}
                {user && photos.length > 0 && (
                    <p className="text-sm opacity-70 mb-4">
                        <span className="hidden sm:inline"><Trans>Tasten 1–5: bewerten und weiter; 0: Bewertung zurücksetzen.</Trans></span>
                        <span className="sm:hidden"><Trans>Wischen zum Blättern, Sterne zum Bewerten.</Trans></span>
                    </p>
                )}

                {/* KK-12: an empty filter result is a state, not a blank page. */}
                {!isLoading && photos.length > 0 && filteredPhotos.length === 0 && (
                    <div className="alert bg-base-100 border border-base-300 shadow-sm mb-8 flex flex-col sm:flex-row items-center gap-4">
                        <span className="iconify mdi--filter-remove-outline text-2xl"></span>
                        <span><Trans>Keine Bilder für diesen Filter.</Trans></span>
                        <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={() => setRatingFilter('all')}>
                            <Trans>Alle anzeigen</Trans>
                        </button>
                    </div>
                )}

                {!isLoading && photos.length === 0 && (
                    <EmptyState icon="mdi--image-off-outline" title={t`Noch keine Bilder vorhanden`} message={t`Der Fotograf hat noch keine Bilder für diese Galerie freigegeben.`} className="mb-8" />
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-6" ref={galleryRef}>
                    {filteredPhotos.map((photo: Photo) => (
                        <div key={photo.id} className="card bg-base-200 shadow-xl overflow-hidden relative group border border-base-300">
                            <a href={photo.url}
                               data-pswp-width={photo.width || 2000}
                               data-pswp-height={photo.height || 1333}
                               data-title={photo.title}
                               data-desc={photo.description}
                               data-artist={photo.artist}
                               data-photo-id={photo.id}
                               className="pswp-item block relative aspect-square">
                                <ResponsiveImage src={photo.thumb_url} srcSet={photo.srcset} containerClassName="absolute inset-0 w-full h-full rounded" className="select object-cover w-full h-full select-none hover:scale-105 transition-transform duration-500" draggable={false} alt={photo.title || t`Bild`} />
                            </a>
                            {user ? <GridPhotoActions photo={photo} ratePhoto={handleRatePhoto} /> : <div className="card-body p-4 bg-base-100 flex flex-col items-center gap-3"></div>}
                        </div>
                    ))}
                </div>

                {!isReachingEnd && photos.length > 0 && (
                    <div className="text-center mt-8">
                        <button className="btn btn-outline" onClick={() => setSize(size + 1)}><Trans>Mehr laden</Trans></button>
                    </div>
                )}
            </div>

            {currentPhotoInLightbox && document.getElementById('rating-portal-anchor') && (
                createPortal(
                    <DaisyUIRatingBridge photo={currentPhotoInLightbox} ratePhoto={handleRatePhoto} />,
                    document.getElementById('rating-portal-anchor')!
                )
            )}
        </PageLayout>
    );
}

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import GalleryAccessModal from './components/GalleryAccessModal';
import {useRef, useState} from 'react';
import ErrorMessage from '../components/ErrorMessage';
import {useUI} from '../components/UIContext';
import { usePhotoSwipe } from '../../logic/usePhotoSwipe';
import {useNavigate, useParams, useSearchParams} from 'react-router-dom';
import {useGallery} from '../../logic/useGallery';
import {flattenGroups} from '../../logic/utils';
import {useProtectedGalleries} from '../../logic/useGalleries';
import {useAuth} from '../../logic/useAuth';
import {usePermissions} from '../../logic/usePermissions';
import {useActionDraftPrefill} from '../../logic/useActionDraftPrefill';
import {useLicensingMode} from '../../logic/useLicensingMode';
import EmailComposerModal from './components/EmailComposerModal';
import InviteModal from './components/InviteModal';
import PageLayout from '../components/PageLayout';
import GalleryHeader from '../components/GalleryHeader';
import UploadDropzone from './components/UploadDropzone';
import RatingStatusModal from './components/RatingStatusModal';
import GalleryMetadataDefaultsModal from './components/GalleryMetadataDefaultsModal';
import GalleryModals from '../components/GalleryModals';
import ManagementGalleryActions from './components/ManagementGalleryActions';
import PhotographerTeamModal from './components/PhotographerTeamModal';
import AIBatchEditModal from './components/AIBatchEditModal';
import GalleryCouponsTab from './components/GalleryCouponsTab';
import EmptyState from '../components/EmptyState';

function draftText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function targetsGallery(payload: Record<string, unknown>, slug: string, galleryId: string): boolean {
    return draftText(payload.gallery_slug) === slug || draftText(payload.gallery_id) === galleryId;
}

function inviteTargetsGallery(payload: Record<string, unknown>, slug: string, galleryId: string): boolean {
    const type = draftText(payload.invite_type);
    return type === '' || type === 'gallery' ? targetsGallery(payload, slug, galleryId) : false;
}

// The accessible name of the "open details" action. A helper keeps the
// interpolation a plain variable, which is what the Lingui lint rule requires.
function photoDetailsLabel(photo: {title?: string | null; filename?: string; id: string}): string {
    const name = photo.title || photo.filename || photo.id;
    return t`Details & Metadaten: ${name}`;
}

export default function ManagementGalleryView() {
    const params = useParams();
    const splat = params['*'];
    const slug = splat ? splat.split('/').pop() ?? '' : '';

    const navigate = useNavigate();
    const { gallery, photos, downloadsCount, notified_count, isLoading, isError, size, setSize, isReachingEnd, mutate, breadcrumbs } = useGallery(slug);
    const {tree, updateGallery, deleteGallery} = useProtectedGalleries();
    const {user} = useAuth();
    const {isAdmin, isPhotographer} = usePermissions();
    const {showToast} = useUI();
    const licensingMode = useLicensingMode(gallery?.id);
    const isVolumeLicensing = licensingMode === 'volume_licensing';
    // `?mailDraft=`/`?inviteDraft=` open the real action UI with the draft
    // payload. A wrong action or target is reported, never executed.
    const mailPrefill = useActionDraftPrefill('mailDraft');
    const invitePrefill = useActionDraftPrefill('inviteDraft');
    const [searchParams, setSearchParams] = useSearchParams();
    const activeTab: 'bilder' | 'coupons' =
        isVolumeLicensing && searchParams.get('tab') === 'coupons' ? 'coupons' : 'bilder';
    const setActiveTab = (tab: 'bilder' | 'coupons') => {
        setSearchParams(prev => {
            const updated = new URLSearchParams(prev);
            if (tab === 'bilder') {
                updated.delete('tab');
            } else {
                updated.set('tab', tab);
            }
            return updated;
        });
    };

    const galleryId = gallery?.id ?? '';
    const galleryPath = gallery?.full_path ?? '';
    const mailTargetMatches = targetsGallery(mailPrefill.payload, slug, galleryId)
        || targetsGallery(mailPrefill.payload, galleryPath, galleryId);
    const inviteTargetMatches = inviteTargetsGallery(invitePrefill.payload, slug, galleryId)
        || inviteTargetsGallery(invitePrefill.payload, galleryPath, galleryId);
    const mailPrefillActive = mailPrefill.draft?.action === 'gallery_mail' && mailTargetMatches;
    const invitePrefillActive = invitePrefill.draft?.action === 'invite' && inviteTargetMatches;
    const mailPrefillNotice = mailPrefill.draft !== null && !mailPrefillActive
        ? t`Der Mail-Entwurf gehört zu einer anderen Aktion oder Galerie. Es wurde nichts versendet.`
        : '';
    const invitePrefillNotice = invitePrefill.draft !== null && !invitePrefillActive
        ? t`Der Einladungs-Entwurf gehört zu einer anderen Aktion oder Galerie. Es wurde nichts unternommen.`
        : '';

    const prefillNotices = [
        {param: 'mailDraft', message: mailPrefill.error?.message ?? mailPrefillNotice, clear: mailPrefill.clearParam},
        {param: 'inviteDraft', message: invitePrefill.error?.message ?? invitePrefillNotice, clear: invitePrefill.clearParam},
    ].filter(notice => notice.message !== '');

    const [isGalleryEditModalOpen, setGalleryEditModalOpen] = useState(false);
    const availableGroups = tree ? flattenGroups(tree.groups) : [];

    const galleryRef = useRef<HTMLDivElement>(null);
    const [isMailModalOpen, setIsMailModalOpen] = useState(false);
    const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
    const [showRatingsModal, setShowRatingsModal] = useState(false);
    const [isMetadataModalOpen, setIsMetadataModalOpen] = useState(false);
    const [isAccessModalOpen, setIsAccessModalOpen] = useState(false);
    const [isPhotographerTeamModalOpen, setIsPhotographerTeamModalOpen] = useState(false);
    const [isAIBatchModalOpen, setIsAIBatchModalOpen] = useState(false);

    // Only a completion reached from a matching draft may complete it. A
    // manually opened dialog never inherits a foreign `?mailDraft=`/`?inviteDraft=`.
    const completedMailDraftIdRef = useRef('');
    const completedInviteDraftIdRef = useRef('');
    const closeMailModal = () => {
        setIsMailModalOpen(false);
        if (mailPrefillActive && completedMailDraftIdRef.current !== mailPrefill.draft?.id) {
            showToast('info', t`Der Entwurf wurde nicht ausgeführt.`);
        }
        mailPrefill.clearParam();
    };
    const closeInviteModal = () => {
        setIsInviteModalOpen(false);
        if (invitePrefillActive && completedInviteDraftIdRef.current !== invitePrefill.draft?.id) {
            showToast('info', t`Der Entwurf wurde nicht ausgeführt.`);
        }
        invitePrefill.clearParam();
    };

    usePhotoSwipe({ galleryRef, trigger: photos.length });

    if (isLoading && photos.length === 0) return <PageLayout><div className="flex h-full items-center justify-center"><span className="loading loading-spinner"></span></div></PageLayout>;
    if (isError || !gallery) return <PageLayout><div className="p-8"><ErrorMessage message={t`Galerie nicht gefunden.`} /></div></PageLayout>;

    return (
        <PageLayout>
            <div className="container mx-auto p-4 md:p-8">
                {prefillNotices.map(notice => (
                    <div key={notice.param} role="alert" className="alert alert-error mb-6">
                        <span>{notice.message}</span>
                        <button type="button" className="btn btn-ghost btn-sm min-h-11" onClick={notice.clear}>
                            <Trans>Hinweis schließen</Trans>
                        </button>
                    </div>
                ))}
                <GalleryHeader gallery={gallery} breadcrumbs={breadcrumbs} canManage={true} />

                <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
                    <h1 className="text-3xl font-bold flex items-center gap-2">
                        {gallery.name}
                        {isPhotographer && (
                            <button onClick={() => setGalleryEditModalOpen(true)} aria-label={t`Galerie bearbeiten`} className="btn btn-ghost btn-sm btn-circle tooltip tooltip-bottom min-h-11 min-w-11" data-tip="Galerie bearbeiten">
                                <span className="iconify mdi--pencil text-xl"></span>
                            </button>
                        )}
                    </h1>
                    
                    <ManagementGalleryActions
                        gallery={gallery}
                        canSendMail={(notified_count || 0) > 0}
                        downloadsCount={downloadsCount || 0}
                        isPhotographer={isPhotographer}
                        onOpenRatings={() => setShowRatingsModal(true)}
                        onOpenMetadata={() => setIsMetadataModalOpen(true)}
                        onOpenInvite={() => setIsInviteModalOpen(true)}
                        onOpenAccess={isAdmin ? () => setIsAccessModalOpen(true) : undefined}
                        onOpenPhotographerTeam={isAdmin || isPhotographer ? () => setIsPhotographerTeamModalOpen(true) : undefined}
                        onOpenAIBatchEdit={isPhotographer && !user?.ai_is_unconfigured ? () => setIsAIBatchModalOpen(true) : undefined}
                        onOpenMail={() => setIsMailModalOpen(true)}
                    />
                </div>

                {isVolumeLicensing && (
                    <div role="tablist" aria-label={t`Galerie-Ansicht`} className="tabs tabs-boxed w-full md:w-auto bg-base-200 border border-base-300 p-1 flex-wrap shadow-sm mb-6">
                        <button
                            type="button"
                            id="gallery-tab-bilder"
                            role="tab"
                            aria-selected={activeTab === 'bilder'}
                            aria-controls="gallery-panel-bilder"
                            className={`tab ${activeTab === 'bilder' ? 'tab-active font-bold' : ''}`}
                            onClick={() => setActiveTab('bilder')}
                        >
                            <span className="iconify mdi--image-multiple-outline mr-1"></span>
                            <Trans>Bilder</Trans>
                        </button>
                        <button
                            type="button"
                            id="gallery-tab-coupons"
                            role="tab"
                            aria-selected={activeTab === 'coupons'}
                            aria-controls="gallery-panel-coupons"
                            className={`tab ${activeTab === 'coupons' ? 'tab-active font-bold' : ''}`}
                            onClick={() => setActiveTab('coupons')}
                        >
                            <span className="iconify mdi--ticket-percent-outline mr-1"></span>
                            <Trans>Gutscheine</Trans>
                        </button>
                    </div>
                )}

                {activeTab === 'bilder' && (
                    <div role="tabpanel" id="gallery-panel-bilder" aria-labelledby="gallery-tab-bilder" className="contents">
                        {isPhotographer && (
                            <UploadDropzone galleryId={gallery.id} onUploadComplete={() => mutate()} />
                        )}

                        {!isLoading && photos.length === 0 && (
                            <EmptyState icon="mdi--image-off-outline" title={t`Noch keine Bilder vorhanden`}>
                                {gallery.is_live ? (
                                    <p className="mt-2 text-warning flex items-center gap-2">
                                        <span className="iconify mdi--autorenew animate-spin"></span>
                                        <Trans>Dies ist eine LIVE Galerie. Diese Ansicht aktualisiert sich automatisch alle 10 Sekunden.</Trans>
                                    </p>
                                ) : (
                                    <p className="mt-2"><Trans>Bilder auswählen oder über die FTP-Inbox importieren.</Trans></p>
                                )}
                            </EmptyState>
                        )}

                        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-4" ref={galleryRef}>
                            {photos.map(photo => (
                                <div key={photo.id} className="relative group">
                                    <a href={photo.url} data-pswp-width={photo.width || 2000} data-pswp-height={photo.height || 1333} data-title={photo.title} data-desc={photo.description} data-artist={photo.artist} data-photo-id={photo.id} className="pswp-item block relative aspect-square">
                                        <img src={photo.thumb_url} className="object-cover w-full h-full rounded hover:scale-105 transition-transform duration-500" loading="lazy" alt={photo.title || 'Bild'}/>
                                    </a>
                                    {gallery.type === 'delivery' && (
                                        <div className="absolute top-2 right-2 opacity-100 z-10">
                                            <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate('/photos/' + photo.id); }} aria-label={photoDetailsLabel(photo)} className="btn btn-circle btn-sm btn-neutral shadow-lg min-h-11 min-w-11" title={t`Details & Metadaten`}>
                                                <span className="iconify mdi--open-in-new text-lg"></span>
                                            </button>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>

                        {!isReachingEnd && photos.length > 0 && (
                            <div className="text-center mt-8">
                                <button className="btn btn-outline" onClick={() => setSize(size + 1)}><Trans>Mehr laden</Trans></button>
                            </div>
                        )}
                    </div>
                )}

                {activeTab === 'coupons' && isVolumeLicensing && (
                    <div role="tabpanel" id="gallery-panel-coupons" aria-labelledby="gallery-tab-coupons">
                        <GalleryCouponsTab galleryId={gallery.id} />
                    </div>
                )}

                {(isMailModalOpen || mailPrefillActive) && <EmailComposerModal
                    key={mailPrefillActive ? mailPrefill.draft?.id : 'manual'}
                    isOpen={isMailModalOpen || mailPrefillActive}
                    onClose={closeMailModal}
                    galleryId={gallery.id}
                    galleryName={gallery.name}
                    notifiedCount={notified_count}
                    initialSubject={mailPrefillActive ? draftText(mailPrefill.payload.subject) || undefined : undefined}
                    initialBody={mailPrefillActive ? draftText(mailPrefill.payload.body) || undefined : undefined}
                    onSent={mailPrefillActive ? () => {
                        completedMailDraftIdRef.current = mailPrefill.draft?.id ?? '';
                        void mailPrefill.completeDraft();
                    } : undefined}
                />}
                {(isInviteModalOpen || invitePrefillActive) && (
                    <InviteModal
                        key={invitePrefillActive ? invitePrefill.draft?.id : 'manual'}
                        galleryId={gallery.id}
                        galleryType={gallery.type}
                        onClose={closeInviteModal}
                        initialName={invitePrefillActive ? draftText(invitePrefill.payload.name) || undefined : undefined}
                        initialCanEditMeta={invitePrefillActive ? invitePrefill.payload.can_edit_metadata === true : false}
                        onInviteCreated={invitePrefillActive ? () => {
                            completedInviteDraftIdRef.current = invitePrefill.draft?.id ?? '';
                            void invitePrefill.completeDraft();
                        } : undefined}
                    />
                )}
                <RatingStatusModal galleryId={gallery.id} isOpen={showRatingsModal} onClose={() => setShowRatingsModal(false)} />
                <GalleryAccessModal isOpen={isAccessModalOpen} onClose={() => setIsAccessModalOpen(false)} galleryId={gallery.id} galleryName={gallery.name} galleryType={gallery.type} />
                <PhotographerTeamModal isOpen={isPhotographerTeamModalOpen} onClose={() => setIsPhotographerTeamModalOpen(false)} item={gallery} isGroup={false} onUpdateState={() => mutate()} />
                <GalleryMetadataDefaultsModal isOpen={isMetadataModalOpen} onClose={() => setIsMetadataModalOpen(false)} gallery={gallery} onUpdate={async (...args) => { await updateGallery(...args); mutate(); }} />
                {isAIBatchModalOpen && <AIBatchEditModal
                    isOpen={isAIBatchModalOpen}
                    onClose={() => setIsAIBatchModalOpen(false)}
                    onMetadataSaved={async () => { await mutate().catch(() => undefined); }}
                    photos={photos}
                    galleryId={gallery.id}
                />}

                <GalleryModals
                    availableGroups={availableGroups}
                    isGroupModalOpen={false} setGroupModalOpen={() => {}}
                    isGalleryModalOpen={isGalleryEditModalOpen} setGalleryModalOpen={setGalleryEditModalOpen}
                    editingGallery={gallery}
                    onCreateGroup={async () => {}} onCreateGallery={async () => {}}
                    onUpdateGroup={async () => {}}
                    onUpdateGallery={async (...args) => { await updateGallery(...args); mutate(); }}
                    onDeleteGroup={async () => {}}
                    onDeleteGallery={async (id) => { await deleteGallery(id); navigate('/'); }}
                />
            </div>
        </PageLayout>
    );
}

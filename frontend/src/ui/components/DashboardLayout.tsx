import { useState, type ReactNode } from 'react';
import { Trans } from "@lingui/react/macro";
import Sidebar from './Sidebar';
import { flattenGroups } from '../../logic/utils';
import { Gallery, GalleryGroup, useProtectedGalleries } from '../../logic/useGalleries';
import GalleryModals from './GalleryModals';
import { DashboardContext, type DashboardContextValue } from './DashboardContext';

export interface DashboardLayoutHeaderProps {
    onMenuClick: () => void;
    isSidebarOpen: boolean;
    sidebarId: string;
}

export interface DashboardLayoutProps {
    children: ReactNode;
    currentView?: string;
    header?: (props: DashboardLayoutHeaderProps) => ReactNode;
    mainClassName?: string;
    sidebarWrapper?: (children: ReactNode) => ReactNode;
}

export default function DashboardLayout({ children, currentView, header, mainClassName = '', sidebarWrapper }: DashboardLayoutProps) {
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const sidebarId = 'dashboard-sidebar';

    const galleryData = useProtectedGalleries();
    const { tree, isLoading, isError, mutate, createGroup, createGallery, updateGroup, updateGallery, deleteGroup, deleteGallery } = galleryData;
    const [isGroupModalOpen, setGroupModalOpen] = useState(false);
    const [isGalleryModalOpen, setGalleryModalOpen] = useState(false);
    const [editingGroup, setEditingGroup] = useState<GalleryGroup | null>(null);
    const [editingGallery, setEditingGallery] = useState<Gallery | null>(null);
    const [prefillGroupId, setPrefillGroupId] = useState<string | null>(null);
    const safeGroups = Array.isArray(tree?.groups) ? tree.groups : [];

    const onOpenGalleryModal = (groupId?: string) => {
        setEditingGallery(null);
        setPrefillGroupId(groupId || null);
        setGalleryModalOpen(true);
    };
    const onOpenGroupModal = (groupId?: string) => {
        setEditingGroup(null);
        setPrefillGroupId(groupId || null);
        setGroupModalOpen(true);
    };
    const onEditGroup = (g: GalleryGroup) => {
        setEditingGroup(g);
        setGroupModalOpen(true);
    };
    const onEditGallery = (g: Gallery) => {
        setEditingGallery(g);
        setGalleryModalOpen(true);
    };

    const sidebar = (
        <Sidebar
            tree={tree} isLoading={isLoading} isError={isError}
            currentView={currentView}
            onCloseMobile={() => setIsSidebarOpen(false)}
            onOpenGalleryModal={onOpenGalleryModal}
            onOpenGroupModal={onOpenGroupModal}
            onEditGroup={onEditGroup}
            onEditGallery={onEditGallery}
        />
    );

    const ctxValue: DashboardContextValue = {
        tree, isLoading, isError, mutate,
        onOpenGalleryModal, onOpenGroupModal, onEditGroup, onEditGallery
    };

    return (
        <DashboardContext.Provider value={ctxValue}>
            {/* RT-08: skip link as the first focusable element, so keyboard and
                screen-reader users can jump past the sidebar navigation. */}
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:inline-flex focus:min-h-11 focus:items-center focus:bg-primary focus:text-primary-content focus:px-4 focus:rounded-box print:hidden"
            >
                <Trans>Zum Inhalt springen</Trans>
            </a>
            <div className="flex flex-col h-screen">
                <div className="flex flex-1 bg-base-100 overflow-hidden relative">
                    <div
                        id={sidebarId}
                        className={`fixed inset-y-0 left-0 z-50 w-full md:w-72 2xl:w-80 transform transition-transform duration-300 ease-in-out md:relative md:translate-x-0 print:hidden ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
                        {sidebarWrapper ? sidebarWrapper(sidebar) : sidebar}
                    </div>

                    <main id="main-content" tabIndex={-1} className={`flex-1 overflow-y-auto flex flex-col w-full relative ${mainClassName}`}>
                        {header && header({
                            onMenuClick: () => setIsSidebarOpen(true),
                            isSidebarOpen,
                            sidebarId,
                        })}
                        {children}

                        {/* D-10: the gallery dialogs render INSIDE the landmark.
                            `ModalShell` opens a plain `<dialog open>` and uses no
                            portal, so a dialog rendered after `</main>` is not a
                            descendant of the landmark at all. Every landmark-scoped
                            locator — the repo's E2E convention, `page.locator('main')
                            .getByRole(...)` — then misses the dialog even though it is
                            on screen, and `click()` fails on an element that is
                            plainly there. Placing them inside `<main>` fixes the cause
                            instead of weakening the scoping rule.
                            `<dialog>` is `position: fixed` (daisyUI `.modal`), so it is
                            out of flow and adds no box to the scrolling column — the
                            change is invisible to the layout, only to the DOM tree. */}
                        <GalleryModals
                            availableGroups={flattenGroups(safeGroups)}
                            isGroupModalOpen={isGroupModalOpen} setGroupModalOpen={setGroupModalOpen}
                            isGalleryModalOpen={isGalleryModalOpen} setGalleryModalOpen={setGalleryModalOpen}
                            editingGroup={editingGroup} editingGallery={editingGallery}
                            defaultGroupId={prefillGroupId}
                            onCreateGroup={createGroup} onCreateGallery={createGallery}
                            onUpdateGroup={updateGroup} onUpdateGallery={updateGallery}
                            onDeleteGroup={deleteGroup} onDeleteGallery={deleteGallery}
                        />
                    </main>
                </div>
            </div>
        </DashboardContext.Provider>
    );
}

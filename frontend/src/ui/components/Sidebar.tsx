import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {Link, useNavigate, useSearchParams} from 'react-router-dom';
import { useBrand } from '../../logic/useBrand';
import { usePermissions } from '../../logic/usePermissions';
import { hasEaAccess, hasManagementAccess } from '../../logic/permissionsPolicy';
import SidebarLoginForm from './SidebarLoginForm';
import {useAuth} from '../../logic/useAuth';
import {Gallery, GalleryGroup, GalleryTreeResponse} from '../../logic/useGalleries';
import { useCart } from '../../logic/CartContext';
import { useMyModels } from '../../logic/useModelProfileAccess';

interface SidebarProps {
    tree?: GalleryTreeResponse | null;
    isLoading?: boolean;
    isError?: unknown;
    onOpenGalleryModal?: (groupId?: string) => void;
    onOpenGroupModal?: (groupId?: string) => void;
    onEditGroup?: (group: GalleryGroup) => void;
    onEditGallery?: (gallery: Gallery) => void;
    currentView?: string;
    onCloseMobile?: () => void;
}

export default function Sidebar(props: SidebarProps) {
    const { logoSrc, portalName, impressumUrl, features } = useBrand();
    const {user, logout} = useAuth();
    const permissions = usePermissions();
    const { isStaff, isAdmin, isSuperAdmin, isPhotographer, isOrgAdmin, showOrgsSection, canAccessProductionBoard } = permissions;
    // D-98: `accounting` reaches the EA cockpit but no other management surface.
    const eaAccess = hasEaAccess(permissions);
    const managementAccess = hasManagementAccess(permissions);
    const navigate = useNavigate();
    const { itemCount } = useCart();
    const [searchParams] = useSearchParams();
    const boardsTab = searchParams.get('tab');
    const isMcpSetup = props.currentView === 'mcp' && searchParams.get('setup') === '1';
    const isBoardsProjects = props.currentView === 'boards' && boardsTab !== 'production';
    const isBoardsProduction = props.currentView === 'boards' && boardsTab === 'production';

    const handleLogout = async () => {
        await logout();
        navigate('/');
    };

    const { models: myModels } = useMyModels(!!user);
    const hasModels = (myModels?.length ?? 0) > 0;

    const isGuest = !user;

    return (
        <aside className="w-full bg-base-200 flex flex-col h-full shadow-lg border-r border-base-300 z-20 relative shrink-0">
            <div className="p-6 border-b border-base-300 flex justify-between items-start relative">
                <div className="min-w-0 flex-1">
                    <Link to="/" className="flex items-center gap-3 text-xl font-bold text-base-content opacity-70 hover:opacity-100 mb-2 transition-opacity">
                        <img src={logoSrc} alt={t`Logo`} className="w-8 h-8 rounded shadow-sm bg-base-100 shrink-0"/>
                        <span className="min-w-0 break-words leading-tight">{portalName}</span>
                    </Link>
                </div>
                {/* Mobile Close Button */}
                <button
                    type="button"
                    className="btn btn-sm btn-square btn-ghost md:hidden absolute top-4 right-4"
                    aria-label={t`Menü schließen`}
                    onClick={props.onCloseMobile}
                >
                    <span className="mdi--close text-xl" aria-hidden="true"></span>
                </button>
            </div>

            {isGuest && (
                <SidebarLoginForm />
            )}

            <div className="flex-1 overflow-y-auto w-full">
            {!isGuest && (
            <ul className="menu bg-base-200 w-full p-2 border-b border-base-300">
                {isStaff && (
                    <>
                        <li className="menu-title opacity-50 text-xs uppercase tracking-widest mt-2"><Trans>Übersicht</Trans></li>
                        <li><Link to="/" className={props.currentView === 'structure' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--view-dashboard text-lg"></span> <Trans>Dashboard</Trans></Link></li>
                        
                        <li className="menu-title opacity-50 text-xs uppercase tracking-widest mt-4"><Trans>Medien</Trans></li>
                        {isPhotographer && (
                            <li><Link to="/galleries" className={props.currentView === 'galleries' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--folder-multiple text-lg"></span> <Trans>Galerien & Ordner</Trans></Link></li>
                        )}
                        {canAccessProductionBoard && (
                            <li><Link to="/boards?tab=production" className={isBoardsProduction ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--image-edit text-lg"></span> <Trans>Bildbearbeitung</Trans></Link></li>
                        )}
                        <li><Link to="/search" className={props.currentView === 'search' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--magnify text-lg"></span> <Trans>Suche & Entdecken</Trans></Link></li>

                        {eaAccess && (
                            <>
                                <li className="menu-title opacity-50 text-xs uppercase tracking-widest mt-4"><Trans>Büro & Dokumente</Trans></li>
                                {isSuperAdmin && (
                                    <li><Link to="/boards?tab=projects" className={isBoardsProjects ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--view-column text-lg"></span> <Trans>Workflow</Trans></Link></li>
                                )}
                                {isAdmin && !isSuperAdmin && (
                                    <li><Link to="/admin-projects" className={props.currentView === 'admin-projects' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--view-column text-lg"></span> <Trans>Projekte</Trans></Link></li>
                                )}
                                {isAdmin && (
                                    <li><Link to="/admin-orders" className={props.currentView === 'admin-orders' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--receipt-text-check text-lg"></span> <Trans>Shop-Bestellungen</Trans></Link></li>
                                )}
                                {isAdmin && (
                                    <li><Link to="/admin-payouts" className={props.currentView === 'admin-payouts' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--cash-multiple text-lg"></span> <Trans>Payouts & Abrechnung</Trans></Link></li>
                                )}
                                <li><Link to="/steuern" className={props.currentView === 'steuern' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--calculator text-lg"></span> <Trans>EA Rechnung</Trans></Link></li>
                                {isSuperAdmin && (
                                    <>
                                        <li><Link to="/admin-manual-offer" className={props.currentView === 'admin-manual-offer' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--file-chart-outline text-lg"></span> <Trans>Manuelles Angebot</Trans></Link></li>
                                        <li><Link to="/admin-manual-invoice" className={props.currentView === 'admin-manual-invoice' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--file-document-edit-outline text-lg"></span> <Trans>Manuelle Rechnung</Trans></Link></li>
                                        <li><Link to="/admin-customers" className={props.currentView === 'admin-customers' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--account-details text-lg"></span> <Trans>Kunden (CRM)</Trans></Link></li>
                                        <li><Link to="/admin-products" className={props.currentView === 'admin-products' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--package-variant-closed text-lg"></span> <Trans>Produkte & Leistungen</Trans></Link></li>
                                        <li><Link to="/admin-snippets" className={props.currentView === 'admin-snippets' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--text-box-multiple text-lg"></span> <Trans>Textbausteine</Trans></Link></li>
                                        <li><Link to="/admin-contracts" className={props.currentView === 'admin-contracts' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--file-sign text-lg"></span> <Trans>Verträge</Trans></Link></li>
                                        <li><Link to="/admin-withdrawals" className={props.currentView === 'admin-withdrawals' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--undo-variant text-lg"></span> <Trans>Widerrufe</Trans></Link></li>
                                    </>
                                )}
                                {isAdmin && (
                                    <li><Link to="/admin-models" className={props.currentView === 'admin-models' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--account-search text-lg"></span> <Trans>Models</Trans></Link></li>
                                )}
                            </>
                        )}

                        {isAdmin && (
                            <>
                                <li className="menu-title opacity-50 text-xs uppercase tracking-widest mt-4"><Trans>Marketing</Trans></li>
                                <li><Link to="/admin-coupons" className={props.currentView === 'admin-coupons' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--ticket-percent text-lg"></span> <Trans>Gutscheincode</Trans></Link></li>
                            </>
                        )}

                        {managementAccess && (
                            <>
                                <li className="menu-title opacity-50 text-xs uppercase tracking-widest mt-4"><Trans>Verwaltung</Trans></li>
                                {(isAdmin || isOrgAdmin) && showOrgsSection && features.orgs && (
                                    <>
                                        <li><Link to="/orgs" className={props.currentView?.startsWith('orgs') ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--domain text-lg"></span> <Trans>Organisationen</Trans></Link></li>
                                        <li><Link to="/users" className={props.currentView === 'users' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--account-group text-lg"></span> {isOrgAdmin && !isAdmin ? <Trans>Mein Team</Trans> : <Trans>Benutzer & Rechte</Trans>}</Link></li>
                                    </>
                                )}
                                <li><Link to="/stats" className={props.currentView === 'stats' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--chart-bar text-lg"></span> <Trans>Auswertungen</Trans></Link></li>
                                <li><Link to="/aktionen" className={props.currentView === 'actions' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--clipboard-check-outline text-lg"></span> <Trans>Aktions-Entwürfe</Trans></Link></li>
                                <li><Link to="/papierkorb" className={props.currentView === 'trash' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--trash-can-outline text-lg"></span> <Trans>Papierkorb</Trans></Link></li>
                                {isAdmin && (
                                    <li><Link to="/settings" className={props.currentView === 'settings' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--cog text-lg"></span> <Trans>Einstellungen</Trans></Link></li>
                                )}
                                {isSuperAdmin && (
                                    <li><Link to="/management/mcp-usage" className={props.currentView === 'mcp-usage' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--chart-line text-lg"></span> <Trans>MCP-Nutzung</Trans></Link></li>
                                )}
                            </>
                        )}
                    </>
                )}
                
                {user && (
                    <>
                        {isStaff && <div className="divider my-1 text-sm opacity-50"><Trans>Dein Account</Trans></div>}
                        <li><Link to="/search" className={props.currentView === 'search' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--magnify text-lg"></span> <Trans>Suche & Entdecken</Trans></Link></li>
                        <li><Link to="/profile" className={props.currentView === 'profile' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--account-circle text-lg" aria-hidden="true"></span> <Trans>Mein Profil</Trans></Link></li>
                        <li><Link to="/mcp?setup=1" className={isMcpSetup ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--connection text-lg" aria-hidden="true"></span> <Trans>MCP-Einrichtung</Trans></Link></li>
                        <li><Link to="/mcp" className={props.currentView === 'mcp' && !isMcpSetup ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--key-outline text-lg" aria-hidden="true"></span> <Trans>MCP-Zugänge</Trans></Link></li>
                        <li><Link to="/notifications" className={props.currentView === 'notifications' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--bell-ring text-lg" aria-hidden="true"></span> <Trans>Benachrichtigungen</Trans></Link></li>
                        {hasModels && (
                            <li><Link to="/my-models" className={props.currentView === 'my-models' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--account-cog text-lg"></span> <Trans>Meine Profile</Trans></Link></li>
                        )}
                        <li><Link to="/orders" className={props.currentView === 'orders' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--license text-lg"></span> <Trans>Einkäufe & Anfragen</Trans></Link></li>
                        {isPhotographer && <li><Link to="/my-payouts" className={props.currentView === 'payouts' ? 'active' : ''} onClick={props.onCloseMobile}><span className="mdi--cash-multiple text-lg"></span> <Trans>Meine Abrechnungen</Trans></Link></li>}
                    </>
                )}
                
                {/* RT-11: guests have no cart — showing the link only bounced
                    them silently to "/" via ProtectedRoute. */}
                {!isGuest && (
                <li>
                    <Link
                        to="/cart"
                        className={`flex justify-between items-center ${props.currentView === 'cart' ? 'active' : ''}`}
                        onClick={props.onCloseMobile}
                        aria-current={props.currentView === 'cart' ? 'page' : undefined}
                    >
                        <div className="flex items-center gap-2"><span className="mdi--cart text-lg" aria-hidden="true"></span> <Trans>Warenkorb</Trans></div>
                        {itemCount > 0 && <span className="badge badge-primary badge-sm">{itemCount}</span>}
                    </Link>
                </li>
                )}
            </ul>
            )}
            </div>

            <div className="mt-auto border-t border-base-300 bg-base-200 shrink-0">
                {/* One wrapping row instead of two stacked groups: the legal
                    links are reference material, not navigation, and four
                    44px rows pushed the actual account action off-screen on
                    short viewports. min-h-11 keeps every link a full touch
                    target. */}
                <div className="px-3 py-1 text-center">
                    <nav aria-label={t`Rechtliches`} className="flex flex-wrap items-center justify-center gap-x-3">
                        {impressumUrl && (
                            <a href={impressumUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-bold opacity-50 hover:opacity-100 transition-opacity inline-flex min-h-11 items-center justify-center gap-1 px-1">
                                <span className="iconify mdi--open-in-new" aria-hidden="true"></span> <Trans>Impressum</Trans>
                            </a>
                        )}
                        <Link to="/privacy" className="text-xs font-bold opacity-50 hover:opacity-100 transition-opacity inline-flex min-h-11 items-center justify-center px-1"><Trans>Datenschutz</Trans></Link>
                        <Link to="/widerruf" className="text-xs font-bold opacity-50 hover:opacity-100 transition-opacity inline-flex min-h-11 items-center justify-center px-1"><Trans>Widerrufsbelehrung</Trans></Link>
                        <Link to="/license-terms" className="text-xs font-bold opacity-50 hover:opacity-100 transition-opacity inline-flex min-h-11 items-center justify-center px-1"><Trans>AGB & Lizenzbedingungen</Trans></Link>
                    </nav>
                </div>
                {user && (
                    <div className="p-4 pt-0">
                        <button onClick={handleLogout} className="btn btn-outline btn-error w-full btn-sm"><Trans>Abmelden</Trans></button>
                    </div>
                )}
            </div>
        </aside>
    );
}
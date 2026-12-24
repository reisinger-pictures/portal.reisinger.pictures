import {Navigate, Route, Routes, useLocation, useParams} from 'react-router-dom';
import ErrorMessage from './ui/components/ErrorMessage';
import {useAuth} from './logic/useAuth';
import {usePermissions} from './logic/usePermissions';
import {hasEaAccess, hasManagementAccess} from './logic/permissionsPolicy';
import ErrorBoundary from './ui/components/ErrorBoundary';
import UIProvider from './ui/components/UIProvider';
import { useUI } from './ui/components/UIContext';
import { lazy, Suspense, useEffect } from 'react';
import { SWRConfig } from 'swr';
import { CartProvider } from './logic/CartProvider';
import { setGlobalErrorCallback } from './api';
import { t } from "@lingui/core/macro";
import { I18nProvider } from './logic/I18nProvider';

const ProtectedDashboard = lazy(() => import('./ui/ProtectedDashboard'));
const ActivateAccount = lazy(() => import('./ui/ActivateAccount'));
const CartLoginPrompt = lazy(() => import('./ui/CartLoginPrompt'));
const GalleryView = lazy(() => import('./ui/GalleryView'));
const InviteView = lazy(() => import('./ui/InviteView'));
const OrgInviteView = lazy(() => import('./ui/OrgInviteView'));
const ModelRegistrationView = lazy(() => import('./ui/ModelRegistrationView'));
const ModelProfileAccessView = lazy(() => import('./ui/ModelProfileAccessView'));
const ModelContactSheetShareView = lazy(() => import('./ui/ModelContactSheetShareView'));
const MyModelsView = lazy(() => import('./ui/MyModelsView'));
import ContractJoinView from './ui/ContractJoinView';
import ContractSignView from './ui/ContractSignView';
const PhotoDetailView = lazy(() => import('./ui/PhotoDetailView'));
const ManagementMetaGalleryView = lazy(() => import('./ui/management/ManagementMetaGalleryView'));
const SearchView = lazy(() => import('./ui/SearchView'));
const ManagementOrgsView = lazy(() => import('./ui/management/ManagementOrgsView'));
const ManagementOrgDetailView = lazy(() => import('./ui/management/ManagementOrgDetailView'));
const UserProfileView = lazy(() => import('./ui/UserProfileView'));
const McpAccessView = lazy(() => import('./ui/McpAccessView'));
const ManagementMcpUsageView = lazy(() => import('./ui/management/ManagementMcpUsageView'));
const ManagementActionDraftsView = lazy(() => import('./ui/management/ManagementActionDraftsView'));
const ManagementActionDraftDetailView = lazy(() => import('./ui/management/ManagementActionDraftDetailView'));
const ManagementTrashView = lazy(() => import('./ui/management/ManagementTrashView'));
const Privacy = lazy(() => import('./ui/Privacy'));
const Impressum = lazy(() => import('./ui/Impressum'));
const LicenseTerms = lazy(() => import('./ui/LicenseTerms'));
const Widerrufsbelehrung = lazy(() => import('./ui/Widerrufsbelehrung'));
const WithdrawalLookupView = lazy(() => import('./ui/WithdrawalLookupView'));
const WithdrawalFormView = lazy(() => import('./ui/WithdrawalFormView'));
const PublicNotFound = lazy(() => import('./ui/PublicNotFound'));
const ClientNotificationsView = lazy(() => import('./ui/client/ClientNotificationsView'));
const ClientCartView = lazy(() => import('./ui/client/ClientCartView'));
const CheckoutReturnView = lazy(() => import('./ui/client/CheckoutReturnView'));
const ClientOrdersView = lazy(() => import('./ui/client/ClientOrdersView'));

interface ProtectedRouteProps {
    children: React.ReactNode;
    requiredFeature?: 'b2b' | 'ea';
    guestFallback?: React.ReactNode;
}

export function ProtectedRoute({children, requiredFeature, guestFallback}: ProtectedRouteProps) {
    const location = useLocation();
    const {user, isLoading, isError} = useAuth();
    const permissions = usePermissions();
    const canonicalPath = location.pathname.replace(/\/+$/, '') || '/';

    if (canonicalPath !== location.pathname) {
        return <Navigate to={`${canonicalPath}${location.search}${location.hash}`} replace/>;
    }
    if (isLoading) return <div className="flex h-screen items-center justify-center"><span
        data-testid="app-loader" className="loading loading-spinner loading-lg text-primary"></span></div>;
    if (isError || !user) {
        return guestFallback ?? <Navigate to="/" replace state={{from: location}}/>;
    }
    // D-98: the accounting role reaches the EA cockpit only; every other
    // management route stays with the non-accounting staff roles.
    if (requiredFeature === 'b2b' && !hasManagementAccess(permissions)) {
        return <Navigate to="/" replace state={{featureDenied: requiredFeature}}/>;
    }
    if (requiredFeature === 'ea' && !hasEaAccess(permissions)) {
        return <Navigate to="/" replace state={{featureDenied: requiredFeature}}/>;
    }
    return <>{children}</>;
}

// The testid is the only addressable handle on this spinner. It is deliberately
// separate from `app-loader`: that one is rendered *inside* the lazy route
// (ProtectedRoute / ProtectedDashboard) and therefore does not exist while this
// fallback is on screen — the exact window in which a bootstrap wait that only
// looks at `app-loader` resolves against an element that is absent by
// construction. See AuthHelper.login().
const SuspenseFallback = () => <div className="flex h-screen items-center justify-center"><span
    data-testid="app-loader-fallback" className="loading loading-spinner loading-lg text-primary"></span></div>;

export function TenantRedirect() {
    const { id } = useParams<{ id: string }>();
    const location = useLocation();
    const suffix = `${location.search}${location.hash}`;
    if (!id) return <Navigate to={`/orgs${suffix}`} replace />;
    return <Navigate to={`/orgs/${encodeURIComponent(id)}${suffix}`} replace />;
}

interface GlobalSWRConfigProps { children: React.ReactNode }

const GlobalSWRConfig = ({ children }: GlobalSWRConfigProps) => {
    const { showToast } = useUI();

    useEffect(() => {
        setGlobalErrorCallback((_status, message) => {
            showToast('error', message || t`Ein unerwarteter Serverfehler ist aufgetreten.`);
        });
        // Cleanup: verhindert, dass ein Callback auf ein unmounted
        // GlobalSWRConfig (z. B. bei HMR / Provider-Remount) weiterlebt.
        return () => setGlobalErrorCallback(null);
    }, [showToast]);

    return (
        <SWRConfig value={{ 
            shouldRetryOnError: false,
            onError: (error) => {
                // Fange 500er Serverfehler und Status 0 (Offline/Netzwerk) global ab
                if (error.status >= 500 || error.status === 0) {
                    showToast('error', error.message || t`Ein unerwarteter Serverfehler ist aufgetreten.`);
                }
            }
        }}>
            {children}
        </SWRConfig>
    );
};

export default function App() {
    return (
        <ErrorBoundary fallback={<div className="flex h-screen items-center justify-center p-8">
            <ErrorMessage title={t`Kritischer Fehler`} message={t`Bitte Seite neu laden.`} />
        </div>}>
            <I18nProvider>
            <UIProvider>
                <CartProvider>
                <GlobalSWRConfig>
                    <Suspense fallback={<SuspenseFallback />}>
                        <Routes>
                            <Route path="/aktivieren" element={<ActivateAccount/>}/>
                            <Route path="/meta/:id" element={
                                <ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementMetaGalleryView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/galleries" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/galleries/*" element={<ErrorBoundary><GalleryView/></ErrorBoundary>}/>
                            <Route path="/photos/:id" element={<ErrorBoundary><PhotoDetailView/></ErrorBoundary>}/>
                            <Route path="/invite/:token" element={<ErrorBoundary><InviteView/></ErrorBoundary>}/>
                            <Route path="/org-invite/:token" element={<ErrorBoundary><OrgInviteView/></ErrorBoundary>}/>
                            <Route path="/model-registrierung/:token" element={<ErrorBoundary><ModelRegistrationView/></ErrorBoundary>}/>
                            <Route path="/model-profil/:token" element={<ErrorBoundary><ModelProfileAccessView/></ErrorBoundary>}/>
                            {/* Phase 4: öffentlicher Extern-Link (Empfänger ohne Login). */}
                            <Route path="/kontaktbogen/:token" element={<ErrorBoundary><ModelContactSheetShareView/></ErrorBoundary>}/>
                            <Route path="/contracts/join/:token" element={<ErrorBoundary><ContractJoinView/></ErrorBoundary>}/>
                            <Route path="/contracts/sign/:token" element={<ErrorBoundary><ContractSignView/></ErrorBoundary>}/>

                            <Route path="/search" element={<ErrorBoundary><SearchView/></ErrorBoundary>}/>

                            {/* Dashboard-Weiche (ProtectedDashboard) für alle Root- und App-Views */}
                            <Route path="/" element={<ErrorBoundary><ProtectedDashboard/></ErrorBoundary>}/>

                            <Route path="/users"
                                element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/profile" element={<ProtectedRoute><ErrorBoundary><UserProfileView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/mcp" element={<ProtectedRoute><ErrorBoundary><McpAccessView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/management/mcp-usage"
                                   element={<ProtectedRoute><ErrorBoundary><ManagementMcpUsageView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/aktionen"
                                   element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementActionDraftsView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/aktionen/:id"
                                   element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementActionDraftDetailView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/papierkorb"
                                   element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementTrashView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/settings"
                                element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/stats"
                                element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                                            <Route path="/privacy" element={<ErrorBoundary><Privacy/></ErrorBoundary>}/>
                            {/* RT-11: German aliases for the legal pages instead of a silent bounce to "/". */}
                            <Route path="/datenschutz" element={<Navigate to="/privacy" replace/>}/>
                            <Route path="/agb" element={<Navigate to="/license-terms" replace/>}/>
                            <Route path="/kontakt" element={<Navigate to="/impressum" replace/>}/>
                            <Route path="/impressum" element={<ErrorBoundary><Impressum/></ErrorBoundary>}/>
                            <Route path="/license-terms" element={<ErrorBoundary><LicenseTerms/></ErrorBoundary>}/>
                            <Route path="/widerruf" element={<ErrorBoundary><Widerrufsbelehrung/></ErrorBoundary>}/>
                            <Route path="/vertrag-widerrufen" element={<ErrorBoundary><WithdrawalLookupView/></ErrorBoundary>}/>
                            <Route path="/vertrag-widerrufen/:contractId" element={<ErrorBoundary><WithdrawalFormView/></ErrorBoundary>}/>
                            <Route path="/notifications" element={<ProtectedRoute><ErrorBoundary><ClientNotificationsView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/cart" element={<ProtectedRoute guestFallback={<CartLoginPrompt/>}><ErrorBoundary><ClientCartView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/checkout/return" element={<ProtectedRoute><ErrorBoundary><CheckoutReturnView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/orders" element={<ProtectedRoute><ErrorBoundary><ClientOrdersView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/my-models" element={<ProtectedRoute><ErrorBoundary><MyModelsView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/orgs" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementOrgsView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/orgs/:id" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ManagementOrgDetailView/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/tenants" element={<ProtectedRoute requiredFeature="b2b"><Navigate to="/orgs" replace /></ProtectedRoute>}/>
                            <Route path="/tenants/:id" element={<ProtectedRoute requiredFeature="b2b"><TenantRedirect /></ProtectedRoute>}/>
                            <Route path="/admin-orders" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/steuern" element={<ProtectedRoute requiredFeature="ea"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/ea" element={<Navigate to="/steuern" replace/>}/>
                            <Route path="/admin-manual-invoice" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-manual-offer" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-customers" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-products" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-snippets" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-payouts" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-contracts" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            {/* #531: separate creation page and read-only contract view inside the admin shell. */}
                            <Route path="/admin-contracts/new" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-contracts/view/:contractId" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            {/* #517: read-only signer preview in its own tab, deliberately outside the admin shell. */}
                            <Route path="/admin-contracts/preview/:contractId" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ContractSignView preview/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-withdrawals" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-model-invites" element={<Navigate to="/admin-models" replace/>}/>
                            <Route path="/admin-models" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-coupons" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/admin-projects" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/boards" element={<ProtectedRoute requiredFeature="b2b"><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="/my-payouts" element={<ProtectedRoute><ErrorBoundary><ProtectedDashboard/></ErrorBoundary></ProtectedRoute>}/>
                            <Route path="*" element={<ErrorBoundary><PublicNotFound/></ErrorBoundary>}/>
                        </Routes>
                    </Suspense>
                </GlobalSWRConfig>
                </CartProvider>
            </UIProvider>
            </I18nProvider>
        </ErrorBoundary>
    );
}

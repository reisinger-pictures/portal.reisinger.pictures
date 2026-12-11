import {Navigate, useLocation} from 'react-router-dom';
import { t } from "@lingui/core/macro";
import {useAuth} from '../logic/useAuth';
import {usePermissions} from '../logic/usePermissions';
import ManagementDashboard from './management/ManagementDashboard';
import ClientDashboard from './client/ClientDashboard';
import SearchView from './SearchView';

function safeReturnPath(state: unknown): string | null {
    if (typeof state !== 'object' || state === null) return null;
    const from = (state as Record<string, unknown>).from;
    if (typeof from !== 'object' || from === null) return null;

    const destination = from as Record<string, unknown>;
    const pathname = destination.pathname;
    if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//') || pathname === '/') {
        return null;
    }

    const search = typeof destination.search === 'string' && destination.search.startsWith('?')
        ? destination.search
        : '';
    const hash = typeof destination.hash === 'string' && destination.hash.startsWith('#')
        ? destination.hash
        : '';
    return `${pathname}${search}${hash}`;
}

export default function ProtectedDashboard() {
    const location = useLocation();
    const {user, isLoading} = useAuth();
    const {isStaff} = usePermissions();
    const returnPath = safeReturnPath(location.state);
    const state = typeof location.state === 'object' && location.state !== null
        ? location.state as Record<string, unknown>
        : {};
    const featureDenied = state.featureDenied === 'b2b' || state.featureDenied === 'ea'
        ? state.featureDenied
        : null;
    const featureDeniedMessage = featureDenied === 'b2b'
        ? t`Dein Konto hat keinen Zugriff auf die Organisations- und Verwaltungsfunktionen.`
        : featureDenied === 'ea'
            ? t`Dein Konto hat keinen Zugriff auf den EA-Rechnungsbereich.`
            : null;

    if (isLoading) return <div className="flex h-screen items-center justify-center"><span
        data-testid="app-loader" className="loading loading-spinner loading-lg"></span></div>;

    if (user && returnPath) return <Navigate to={returnPath} replace/>;

    const dashboard = !user
        ? <SearchView/>
        : isStaff
            ? <ManagementDashboard/>
            : <ClientDashboard/>;

    return (
        <>
            {featureDeniedMessage && (
                <div role="alert" className="alert alert-warning mx-auto mt-4 max-w-5xl">
                    {featureDeniedMessage}
                </div>
            )}
            {dashboard}
        </>
    );
}

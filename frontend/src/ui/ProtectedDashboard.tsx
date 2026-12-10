import {Navigate, useLocation} from 'react-router-dom';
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

    if (isLoading) return <div className="flex h-screen items-center justify-center"><span
        data-testid="app-loader" className="loading loading-spinner loading-lg"></span></div>;

    if (user && returnPath) return <Navigate to={returnPath} replace/>;

    // Fallback für nicht angemeldete Gäste
    if (!user) return <SearchView/>;

    // Rollen-Weiche für authentifizierte Nutzer
    if (isStaff) {
        return <ManagementDashboard/>;
    }

    return <ClientDashboard/>;
}

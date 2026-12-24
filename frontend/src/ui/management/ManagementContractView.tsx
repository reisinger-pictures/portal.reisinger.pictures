import {useLocation} from 'react-router-dom';
import ManagementContractsOverview from './ManagementContractsOverview';
import ManagementContractEditor from './ManagementContractEditor';
import ManagementContractDetailView from './ManagementContractDetailView';
import {CLOSE_DRAFT_QUERY_PARAM} from '../../logic/useContractPrefill';

/**
 * #531: the contract management entry point dispatches by route:
 * - `/admin-contracts` → overview (table with title, customers, total, actions)
 * - `/admin-contracts/new` → standalone creation form
 * - `/admin-contracts/view/:contractId` → read-only contract view
 * - `/admin-contracts?contract=<id>` / `?closeDraft=<id>` → editor (MCP/E2E deep links)
 */
export default function ManagementContractView() {
    const {pathname, search} = useLocation();

    if (pathname.startsWith('/admin-contracts/view/')) {
        return <ManagementContractDetailView />;
    }

    if (pathname === '/admin-contracts/new') {
        return <ManagementContractEditor />;
    }

    const params = new URLSearchParams(search);
    if (params.has('contract') || params.has(CLOSE_DRAFT_QUERY_PARAM)) {
        return <ManagementContractEditor />;
    }

    return <ManagementContractsOverview />;
}

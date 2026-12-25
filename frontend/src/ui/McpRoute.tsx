import { useSearchParams } from 'react-router-dom';
import { parseMcpSetupQuery } from '../logic/mcpSetup';
import McpAccessView from './McpAccessView';
import McpSetupView from './McpSetupView';

/** `/mcp` stays the token list; `/mcp?setup=1` opens the setup/connect page. */
export default function McpRoute() {
    const [searchParams] = useSearchParams();
    const query = parseMcpSetupQuery(searchParams);
    return query.setup ? <McpSetupView key={query.tokenId ?? ''} /> : <McpAccessView />;
}

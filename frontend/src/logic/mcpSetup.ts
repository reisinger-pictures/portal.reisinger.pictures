import type { McpCatalog } from '../api';
import {
    MCP_TTL_SELECT_VALUES,
    mcpCatalogPermissionIds,
    mcpScopesWithinCatalog,
    mcpTtlDaysFromSelect,
} from './useMcpAccess';

/**
 * Setup/connect deep link used by `portal-mcp setup` and the sidebar.
 * It carries only the mode and optionally a token id — never a secret.
 */
export const MCP_SETUP_PATH = '/mcp?setup=1';
export const MCP_SETUP_QUERY = 'setup';
export const MCP_SETUP_TOKEN_QUERY = 'token';

/** Token ids are short opaque UUIDs; 64-char MCP secrets never match. */
export const MCP_TOKEN_ID_PATTERN = /^[A-Za-z0-9_-]{1,36}$/;

/** Mask shown by helpers that render a redacted value outside an input. */
export const MCP_SECRET_MASK = '••••••••';

const MCP_SECRET_PATH_PATTERN = /\/api\/mcp\/([^/?#]+)/;
const MCP_ORIGIN_PATTERN = /^(https?:\/\/[^/?#]+)/i;

export interface McpSetupQuery {
    setup: boolean;
    tokenId: string | null;
}

/** Reads `/mcp?setup=1` and optional `?token=<id>`; secret-shaped values are ignored. */
export function parseMcpSetupQuery(search: string | URLSearchParams): McpSetupQuery {
    const params = typeof search === 'string' ? new URLSearchParams(search) : search;
    const setup = params.get(MCP_SETUP_QUERY) === '1';
    const candidate = params.get(MCP_SETUP_TOKEN_QUERY);
    const tokenId = candidate !== null && MCP_TOKEN_ID_PATTERN.test(candidate) ? candidate : null;
    return {setup, tokenId};
}

/** Base setup deep link plus an optional active token id; never embeds a secret. */
export function mcpSetupDeepLink(origin: string, tokenId?: string | null): string {
    const normalizedOrigin = origin.replace(/\/+$/, '');
    const base = `${normalizedOrigin}${MCP_SETUP_PATH}`;
    return tokenId !== null && tokenId !== undefined && MCP_TOKEN_ID_PATTERN.test(tokenId)
        ? `${base}&${MCP_SETUP_TOKEN_QUERY}=${encodeURIComponent(tokenId)}`
        : base;
}

/** Extracts the opaque secret from `<origin>/api/mcp/<secret>`; empty if not present. */
export function mcpSecretFromUrl(url: string): string {
    return MCP_SECRET_PATH_PATTERN.exec(url)?.[1] ?? '';
}

/** Base endpoint for the `Authorization: Bearer` variant (no secret in the URL). */
export function mcpBaseEndpointFromUrl(url: string): string {
    const origin = MCP_ORIGIN_PATTERN.exec(url)?.[1];
    return origin ? `${origin}/api/mcp` : '/api/mcp';
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** Exact CLI login command for the secret URL; quotes protect shell metacharacters. */
export function mcpCliLoginCommand(url: string): string {
    return mcpSecretFromUrl(url) === '' ? '' : `portal-mcp login --url ${shellQuote(url)}`;
}

/** Preferred alternative: the secret is piped to stdin, so it never enters argv. */
export function mcpCliSecretStdinCommand(url: string): string {
    return mcpSecretFromUrl(url) === '' ? '' : `portal-mcp login --url ${shellQuote(mcpBaseEndpointFromUrl(url))} --secret-stdin`;
}

/** Single-line JSON for an MCP client that accepts a secret-bearing remote URL. */
export function mcpClientConfigUrlJson(url: string): string {
    return mcpSecretFromUrl(url) === '' ? '' : JSON.stringify({type: 'remote', url});
}

/** Single-line JSON for an MCP client that authenticates with a Bearer header. */
export function mcpClientConfigBearerJson(url: string): string {
    const secret = mcpSecretFromUrl(url);
    if (secret === '') return '';
    return JSON.stringify({
        type: 'remote',
        url: mcpBaseEndpointFromUrl(url),
        headers: {Authorization: `Bearer ${secret}`},
    });
}

export interface McpSetupCopyBlocks {
    url: string;
    secret: string;
    apiBaseUrl: string;
    cliLogin: string;
    cliStdin: string;
    clientUrlConfig: string;
    clientBearerConfig: string;
}

/** All setup copy values derived from the one-time secret URL. */
export function mcpSetupCopyBlocks(url: string): McpSetupCopyBlocks | null {
    if (mcpSecretFromUrl(url) === '') return null;
    return {
        url,
        secret: mcpSecretFromUrl(url),
        apiBaseUrl: mcpBaseEndpointFromUrl(url),
        cliLogin: mcpCliLoginCommand(url),
        cliStdin: mcpCliSecretStdinCommand(url),
        clientUrlConfig: mcpClientConfigUrlJson(url),
        clientBearerConfig: mcpClientConfigBearerJson(url),
    };
}

/** Redacts the secret inside any derived copy text; unknown text is left untouched. */
export function maskMcpSecretInText(text: string, secret: string): string {
    if (secret === '' || !text.includes(secret)) return text;
    return text.split(secret).join(MCP_SECRET_MASK);
}

/** Redacted MCP URL for notices and debug-free display. */
export function maskMcpSecretUrl(url: string): string {
    return maskMcpSecretInText(url, mcpSecretFromUrl(url));
}

/** Maps a valid TTL preset to days; unknown non-empty values are rejected, never turned into "no expiry". */
export function mcpSetupTtlDays(value: string): number | null {
    if (!(MCP_TTL_SELECT_VALUES as readonly string[]).includes(value)) {
        throw new Error('Unbekannter MCP-Ablaufwert');
    }
    return mcpTtlDaysFromSelect(value);
}

export {MCP_TTL_SELECT_VALUES, mcpScopesWithinCatalog};

/** Only distinct ids from the live catalog may be submitted from the setup form. */
export function mcpSetupKnownScopes(
    scopes: readonly string[],
    catalog: McpCatalog | null | undefined,
): string[] {
    const allowed = new Set(mcpCatalogPermissionIds(catalog));
    return [...new Set(scopes)].filter(id => allowed.has(id));
}

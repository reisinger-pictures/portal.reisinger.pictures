import useSWR, {useSWRConfig} from 'swr';
import {
    apiMutate,
    fetcher,
    type McpCatalog,
    type McpCreateResponse,
    type McpRevealResponse,
    type McpToken,
    type McpUsageResponse,
    type McpUsageRow,
} from '../api';

export const MCP_CATALOG_KEY = '/api/mcp/catalog';
export const MCP_TOKENS_KEY = '/api/mcp/tokens';
export const mcpUsageKey = (days: number, userId: string | null = null): string =>
    `/api/management/mcp/usage?days=${days}${userId ? `&user_id=${encodeURIComponent(userId)}` : ''}`;

/** The select values stay machine values; their German labels live in the views. */
export const MCP_TTL_SELECT_VALUES = ['', '7', '30', '90', '365'] as const;
export type McpTtlSelectValue = (typeof MCP_TTL_SELECT_VALUES)[number];

export interface McpCreateInput {
    name: string;
    scopes: readonly string[];
    ttl_days: number | null;
    allowed_ip_ranges: readonly string[];
}

export interface McpUpdateInput {
    id: string;
    name?: string;
    ttl_days?: number | null;
    scopes: readonly string[];
    allowed_ip_ranges: readonly string[];
}

/** Unknown select values fail closed to "no expiry" instead of inventing a TTL. */
export function mcpTtlDaysFromSelect(value: string): number | null {
    switch (value) {
        case '7':
            return 7;
        case '30':
            return 30;
        case '90':
            return 90;
        case '365':
            return 365;
        default:
            return null;
    }
}

/** Prefill the edit select from an existing expiry, or "no expiry" if it is not a preset. */
export function mcpTtlSelectForExpiry(createdAt: string, expiresAt: string | null): string {
    if (!expiresAt) return '';
    const created = Date.parse(createdAt);
    const expires = Date.parse(expiresAt);
    if (Number.isNaN(created) || Number.isNaN(expires)) return '';
    const days = Math.round((expires - created) / 86_400_000);
    const value = String(days);
    return (MCP_TTL_SELECT_VALUES as readonly string[]).includes(value) ? value : '';
}

/** One checkbox option as rendered by the picker, derived from the flat payload. */
export interface McpPermissionOption {
    id: string;
    label: string;
    description: string;
    tool_names: string[];
    read_only: boolean;
}

/** A display group derived from the permission-id prefix (`search.read` → `search`). */
export interface McpPermissionGroupView {
    id: string;
    label: string;
    permissions: McpPermissionOption[];
}

const MCP_GROUP_LABELS: Readonly<Record<string, string>> = {
    search: 'Suche',
    gallery: 'Galerien',
    photo: 'Fotos',
    contract: 'Verträge',
    quote: 'Angebote',
    invite: 'Einladungen',
    action: 'Entwürfe',
    ea: 'Buchhaltung',
    notification: 'Benachrichtigungen',
    user: 'Nutzer',
    workflow: 'Workflow',
    product: 'Produkte',
    text: 'Textbausteine',
    coupon: 'Coupons',
    lightroom: 'Lightroom-Kataloge',
    trash: 'Papierkorb',
    invoice: 'Rechnungen',
    stats: 'Statistiken',
};

/** Known ids get a German label; an unknown future id still renders as its id. */
const MCP_PERMISSION_LABELS: Readonly<Record<string, string>> = {
    'search.read': 'Suche lesen',
    'gallery.read': 'Galerien lesen',
    'gallery.create': 'Galerien anlegen',
    'gallery.update': 'Galerien bearbeiten',
    'gallery.group.create': 'Galeriegruppen anlegen',
    'gallery.group.update': 'Galeriegruppen bearbeiten',
    'gallery.group.delete': 'Galeriegruppen löschen',
    'photo.version.read': 'Foto-Versionen lesen',
    'photo.metadata.update': 'Foto-Metadaten bearbeiten',
    'photo.metadata.revert': 'Foto-Metadaten zurücksetzen',
    'photo.rate': 'Fotos bewerten',
    'contract.read': 'Verträge lesen',
    'contract.create': 'Verträge erstellen',
    'contract.update': 'Verträge bearbeiten',
    'contract.open': 'Vertrag mit Join-Link öffnen',
    'quote.link.create': 'Angebotslink erstellen',
    'invite.link.create': 'Einladungslink erstellen',
    'action.draft.create': 'Aktionsentwurf erstellen',
    'action.draft.get': 'Aktionsentwurf ansehen',
    'action.draft.update': 'Aktionsentwurf bearbeiten',
    'action.draft.preview': 'Aktionsentwurf-Vorschau',
    'action.draft.delete': 'Aktionsentwurf löschen',
    'ea.invoice_preparation.read': 'Rechnungsvorbereitung lesen',
    'ea.invoice_preparation.create': 'Rechnungsvorbereitung erstellen',
    'ea.invoice_preparation.mark_paid': 'Rechnungsvorbereitung als bezahlt buchen',
    'ea.invoice_preparation.delete': 'Rechnungsvorbereitung löschen',
    'ea.entry.read': 'Buchungen lesen',
    'ea.entry.create': 'Buchung anlegen',
    'ea.entry.update': 'Buchung bearbeiten',
    'ea.entry.delete': 'Buchung löschen',
    'ea.export.read': 'Buchhaltungsexport lesen',
    'notification.read': 'Benachrichtigungen lesen',
    'notification.opt_in.write': 'Galerie-Abonnement setzen',
    'user.read': 'Nutzer auflisten',
    'workflow.project.read': 'Projekte lesen',
    'workflow.project.create': 'Projekte anlegen',
    'workflow.project.update': 'Projekte bearbeiten',
    'workflow.project.move': 'Projekte verschieben',
    'workflow.project.handoff': 'Projekt übergeben',
    'workflow.project.delete': 'Projekt löschen',
    'workflow.photo_job.read': 'Fotoaufträge lesen',
    'workflow.photo_job.create': 'Fotoaufträge anlegen',
    'workflow.photo_job.update': 'Fotoaufträge bearbeiten',
    'workflow.photo_job.move': 'Fotoaufträge verschieben',
    'workflow.photo_job.handoff': 'Fotoauftrag übergeben',
    'workflow.photo_job.delete': 'Fotoauftrag löschen',
    'product.delete': 'Produkt löschen',
    'text_snippet.delete': 'Textbaustein löschen',
    'coupon.delete': 'Coupon löschen',
    'lightroom_catalog.delete': 'Lightroom-Katalog löschen',
    'trash.restore': 'Aus dem Papierkorb wiederherstellen',
    'invoice.manual_create': 'Dokument manuell erstellen',
    'stats.read': 'Statistiken lesen',
    'stats.admin.read': 'Download-Protokolle lesen',
};

const mcpGroupId = (permissionId: string): string => permissionId.split('.')[0] ?? permissionId;

/**
 * The backend sends `{permissions: [{id, tools}], ttl_days_max}`, not groups.
 * Derive the picker's display model from that flat list; the ids remain the
 * authoritative ceiling and are never widened here.
 */
export function mcpCatalogGroups(catalog: McpCatalog | null | undefined): McpPermissionGroupView[] {
    const groups = new Map<string, McpPermissionGroupView>();
    for (const permission of catalog?.permissions ?? []) {
        if (typeof permission?.id !== 'string' || permission.id.length === 0) continue;
        const tools = Array.isArray(permission.tools) ? permission.tools : [];
        const groupId = mcpGroupId(permission.id);
        let group = groups.get(groupId);
        if (!group) {
            group = {id: groupId, label: MCP_GROUP_LABELS[groupId] ?? groupId, permissions: []};
            groups.set(groupId, group);
        }
        group.permissions.push({
            id: permission.id,
            label: MCP_PERMISSION_LABELS[permission.id] ?? permission.id,
            description: tools.map(tool => tool?.description ?? '').filter(Boolean).join(' '),
            tool_names: tools.map(tool => tool?.name ?? '').filter(Boolean),
            read_only: tools.length > 0 && tools.every(tool => tool?.annotations?.readOnlyHint === true),
        });
    }
    return [...groups.values()];
}

/** Flatten the real (flat) catalog into the set of permission ids the caller may use. */
export function mcpCatalogPermissionIds(catalog: McpCatalog | null | undefined): string[] {
    const ids = new Set<string>();
    for (const permission of catalog?.permissions ?? []) {
        if (typeof permission?.id === 'string' && permission.id.length > 0) {
            ids.add(permission.id);
        }
    }
    return [...ids];
}

/**
 * Ordered ids of one display group, derived from the catalog only. Bulk
 * toggles use this list so no permission id can be invented in the UI.
 */
export function mcpGroupPermissionIds(catalog: McpCatalog | null | undefined, groupId: string): string[] {
    const ids = new Set<string>();
    for (const permission of catalog?.permissions ?? []) {
        if (typeof permission?.id === 'string'
            && permission.id.length > 0
            && mcpGroupId(permission.id) === groupId) {
            ids.add(permission.id);
        }
    }
    return [...ids];
}

export interface McpSelectionCounts {
    selected: number;
    total: number;
}

export interface McpSelectionSummary {
    permissions: McpSelectionCounts;
    tools: McpSelectionCounts;
}

/** Distinct tool names of the given known permission ids, in catalog order. */
const mcpToolNamesFor = (
    catalog: McpCatalog | null | undefined,
    permissionIds: readonly string[],
): string[] => {
    const allowed = new Set(permissionIds);
    const names = new Set<string>();
    for (const permission of catalog?.permissions ?? []) {
        if (!allowed.has(permission.id)) continue;
        for (const tool of Array.isArray(permission.tools) ? permission.tools : []) {
            if (typeof tool?.name === 'string' && tool.name.length > 0) names.add(tool.name);
        }
    }
    return [...names];
};

const mcpSummaryFor = (
    catalog: McpCatalog | null | undefined,
    knownIds: readonly string[],
    selected: readonly string[],
): McpSelectionSummary => {
    const selectedIds = new Set(selected);
    const activeIds = knownIds.filter(id => selectedIds.has(id));
    return {
        permissions: {selected: activeIds.length, total: knownIds.length},
        tools: {
            selected: mcpToolNamesFor(catalog, activeIds).length,
            total: mcpToolNamesFor(catalog, knownIds).length,
        },
    };
};

/**
 * Display-only counts for the whole catalog: how many known permissions and
 * their tools the current selection contains. Unknown and duplicate ids do
 * not count. This is a label, never an authorization check — the role ceiling
 * and the scope filter decide what may actually be sent.
 */
export function mcpSelectionSummary(
    catalog: McpCatalog | null | undefined,
    selected: readonly string[],
): McpSelectionSummary {
    return mcpSummaryFor(catalog, mcpCatalogPermissionIds(catalog), selected);
}

/** Display-only counts for one display group; same limits as `mcpSelectionSummary`. */
export function mcpGroupSelectionSummary(
    catalog: McpCatalog | null | undefined,
    groupId: string,
    selected: readonly string[],
): McpSelectionSummary {
    return mcpSummaryFor(catalog, mcpGroupPermissionIds(catalog, groupId), selected);
}

/**
 * D-139 §4: the role maximum is the ceiling; the user may only reduce it.
 * Nothing outside `maximum` survives, and duplicate selections collapse.
 */
export function effectiveMcpScopes(maximum: readonly string[], selected: readonly string[]): string[] {
    const allowed = new Set(maximum);
    return [...new Set(selected)].filter(id => allowed.has(id));
}

/**
 * KZ-11: an expired token is dead even though it was never revoked — the
 * list must say so instead of showing a working-looking „Aktiv" row.
 */
export function isMcpTokenExpired(token: Pick<McpToken, 'expires_at'>, now: Date = new Date()): boolean {
    if (token.expires_at === null) return false;
    const expiry = new Date(token.expires_at);
    return !Number.isNaN(expiry.getTime()) && expiry.getTime() <= now.getTime();
}

/** A reveal action exists only for a live (not revoked, not expired) token with a verified stored copy. */
export function canRevealMcpToken(token: Pick<McpToken, 'revoked_at' | 'secret_available' | 'expires_at'>): boolean {
    return token.revoked_at === null && token.secret_available === true && !isMcpTokenExpired(token);
}

/**
 * The list shows active accesses only: revocation removes the row at once,
 * while the API keeps the revoked token auditable (`revoked_at` is set).
 */
export function activeMcpTokens(tokens: readonly McpToken[]): McpToken[] {
    return tokens.filter(token => token.revoked_at === null);
}

/** Default deny: with no catalog (or an unknown permission) nothing is allowed. */
export function filterMcpScopes(scopes: readonly string[], catalog: McpCatalog | null | undefined): string[] {
    return effectiveMcpScopes(mcpCatalogPermissionIds(catalog), scopes);
}

/** True only when every requested id is a catalog permission — never widens. */
export function mcpScopesWithinCatalog(scopes: readonly string[], catalog: McpCatalog | null | undefined): boolean {
    const allowed = new Set(mcpCatalogPermissionIds(catalog));
    return scopes.every(id => allowed.has(id));
}

const isValidIPv4 = (value: string): boolean => {
    const octets = value.split('.');
    return octets.length === 4 && octets.every(octet =>
        /^\d{1,3}$/.test(octet) && Number(octet) <= 255,
    );
};

const isValidIPv6 = (value: string): boolean => {
    const halves = value.split('::');
    if (halves.length > 2) return false;
    const groupsOf = (part: string): string[] => part === '' ? [] : part.split(':');
    const groups = [...groupsOf(halves[0]), ...(halves.length === 2 ? groupsOf(halves[1]) : [])];
    if (halves.length === 1 && groups.length !== 8) return false;
    if (halves.length === 2 && groups.length >= 8) return false;
    return groups.every(group => group.includes('.') ? isValidIPv4(group) : /^[0-9a-fA-F]{1,4}$/.test(group));
};

/**
 * Basic client-side validation only — the server remains authoritative and
 * answers 422 for anything it rejects. Returns null for invalid input.
 * IPv6 is lowercased and whitespace is removed before it is sent.
 */
export function normalizeMcpIpRange(input: string): string | null {
    const trimmed = input.trim().replace(/\s+/g, '');
    if (trimmed === '') return null;
    const parts = trimmed.split('/');
    if (parts.length > 2) return null;
    const [address, prefix] = parts;
    if (prefix !== undefined && (!/^\d{1,3}$/.test(prefix))) return null;
    if (isValidIPv4(address)) {
        if (prefix !== undefined && Number(prefix) > 32) return null;
        return prefix === undefined ? address : `${address}/${Number(prefix)}`;
    }
    if (isValidIPv6(address)) {
        if (prefix !== undefined && Number(prefix) > 128) return null;
        const normalized = address.toLowerCase();
        return prefix === undefined ? normalized : `${normalized}/${Number(prefix)}`;
    }
    return null;
}

export interface McpIpRangeResult {
    ranges: string[];
    error: 'empty' | 'invalid' | 'duplicate' | null;
}

/** Adds one validated range without mutating the caller's array. */
export function addMcpIpRange(ranges: readonly string[], input: string): McpIpRangeResult {
    if (input.trim() === '') return {ranges: [...ranges], error: 'empty'};
    const normalized = normalizeMcpIpRange(input);
    if (normalized === null) return {ranges: [...ranges], error: 'invalid'};
    if (ranges.includes(normalized)) return {ranges: [...ranges], error: 'duplicate'};
    return {ranges: [...ranges, normalized], error: null};
}

/**
 * Redacts a last-used address before it reaches the DOM. Even if a backend
 * accidentally returned a raw value, only a prefix is rendered; unrecognised
 * values are dropped entirely rather than guessed at.
 */
export function maskMcpIp(value: string | null | undefined): string | null {
    if (!value) return null;
    const raw = value.trim();
    if (raw === '') return null;
    if (/[*•×]/.test(raw) || /redacted|maskiert/i.test(raw)) return raw.slice(0, 64);
    const [address, prefix] = raw.split('/');
    const maskedSuffix = prefix === undefined ? '' : `/${prefix}`;
    const v4 = /^(\d{1,3}\.\d{1,3})\.[\d*×x]{1,3}\.[\d*×x]{1,3}$/i.exec(address);
    if (v4) return `${v4[1]}.*.*${maskedSuffix}`;
    if (address.includes(':') && /^[0-9a-fA-F:.]*$/.test(address)) {
        const head = /^[0-9a-fA-F]{1,4}/.exec(address);
        if (head) return `${head[0]}::****${maskedSuffix}`;
    }
    return null;
}

/** German relative time for recent calls, an absolute date beyond seven days. */
export function formatMcpRelativeTime(value: string | null | undefined, now: Date = new Date()): string | null {
    if (!value) return null;
    const date = new Date(value);
    const diff = date.getTime() - now.getTime();
    if (Number.isNaN(diff)) return null;
    const formatter = new Intl.RelativeTimeFormat('de', {numeric: 'auto'});
    const absolute = Math.abs(diff);
    if (absolute < 60_000) return formatter.format(Math.round(diff / 1000), 'second');
    if (absolute < 3_600_000) return formatter.format(Math.round(diff / 60_000), 'minute');
    if (absolute < 86_400_000) return formatter.format(Math.round(diff / 3_600_000), 'hour');
    if (absolute < 7 * 86_400_000) return formatter.format(Math.round(diff / 86_400_000), 'day');
    return new Intl.DateTimeFormat('de-DE', {dateStyle: 'medium'}).format(date);
}

export const fetchMcpCatalog = (): Promise<McpCatalog> => fetcher<McpCatalog>(MCP_CATALOG_KEY);
export const fetchMcpTokens = (): Promise<{tokens: McpToken[]}> => fetcher<{tokens: McpToken[]}>(MCP_TOKENS_KEY);

export async function createMcpToken(input: McpCreateInput, catalog: McpCatalog | null | undefined): Promise<McpCreateResponse> {
    return apiMutate<McpCreateResponse>(MCP_TOKENS_KEY, 'POST', {
        name: input.name,
        ttl_days: input.ttl_days,
        scopes: filterMcpScopes(input.scopes, catalog),
        allowed_ip_ranges: input.allowed_ip_ranges,
    });
}

export async function updateMcpToken(input: McpUpdateInput, catalog: McpCatalog | null | undefined): Promise<{token: McpToken}> {
    return apiMutate<{token: McpToken}>(`${MCP_TOKENS_KEY}/${encodeURIComponent(input.id)}`, 'PUT', {
        name: input.name,
        ttl_days: input.ttl_days,
        scopes: filterMcpScopes(input.scopes, catalog),
        allowed_ip_ranges: input.allowed_ip_ranges,
    });
}

export async function revokeMcpToken(id: string): Promise<void> {
    await apiMutate<{success: boolean}>(`${MCP_TOKENS_KEY}/${encodeURIComponent(id)}`, 'DELETE');
}

/** The owner's audited re-copy flow. Never cached or written into SWR state. */
export async function revealMcpToken(id: string): Promise<McpRevealResponse> {
    return apiMutate<McpRevealResponse>(`${MCP_TOKENS_KEY}/${encodeURIComponent(id)}/secret`, 'POST');
}

export function fetchMcpUsage(days: number, userId: string | null = null): Promise<McpUsageResponse> {
    return fetcher<McpUsageResponse>(mcpUsageKey(days, userId));
}

/**
 * CSV cells are always quoted; leading formula characters cannot execute.
 * `-` belongs to the set as well: a cell like `-2+3` is evaluated by
 * spreadsheet software even without a leading `=`.
 */
function csvCell(value: string | number | null | undefined): string {
    const raw = value === null || value === undefined ? '' : String(value);
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;

    return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * The export is built from the already loaded table rows only. Its columns are
 * an explicit allowlist: no IP, no secret, no token hash, no tool arguments and
 * no extra fetch. ISO timestamps keep the values machine-readable.
 */
export function mcpUsageCsv(rows: readonly McpUsageRow[]): string {
    const header = ['Nutzer', 'E-Mail', 'Zugang', 'Tool', 'Letzte Nutzung', 'Aufrufe'].join(';');
    const lines = rows.map(row => [
        csvCell(row.user_name),
        csvCell(row.user_email),
        csvCell(row.token_name),
        csvCell(row.top_tool),
        csvCell(row.last_used_at),
        csvCell(row.usage_count),
    ].join(';'));

    return [header, ...lines].join('\r\n') + '\r\n';
}

/** Filename carries both the selected period and the export date. */
export function mcpUsageCsvFilename(days: number, now: Date = new Date()): string {
    return `mcp-nutzung-${days}-tage-${now.toISOString().slice(0, 10)}.csv`;
}

/**
 * SWR state for the self-service page. `enabled` is false until /api/auth/me
 * has resolved a user, so an anonymous render cannot issue the protected reads.
 * The one-time secret is deliberately NOT written to any SWR key: it only ever
 * lives in the view's component state.
 */
export function useMcpAccess(enabled: boolean) {
    const {mutate} = useSWRConfig();
    const catalog = useSWR<McpCatalog>(enabled ? MCP_CATALOG_KEY : null, fetchMcpCatalog, {
        shouldRetryOnError: false,
    });
    const tokens = useSWR<{tokens: McpToken[]}>(enabled ? MCP_TOKENS_KEY : null, fetchMcpTokens, {
        shouldRetryOnError: false,
    });

    const revalidate = async () => {
        await Promise.all([mutate(MCP_CATALOG_KEY), mutate(MCP_TOKENS_KEY)]);
    };

    const createToken = async (input: McpCreateInput): Promise<McpCreateResponse> => {
        const response = await createMcpToken(input, catalog.data);
        await revalidate();
        return response;
    };

    const updateToken = async (input: McpUpdateInput): Promise<void> => {
        await updateMcpToken(input, catalog.data);
        await revalidate();
    };

    const revokeToken = async (id: string): Promise<void> => {
        await revokeMcpToken(id);
        await revalidate();
    };

    // A reveal adds an audit row only; the token itself is unchanged, so no
    // SWR revalidation is needed and the URL never enters a cache key.
    const revealToken = async (id: string): Promise<McpRevealResponse> => revealMcpToken(id);

    return {
        catalog: catalog.data,
        /** Display groups derived from the real flat payload, for view + picker. */
        permissionGroups: mcpCatalogGroups(catalog.data),
        catalogError: catalog.error,
        catalogLoading: catalog.isLoading,
        tokens: activeMcpTokens(tokens.data?.tokens ?? []),
        tokensError: tokens.error,
        tokensLoading: tokens.isLoading,
        createToken,
        updateToken,
        revokeToken,
        revealToken,
    };
}

export function useMcpUsage(days: number, userId: string | null = null, enabled = true) {
    const usage = useSWR<McpUsageResponse>(enabled ? mcpUsageKey(days, userId) : null,
        () => fetchMcpUsage(days, userId), {shouldRetryOnError: false});
    return {
        rows: usage.data?.rows ?? [],
        /** Brand-wide overview: stays complete while a user filter is active. */
        perUser: usage.data?.per_user ?? [],
        perTool: usage.data?.per_tool ?? [],
        error: usage.error,
        isLoading: usage.isLoading,
    };
}

import { describe, expect, it } from 'vitest';
import {
    activeMcpTokens,
    addMcpIpRange,
    effectiveMcpScopes,
    filterMcpScopes,
    formatMcpRelativeTime,
    maskMcpIp,
    mcpCatalogGroups,
    mcpUsageKey,
    mcpCatalogPermissionIds,
    mcpGroupPermissionIds,
    mcpGroupSelectionSummary,
    mcpScopesWithinCatalog,
    mcpSelectionSummary,
    mcpTtlDaysFromSelect,
    mcpTtlSelectForExpiry,
    normalizeMcpIpRange,
} from '../useMcpAccess';
import type { McpCatalog, McpToken } from '../../api';

/** The real `GET /api/mcp/catalog` payload (McpAccessController::catalog). */
const catalog: McpCatalog = {
    permissions: [
        {
            id: 'search.read',
            tools: [{
                name: 'search.query',
                description: 'Durchsucht die eigenen Galerien und Fotos.',
                annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
            }],
        },
        {
            id: 'gallery.read',
            tools: [{
                name: 'gallery.list_managed',
                description: 'Listet die verwalteten Galerien auf.',
                annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
            }],
        },
    ],
    ttl_days_max: 365,
};

const emptyCatalog: McpCatalog = {permissions: [], ttl_days_max: 365};

const tool = (name: string) => ({name, description: name, annotations: {readOnlyHint: true}});

/** Two search permissions (one with two tools) and one gallery permission. */
const pickerCatalog: McpCatalog = {
    permissions: [
        {id: 'search.read', tools: [tool('search.query')]},
        {id: 'search.export', tools: [tool('search.export_csv'), tool('search.export_pdf')]},
        {id: 'gallery.read', tools: [tool('gallery.list_managed')]},
    ],
    ttl_days_max: 365,
};

describe('MCP catalog payload shape (D-139 / issue #326)', () => {
    it('derives German display groups from the flat backend payload', () => {
        const groups = mcpCatalogGroups(catalog);
        expect(groups.map(group => group.id)).toEqual(['search', 'gallery']);
        expect(groups.map(group => group.label)).toEqual(['Suche', 'Galerien']);
        expect(groups[0]?.permissions[0]).toEqual({
            id: 'search.read',
            label: 'Suche lesen',
            description: 'Durchsucht die eigenen Galerien und Fotos.',
            tool_names: ['search.query'],
            read_only: true,
        });
    });

    it('labels the split statistics permissions and keeps one display group (#366)', () => {
        const groups = mcpCatalogGroups({
            permissions: [
                {id: 'stats.read', tools: [tool('stats.summary')]},
                {id: 'stats.admin.read', tools: [tool('stats.logs')]},
            ],
            ttl_days_max: 365,
        });
        expect(groups).toHaveLength(1);
        expect(groups[0]?.id).toBe('stats');
        expect(groups[0]?.label).toBe('Statistiken');
        expect(groups[0]?.permissions.map(permission => [permission.id, permission.label])).toEqual([
            ['stats.read', 'Statistiken lesen'],
            ['stats.admin.read', 'Download-Protokolle lesen'],
        ]);
    });

    it('derives read_only from tool annotations and keeps unknown ids visible', () => {
        const groups = mcpCatalogGroups({
            permissions: [
                {
                    id: 'gallery.update',
                    tools: [{name: 'gallery.update', description: 'Ändert die Daten einer Galerie.', annotations: {readOnlyHint: false}}],
                },
                {id: 'future.permission', tools: []},
            ],
            ttl_days_max: 365,
        });
        expect(groups.map(group => group.id)).toEqual(['gallery', 'future']);
        expect(groups[0]?.permissions[0]?.read_only).toBe(false);
        expect(groups[1]?.permissions[0]?.label).toBe('future.permission');
        expect(mcpCatalogPermissionIds(catalog)).toEqual(['search.read', 'gallery.read']);
        expect(mcpCatalogPermissionIds(emptyCatalog)).toEqual([]);
        expect(mcpCatalogGroups(emptyCatalog)).toEqual([]);
        expect(mcpCatalogGroups(null)).toEqual([]);
        expect(mcpCatalogGroups(undefined)).toEqual([]);
    });
});

describe('MCP scope derivation (D-139 / issue #326)', () => {
    it('flattens the grouped catalog into permission ids', () => {
        expect(mcpCatalogPermissionIds(catalog)).toEqual(['search.read', 'gallery.read']);
        expect(mcpCatalogPermissionIds(null)).toEqual([]);
        expect(mcpCatalogPermissionIds(undefined)).toEqual([]);
    });

    it('accepts only scopes that are contained in the catalog (default deny)', () => {
        expect(mcpScopesWithinCatalog([], catalog)).toBe(true);
        expect(mcpScopesWithinCatalog(['search.read'], catalog)).toBe(true);
        expect(mcpScopesWithinCatalog(['search.read', 'gallery.read'], catalog)).toBe(true);
        expect(mcpScopesWithinCatalog(['invoice.manual.render'], catalog)).toBe(false);
        expect(mcpScopesWithinCatalog(['search.read', 'unknown'], catalog)).toBe(false);
        // No catalog means no known ceiling: even an empty request is fine,
        // anything else must not be sent.
        expect(mcpScopesWithinCatalog([], null)).toBe(true);
        expect(mcpScopesWithinCatalog(['search.read'], null)).toBe(false);
    });

    it('drops unknown scopes instead of widening the request', () => {
        expect(filterMcpScopes(['search.read', 'unknown', 'gallery.read'], catalog))
            .toEqual(['search.read', 'gallery.read']);
        expect(filterMcpScopes(['unknown'], catalog)).toEqual([]);
        expect(filterMcpScopes(['search.read'], undefined)).toEqual([]);
    });

    it('reduces a selection to the role maximum and never adds a permission', () => {
        const maximum = ['search.read', 'gallery.read'];
        expect(effectiveMcpScopes(maximum, ['search.read'])).toEqual(['search.read']);
        expect(effectiveMcpScopes(maximum, ['search.read', 'admin.delete'])).toEqual(['search.read']);
        expect(effectiveMcpScopes(maximum, [])).toEqual([]);
        expect(effectiveMcpScopes(maximum, ['search.read', 'search.read'])).toEqual(['search.read']);
        expect(effectiveMcpScopes([], ['search.read'])).toEqual([]);
    });

    it('maps only known select values to a TTL, everything else to no expiry', () => {
        expect(mcpTtlDaysFromSelect('')).toBeNull();
        expect(mcpTtlDaysFromSelect('7')).toBe(7);
        expect(mcpTtlDaysFromSelect('30')).toBe(30);
        expect(mcpTtlDaysFromSelect('90')).toBe(90);
        expect(mcpTtlDaysFromSelect('365')).toBe(365);
        expect(mcpTtlDaysFromSelect('999')).toBeNull();
        expect(mcpTtlDaysFromSelect('not-a-number')).toBeNull();
    });

    it('prefills the edit TTL select only from a known preset', () => {
        const created = '2026-01-01T00:00:00Z';
        expect(mcpTtlSelectForExpiry(created, null)).toBe('');
        expect(mcpTtlSelectForExpiry(created, '2026-01-31T00:00:00Z')).toBe('30');
        expect(mcpTtlSelectForExpiry(created, '2026-04-05T00:00:00Z')).toBe('');
        expect(mcpTtlSelectForExpiry('invalid', '2026-01-31T00:00:00Z')).toBe('');
    });

    it('masks raw and already-redacted last-used IPs without leaking a full address', () => {
        expect(maskMcpIp(null)).toBeNull();
        expect(maskMcpIp('203.0.113.7')).toBe('203.0.*.*');
        expect(maskMcpIp('203.0.113.***')).toBe('203.0.113.***');
        expect(maskMcpIp('2001:db8:1234:5678::1')).toBe('2001::****');
        expect(maskMcpIp('not-an-ip')).toBeNull();
        expect(maskMcpIp('192.168.1.20')).not.toContain('192.168.1.20');
    });

    it('formats recent calls relatively and old calls as an absolute German date', () => {
        const now = new Date('2026-12-07T12:00:00Z');
        expect(formatMcpRelativeTime(null, now)).toBeNull();
        expect(formatMcpRelativeTime('2026-12-07T11:59:30Z', now)).toMatch(/vor|jetzt/);
        expect(formatMcpRelativeTime('2026-12-05T12:00:00Z', now)).toContain('vor');
        const old = formatMcpRelativeTime('2026-01-01T12:00:00Z', now);
        expect(old).not.toBeNull();
        expect(old).toMatch(/\d/);
    });
});

describe('MCP selection counters and bulk ids (issue #360)', () => {
    it('counts an empty selection against the whole catalog', () => {
        expect(mcpSelectionSummary(pickerCatalog, [])).toEqual({
            permissions: {selected: 0, total: 3},
            tools: {selected: 0, total: 4},
        });
        expect(mcpSelectionSummary(emptyCatalog, [])).toEqual({
            permissions: {selected: 0, total: 0},
            tools: {selected: 0, total: 0},
        });
        expect(mcpSelectionSummary(null, ['search.read'])).toEqual({
            permissions: {selected: 0, total: 0},
            tools: {selected: 0, total: 0},
        });
    });

    it('counts partial and complete selections from permission.tools', () => {
        expect(mcpSelectionSummary(pickerCatalog, ['search.read'])).toEqual({
            permissions: {selected: 1, total: 3},
            tools: {selected: 1, total: 4},
        });
        expect(mcpSelectionSummary(pickerCatalog, ['search.export', 'gallery.read'])).toEqual({
            permissions: {selected: 2, total: 3},
            tools: {selected: 3, total: 4},
        });
        expect(mcpSelectionSummary(pickerCatalog, ['search.read', 'search.export', 'gallery.read'])).toEqual({
            permissions: {selected: 3, total: 3},
            tools: {selected: 4, total: 4},
        });
    });

    it('ignores unknown and duplicate selected ids', () => {
        expect(mcpSelectionSummary(pickerCatalog, ['unknown.permission', 'search.read'])).toEqual({
            permissions: {selected: 1, total: 3},
            tools: {selected: 1, total: 4},
        });
        expect(mcpSelectionSummary(pickerCatalog, ['search.read', 'search.read', 'gallery.read'])).toEqual({
            permissions: {selected: 2, total: 3},
            tools: {selected: 2, total: 4},
        });
    });

    it('keeps group counts inside their own boundary', () => {
        expect(mcpGroupSelectionSummary(pickerCatalog, 'search', ['search.read'])).toEqual({
            permissions: {selected: 1, total: 2},
            tools: {selected: 1, total: 3},
        });
        expect(mcpGroupSelectionSummary(pickerCatalog, 'gallery', ['search.read'])).toEqual({
            permissions: {selected: 0, total: 1},
            tools: {selected: 0, total: 1},
        });
        expect(mcpGroupSelectionSummary(pickerCatalog, 'gallery', ['gallery.read', 'unknown.permission'])).toEqual({
            permissions: {selected: 1, total: 1},
            tools: {selected: 1, total: 1},
        });
        expect(mcpGroupSelectionSummary(pickerCatalog, 'unknown', ['search.read'])).toEqual({
            permissions: {selected: 0, total: 0},
            tools: {selected: 0, total: 0},
        });
    });

    it('returns only catalog ids for all/group toggles, never invented ones', () => {
        expect(mcpCatalogPermissionIds(pickerCatalog)).toEqual(['search.read', 'search.export', 'gallery.read']);
        expect(mcpGroupPermissionIds(pickerCatalog, 'search')).toEqual(['search.read', 'search.export']);
        expect(mcpGroupPermissionIds(pickerCatalog, 'gallery')).toEqual(['gallery.read']);
        expect(mcpGroupPermissionIds(pickerCatalog, 'unknown')).toEqual([]);
        expect(mcpGroupPermissionIds(null, 'search')).toEqual([]);

        const duplicated: McpCatalog = {
            permissions: [
                {id: 'search.read', tools: [tool('search.query')]},
                {id: 'search.read', tools: [tool('search.export_csv')]},
            ],
            ttl_days_max: 365,
        };
        expect(mcpGroupPermissionIds(duplicated, 'search')).toEqual(['search.read']);
        expect(mcpSelectionSummary(duplicated, ['search.read', 'search.read'])).toEqual({
            permissions: {selected: 1, total: 1},
            tools: {selected: 2, total: 2},
        });
    });

    it('counts a tool name once even when two permissions list it', () => {
        const shared: McpCatalog = {
            permissions: [
                {id: 'a.read', tools: [tool('shared.tool')]},
                {id: 'b.read', tools: [tool('shared.tool')]},
            ],
            ttl_days_max: 365,
        };
        expect(mcpSelectionSummary(shared, ['a.read', 'b.read']).tools).toEqual({selected: 1, total: 1});
    });
});

describe('MCP IP allowlist input helper (issue #326)', () => {
    it('accepts IPv4, IPv6 and CIDR blocks and normalizes them', () => {
        expect(normalizeMcpIpRange(' 203.0.113.7 ')).toBe('203.0.113.7');
        expect(normalizeMcpIpRange('203.0.113.0/24')).toBe('203.0.113.0/24');
        expect(normalizeMcpIpRange('2001:DB8::1')).toBe('2001:db8::1');
        expect(normalizeMcpIpRange('2001:db8::/32')).toBe('2001:db8::/32');
        expect(normalizeMcpIpRange('::ffff:192.0.2.1')).toBe('::ffff:192.0.2.1');
    });

    it('rejects invalid addresses, prefixes and free text', () => {
        expect(normalizeMcpIpRange('')).toBeNull();
        expect(normalizeMcpIpRange('999.1.1.1')).toBeNull();
        expect(normalizeMcpIpRange('203.0.113.0/33')).toBeNull();
        expect(normalizeMcpIpRange('2001:db8::/129')).toBeNull();
        expect(normalizeMcpIpRange('example.com')).toBeNull();
    });

    it('drops revoked tokens from the self-service list without mutating the payload', () => {
        const active = {id: 'active', revoked_at: null} as McpToken;
        const revoked = {id: 'revoked', revoked_at: '2026-12-07T10:00:00Z'} as McpToken;
        const source = [active, revoked];

        expect(activeMcpTokens(source)).toEqual([active]);
        expect(source).toEqual([active, revoked]);
    });

    it('adds ranges immutably and reports empty, invalid and duplicate input', () => {
        expect(addMcpIpRange([], '203.0.113.0/24')).toEqual({ranges: ['203.0.113.0/24'], error: null});
        expect(addMcpIpRange(['203.0.113.0/24'], ' 203.0.113.0/24 ')).toEqual({
            ranges: ['203.0.113.0/24'],
            error: 'duplicate',
        });
        expect(addMcpIpRange([], ' ')).toEqual({ranges: [], error: 'empty'});
        expect(addMcpIpRange([], 'nope')).toEqual({ranges: [], error: 'invalid'});
        const original = ['2001:db8::/32'];
        const result = addMcpIpRange(original, '198.51.100.4');
        expect(original).toEqual(['2001:db8::/32']);
        expect(result.ranges).toEqual(['2001:db8::/32', '198.51.100.4']);
    });
});

describe('MCP usage filter key (issue #328)', () => {
    it('encodes the optional user filter without changing the overview key', () => {
        expect(mcpUsageKey(30)).toBe('/api/management/mcp/usage?days=30');
        expect(mcpUsageKey(30, null)).toBe('/api/management/mcp/usage?days=30');
        expect(mcpUsageKey(7, 'user a')).toBe('/api/management/mcp/usage?days=7&user_id=user%20a');
    });
});

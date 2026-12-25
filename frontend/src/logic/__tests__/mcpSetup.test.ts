import { describe, expect, it } from 'vitest';
import type { McpCatalog } from '../../api';
import {
    MCP_SECRET_MASK,
    MCP_SETUP_PATH,
    maskMcpSecretInText,
    maskMcpSecretUrl,
    mcpBaseEndpointFromUrl,
    mcpCliLoginCommand,
    mcpCliSecretStdinCommand,
    mcpClientConfigBearerJson,
    mcpClientConfigUrlJson,
    mcpScopesWithinCatalog,
    mcpSecretFromUrl,
    mcpSetupCopyBlocks,
    mcpSetupDeepLink,
    mcpSetupKnownScopes,
    mcpSetupTtlDays,
    parseMcpSetupQuery,
} from '../mcpSetup';

const origin = 'https://portal.test';
const secret = 'S'.repeat(64);
const secretUrl = `${origin}/api/mcp/${secret}`;
const catalog: McpCatalog = {
    permissions: [
        { id: 'search.read', tools: [{ name: 'search.query', description: '', annotations: {} }] },
        { id: 'notification.read', tools: [{ name: 'notification.preferences_get', description: '', annotations: {} }] },
    ],
    ttl_days_max: 365,
};

describe('mcpSetup copy blocks', () => {
    it('derives URL, CLI command and both client config variants from the secret URL', () => {
        expect(mcpSecretFromUrl(secretUrl)).toBe(secret);
        expect(mcpBaseEndpointFromUrl(secretUrl)).toBe(`${origin}/api/mcp`);

        const blocks = mcpSetupCopyBlocks(secretUrl);
        expect(blocks).not.toBeNull();
        expect(blocks?.url).toBe(secretUrl);
        expect(blocks?.secret).toBe(secret);
        expect(blocks?.apiBaseUrl).toBe(`${origin}/api/mcp`);
        expect(mcpCliLoginCommand(secretUrl)).toBe(`portal-mcp login --url '${secretUrl}'`);
        expect(mcpCliSecretStdinCommand(secretUrl)).toBe(
            `portal-mcp login --url '${origin}/api/mcp' --secret-stdin`,
        );
        expect(blocks?.cliLogin).toBe(mcpCliLoginCommand(secretUrl));
        expect(blocks?.cliStdin).toBe(mcpCliSecretStdinCommand(secretUrl));
        expect(blocks?.cliStdin).not.toContain(secret);

        expect(mcpClientConfigUrlJson(secretUrl)).toBe(
            JSON.stringify({ type: 'remote', url: secretUrl }),
        );
        expect(mcpClientConfigBearerJson(secretUrl)).toBe(
            JSON.stringify({
                type: 'remote',
                url: `${origin}/api/mcp`,
                headers: { Authorization: `Bearer ${secret}` },
            }),
        );
        expect(blocks?.clientUrlConfig).toBe(mcpClientConfigUrlJson(secretUrl));
        expect(blocks?.clientBearerConfig).toBe(mcpClientConfigBearerJson(secretUrl));
    });

    it('quotes single quotes in a URL so the CLI command is shell-safe', () => {
        const quotedUrl = `${origin}/api/mcp/it's-a-secret`;
        expect(mcpCliLoginCommand(quotedUrl)).toBe(
            `portal-mcp login --url '${origin}/api/mcp/it'\\''s-a-secret'`,
        );
    });

    it('refuses to generate secret-dependent blocks without a secret path segment', () => {
        expect(mcpSetupCopyBlocks(`${origin}/api/mcp`)).toBeNull();
        expect(mcpCliLoginCommand(`${origin}/api/mcp`)).toBe('');
        expect(mcpCliSecretStdinCommand(`${origin}/api/mcp`)).toBe('');
        expect(mcpClientConfigUrlJson(`${origin}/api/mcp`)).toBe('');
        expect(mcpClientConfigBearerJson(`${origin}/api/mcp`)).toBe('');
    });
});

describe('mcpSetup deep link and query', () => {
    it('builds the base setup deep link without any secret', () => {
        expect(MCP_SETUP_PATH).toBe('/mcp?setup=1');
        expect(mcpSetupDeepLink(origin)).toBe(`${origin}/mcp?setup=1`);
        expect(mcpSetupDeepLink(`${origin}/`)).toBe(`${origin}/mcp?setup=1`);
        expect(mcpSetupDeepLink(origin)).not.toContain(secret);
    });

    it('preselects an active token id and rejects secret-shaped values', () => {
        const tokenId = '123e4567-e89b-12d3-a456-426614174000';
        expect(mcpSetupDeepLink(origin, tokenId)).toBe(`${origin}/mcp?setup=1&token=${tokenId}`);
        expect(mcpSetupDeepLink(origin, secret)).toBe(`${origin}/mcp?setup=1`);

        expect(parseMcpSetupQuery('?setup=1')).toEqual({ setup: true, tokenId: null });
        expect(parseMcpSetupQuery(`?setup=1&token=${tokenId}`)).toEqual({ setup: true, tokenId });
        expect(parseMcpSetupQuery(`?setup=1&token=${secret}`)).toEqual({ setup: true, tokenId: null });
        expect(parseMcpSetupQuery('')).toEqual({ setup: false, tokenId: null });
        expect(parseMcpSetupQuery(new URLSearchParams('setup=1&token=token-1'))).toEqual({
            setup: true,
            tokenId: 'token-1',
        });
    });
});

describe('mcpSetup secret masking', () => {
    it('redacts the secret inside URLs, CLI commands and JSON configs', () => {
        const blocks = mcpSetupCopyBlocks(secretUrl);
        expect(blocks).not.toBeNull();
        expect(maskMcpSecretUrl(secretUrl)).toBe(`${origin}/api/mcp/${MCP_SECRET_MASK}`);
        for (const value of [blocks?.url, blocks?.cliLogin, blocks?.clientUrlConfig, blocks?.clientBearerConfig]) {
            expect(value).toBeTruthy();
            const masked = maskMcpSecretInText(value ?? '', secret);
            expect(masked).not.toContain(secret);
            expect(masked).toContain(MCP_SECRET_MASK);
        }
        expect(maskMcpSecretInText('no secret here', secret)).toBe('no secret here');
    });
});

describe('mcpSetup TTL and scope helpers', () => {
    it('maps TTL presets and rejects unknown values instead of inventing no-expiry', () => {
        expect(mcpSetupTtlDays('')).toBeNull();
        expect(mcpSetupTtlDays('7')).toBe(7);
        expect(mcpSetupTtlDays('30')).toBe(30);
        expect(mcpSetupTtlDays('90')).toBe(90);
        expect(mcpSetupTtlDays('365')).toBe(365);
        expect(() => mcpSetupTtlDays('9999')).toThrow('Unbekannter MCP-Ablaufwert');
    });

    it('keeps only distinct catalog scopes and never widens them', () => {
        expect(mcpSetupKnownScopes(['search.read', 'search.read', 'unknown.write'], catalog))
            .toEqual(['search.read']);
        expect(mcpScopesWithinCatalog(['search.read', 'notification.read'], catalog)).toBe(true);
        expect(mcpScopesWithinCatalog(['search.read', 'unknown.write'], catalog)).toBe(false);
        expect(mcpSetupKnownScopes(['search.read'], null)).toEqual([]);
    });
});

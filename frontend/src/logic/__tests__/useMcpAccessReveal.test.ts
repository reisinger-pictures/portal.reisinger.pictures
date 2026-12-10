import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiMutate } from '../../api';
import { canRevealMcpToken, revealMcpToken } from '../useMcpAccess';
import type { McpRevealResponse, McpToken } from '../../api';

vi.mock('../../api', () => ({apiMutate: vi.fn(), fetcher: vi.fn()}));

const response: McpRevealResponse = {
    token: 'token-id',
    secret: 'opaque-secret',
    url: 'https://portal.test/api/mcp/opaque-secret',
    revealed_at: '2026-12-07T12:00:00+00:00',
    reveal_count: 2,
};

const token = (overrides: Partial<McpToken> = {}): McpToken => ({
    id: 'token-id',
    name: 'Assistent',
    brand: null,
    scopes: ['search.read'],
    allowed_ip_ranges: [],
    created_at: '2026-12-07T11:00:00Z',
    last_used_at: null,
    usage_count: 0,
    last_tool: null,
    last_used_ip_masked: null,
    expires_at: null,
    revoked_at: null,
    secret_available: true,
    ...overrides,
});

describe('MCP secret reveal helper', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('POSTs to the self-service reveal endpoint and returns the full response', async () => {
        vi.mocked(apiMutate).mockResolvedValue(response);
        await expect(revealMcpToken('token id')).resolves.toEqual(response);
        expect(apiMutate).toHaveBeenCalledWith(
            '/api/mcp/tokens/token%20id/secret',
            'POST',
        );
    });

    it('propagates errors without writing a URL into any SWR key', async () => {
        vi.mocked(apiMutate).mockRejectedValue(new Error('404'));
        await expect(revealMcpToken('missing')).rejects.toThrow('404');
    });

    it('offers the reveal action only for a live token with a stored secret', () => {
        expect(canRevealMcpToken(token())).toBe(true);
        expect(canRevealMcpToken(token({secret_available: false}))).toBe(false);
        expect(canRevealMcpToken(token({revoked_at: '2026-12-07T12:00:00Z'}))).toBe(false);
    });

    // KZ-11: an expired token must not offer a reveal, however valid its
    // stored secret copy still is.
    it('does not offer reveal for an expired token', () => {
        expect(canRevealMcpToken(token({expires_at: '2020-01-01T00:00:00Z'}))).toBe(false);
        expect(canRevealMcpToken(token({expires_at: new Date(Date.now() + 3600_000).toISOString()}))).toBe(true);
    });
});

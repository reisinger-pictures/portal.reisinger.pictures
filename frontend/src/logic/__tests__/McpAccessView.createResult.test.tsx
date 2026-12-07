import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpCreateResponse, McpToken } from '../../api';
import { copyTextToClipboard } from '../../logic/modelContactSheet';
import { renderWithProviders } from '../../test-setup';
import McpAccessView from '../../ui/McpAccessView';
import { useAuth } from '../useAuth';
import { useMcpAccess } from '../useMcpAccess';

vi.mock('../../logic/modelContactSheet', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../logic/modelContactSheet')>();
    return { ...actual, copyTextToClipboard: vi.fn() };
});
vi.mock('../useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('../useMcpAccess', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useMcpAccess')>();
    return { ...actual, useMcpAccess: vi.fn() };
});
vi.mock('../../ui/components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../ui/components/UIContext', () => ({ useUI: () => ({ showToast: vi.fn() }) }));

const token: McpToken = {
    id: 'token-1',
    name: 'Test-Zugang',
    brand: null,
    scopes: [],
    allowed_ip_ranges: [],
    created_at: '2026-01-01T00:00:00Z',
    last_used_at: null,
    usage_count: 0,
    last_tool: null,
    last_used_ip_masked: null,
    expires_at: null,
    revoked_at: null,
    secret_available: true,
};
const createdUrl = 'https://mcp.portal.test/s/secret-in-the-url';
const createResponse: McpCreateResponse = { ...token, token: token.id, url: createdUrl };
const createToken = vi.fn(async () => createResponse);

/**
 * The store response has no `secret` field: the secret is embedded in `url`.
 * The create-result card must therefore show the URL and no empty "Secret:" line.
 */
describe('McpAccessView create result', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(copyTextToClipboard).mockResolvedValue(undefined);
        vi.mocked(useAuth).mockReturnValue({ user: { id: 'u1' }, isLoading: false } as never);
        vi.mocked(useMcpAccess).mockReturnValue({
            catalog: { permissions: [], ttl_days_max: 365 },
            permissionGroups: [],
            catalogError: undefined,
            catalogLoading: false,
            tokens: [],
            tokensError: undefined,
            tokensLoading: false,
            createToken,
            updateToken: vi.fn(),
            revokeToken: vi.fn(),
            revealToken: vi.fn(),
        } as never);
    });

    it('shows the secret-bearing URL but no separate "Secret:" label', async () => {
        const createHasNoSecret: 'secret' extends keyof McpCreateResponse ? false : true = true;
        expect(createHasNoSecret).toBe(true);

        const user = userEvent.setup();
        renderWithProviders(<McpAccessView />);

        await user.type(screen.getByLabelText('Name des Zugangs'), 'Test-Zugang');
        await user.click(screen.getByRole('button', { name: 'Zugang erstellen' }));

        expect(await screen.findByTestId('mcp-create-result')).toBeInTheDocument();
        const urlInput = screen.getByTestId('mcp-secret-url');
        expect(urlInput).toHaveValue(createdUrl);
        expect(screen.queryByText('Secret:')).not.toBeInTheDocument();
        expect(screen.getByText(/Diese URL enthält das Secret/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'URL kopieren' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Verstanden, ausblenden' })).toBeInTheDocument();

        await user.click(urlInput);
        expect(urlInput).toHaveProperty('selectionStart', 0);
        expect(urlInput).toHaveProperty('selectionEnd', createdUrl.length);

        await user.click(screen.getByRole('button', { name: 'URL kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(createdUrl);
        await waitFor(() => expect(screen.getByText('URL kopiert')).toBeInTheDocument());
    });
});

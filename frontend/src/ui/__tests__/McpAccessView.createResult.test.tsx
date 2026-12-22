import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpCreateResponse, McpToken } from '../../api';
import { copyTextToClipboard } from '../../logic/modelContactSheet';
import { renderWithProviders } from '../../test-setup';
import McpAccessView from '../McpAccessView';
import { useAuth } from '../../logic/useAuth';
import { useMcpAccess } from '../../logic/useMcpAccess';

vi.mock('../../logic/modelContactSheet', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../logic/modelContactSheet')>();
    return { ...actual, copyTextToClipboard: vi.fn() };
});
vi.mock('../../logic/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('../../logic/useMcpAccess', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../logic/useMcpAccess')>();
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
        // KZ-10: numbered next steps say where the URL goes.
        const steps = screen.getByTestId('mcp-create-result-next-steps');
        expect(steps).toHaveTextContent(/URL kopieren/);
        expect(steps).toHaveTextContent(/als MCP-Server/);
        expect(steps).toHaveTextContent(/Verbindung testen/);
        expect(steps.querySelectorAll('li')).toHaveLength(3);

        await user.click(urlInput);
        expect(urlInput).toHaveProperty('selectionStart', 0);
        expect(urlInput).toHaveProperty('selectionEnd', createdUrl.length);

        await user.click(screen.getByRole('button', { name: 'URL kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(createdUrl);
        await waitFor(() => expect(screen.getByText('URL kopiert')).toBeInTheDocument());
    });

    // KZ-11/KZ-09: an expired token is badged „Abgelaufen“ and offers no
    // reveal; a token without expiry says „Kein Ablauf“ instead of „—“.
    it('badges expired tokens, hides their reveal and names missing expiry', () => {
        const expired = { ...token, id: 'token-expired', name: 'Alter Zugang', expires_at: '2020-01-01T00:00:00Z' };
        vi.mocked(useMcpAccess).mockReturnValue({
            catalog: { permissions: [], ttl_days_max: 365 },
            permissionGroups: [],
            catalogError: undefined,
            catalogLoading: false,
            tokens: [expired, token],
            tokensError: undefined,
            tokensLoading: false,
            createToken,
            updateToken: vi.fn(),
            revokeToken: vi.fn(),
            revealToken: vi.fn(),
        } as never);

        renderWithProviders(<McpAccessView />);

        expect(screen.getByText('Abgelaufen')).toBeInTheDocument();
        expect(screen.getByText('Aktiv')).toBeInTheDocument();
        expect(screen.getAllByText(/Kein Ablauf/).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'URL von Alter Zugang anzeigen' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'URL von Test-Zugang anzeigen' })).toHaveClass('min-h-11');
        expect(screen.getByRole('button', { name: 'Zugang Alter Zugang widerrufen' })).toHaveClass('min-h-11');
    });
});

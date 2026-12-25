import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { McpCreateResponse, McpRevealResponse, McpToken } from '../../api';
import { copyTextToClipboard } from '../../logic/modelContactSheet';
import { renderWithProviders } from '../../test-setup';
import { useAuth } from '../../logic/useAuth';
import { useMcpAccess } from '../../logic/useMcpAccess';
import McpSetupView from '../McpSetupView';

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
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../ui/components/UIContext', () => ({ useUI: () => ({ showToast: vi.fn() }) }));

const token: McpToken = {
    id: 'token-1',
    name: 'Test-Zugang',
    brand: null,
    scopes: ['search.read'],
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
const secondToken: McpToken = {
    ...token,
    id: 'token-2',
    name: 'Zweiter Zugang',
};
const expiredToken: McpToken = {
    ...token,
    id: 'token-expired',
    name: 'Abgelaufener Zugang',
    expires_at: '2020-01-01T00:00:00Z',
};
const secret = 'S'.repeat(64);
const secretUrl = `https://portal.test/api/mcp/${secret}`;
const createResponse: McpCreateResponse = { ...token, token: token.id, url: secretUrl };
const revealResponse: McpRevealResponse = {
    token: token.id,
    secret,
    url: secretUrl,
    revealed_at: '2026-01-02T00:00:00Z',
    reveal_count: 2,
};
const catalog = {
    permissions: [
        { id: 'search.read', tools: [{ name: 'search.query', description: '', annotations: {} }] },
        { id: 'notification.read', tools: [{ name: 'notification.preferences_get', description: '', annotations: {} }] },
    ],
    ttl_days_max: 365,
};

const createToken = vi.fn(async () => createResponse);
const updateToken = vi.fn(async () => undefined);
const revealToken = vi.fn(async () => revealResponse);

const renderSetup = (entry = '/mcp?setup=1') => renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
        <McpSetupView />
    </MemoryRouter>,
);

const mockAccess = (overrides: { tokens?: McpToken[]; authLoading?: boolean; user?: object | null } = {}) => {
    const authLoading = overrides.authLoading ?? false;
    const user = 'user' in overrides ? overrides.user : { id: 'u1' };
    vi.mocked(useAuth).mockReturnValue({ user, isLoading: authLoading } as never);
    vi.mocked(useMcpAccess).mockReturnValue({
        catalog,
        permissionGroups: [],
        catalogError: undefined,
        catalogLoading: false,
        tokens: overrides.tokens ?? [],
        tokensError: undefined,
        tokensLoading: false,
        createToken,
        updateToken,
        revokeToken: vi.fn(),
        revealToken,
    } as never);
};

describe('McpSetupView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(copyTextToClipboard).mockResolvedValue(undefined);
        mockAccess();
    });

    it('renders the German setup view with management toggle and form controls', () => {
        const main = renderSetup().getByRole('main');
        expect(within(main).getByRole('heading', { name: 'MCP-Einrichtung', level: 1 })).toBeInTheDocument();
        expect(within(main).getByRole('link', { name: 'Zugänge verwalten' })).toHaveAttribute('href', '/mcp');
        expect(within(main).getByLabelText('Name des Zugangs')).toBeRequired();
        expect(within(main).getByLabelText('Ablauf')).toHaveValue('');
        expect(within(main).getByTestId('mcp-setup-create')).toHaveClass('min-h-11');
    });

    it('shows accessible auth loading and sign-in states', () => {
        mockAccess({ authLoading: true });
        const { unmount } = renderSetup();
        expect(screen.getByRole('status')).toHaveTextContent('Zugänge werden geladen');
        unmount();

        mockAccess({ user: null });
        renderSetup();
        expect(screen.getByRole('alert')).toHaveTextContent('Bitte melde dich an');
    });

    it('creates a token and shows masked URL, CLI command and client config with copy feedback', async () => {
        const user = userEvent.setup();
        const { getByTestId, getAllByRole } = renderSetup();

        await user.type(getByTestId('mcp-setup-name'), 'Setup-Test');
        await user.selectOptions(getByTestId('mcp-setup-ttl'), '7');
        await user.click(getByTestId('mcp-setup-permission-search.read'));
        await user.click(getByTestId('mcp-setup-create'));

        expect(createToken).toHaveBeenCalledWith({
            name: 'Setup-Test',
            ttl_days: 7,
            scopes: ['search.read'],
            allowed_ip_ranges: [],
        });
        const section = await screen.findByTestId('mcp-setup-copy-section');
        expect(within(section).getByText(/wie ein Passwort zu behandeln/)).toBeInTheDocument();

        const urlInput = getByTestId('mcp-setup-url') as HTMLInputElement;
        expect(urlInput).toHaveValue(secretUrl);
        expect(urlInput).toHaveAttribute('type', 'password');
        expect(getByTestId('mcp-setup-cli-command')).toHaveValue(`portal-mcp login --url '${secretUrl}'`);
        expect(getByTestId('mcp-setup-cli-command')).toHaveAttribute('type', 'password');
        expect(getByTestId('mcp-setup-client-config-url')).toHaveValue(
            JSON.stringify({ type: 'remote', url: secretUrl }),
        );
        expect(getByTestId('mcp-setup-client-config-bearer')).toHaveValue(
            JSON.stringify({ type: 'remote', url: 'https://portal.test/api/mcp', headers: { Authorization: `Bearer ${secret}` } }),
        );
        expect(section).toHaveTextContent('portal-mcp login --url \'https://portal.test/api/mcp\' --secret-stdin');
        expect(section.textContent).not.toContain(`--secret-stdin '${secretUrl}'`);

        // Copy buttons copy the real secret-bearing values, not the masked display.
        await user.click(within(section).getByRole('button', { name: 'MCP-URL kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(secretUrl);
        await waitFor(() => expect(within(section).getByText('MCP-URL kopiert')).toBeInTheDocument());

        await user.click(within(section).getByRole('button', { name: 'CLI-Befehl kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(`portal-mcp login --url '${secretUrl}'`);
        await waitFor(() => expect(within(section).getByText('CLI-Befehl kopiert')).toBeInTheDocument());

        await user.click(within(section).getByRole('button', { name: 'Client-Konfiguration kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(JSON.stringify({ type: 'remote', url: secretUrl }));

        await user.click(within(section).getByRole('button', { name: 'Bearer-Konfiguration kopieren' }));
        expect(copyTextToClipboard).toHaveBeenCalledWith(
            JSON.stringify({ type: 'remote', url: 'https://portal.test/api/mcp', headers: { Authorization: `Bearer ${secret}` } }),
        );

        // Toggle reveals the value in the input; no secret ever enters the URL.
        const toggles = getAllByRole('button', { name: 'Wert anzeigen' });
        await user.click(toggles[0]!);
        expect(urlInput).toHaveAttribute('type', 'text');
        expect(window.location.search).toBe('');
    });

    it('reveals an existing token only through the audited POST and preselects ?token=', async () => {
        const user = userEvent.setup();
        mockAccess({ tokens: [token] });
        renderSetup('/mcp?setup=1&token=token-1');

        expect(screen.getByTestId('mcp-setup-token-select')).toHaveValue('token-1');
        expect(revealToken).not.toHaveBeenCalled();
        await user.click(screen.getByTestId('mcp-setup-reveal'));

        expect(revealToken).toHaveBeenCalledTimes(1);
        expect(revealToken).toHaveBeenCalledWith('token-1');
        const section = await screen.findByTestId('mcp-setup-copy-section');
        expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Test-Zugang');
        expect(screen.getByTestId('mcp-setup-url')).toHaveValue(secretUrl);
        expect(screen.getByTestId('mcp-setup-url')).toHaveAttribute('type', 'password');
        expect(within(section).getByText(/protokolliert \(2 Aufrufe insgesamt\)/)).toBeInTheDocument();
        expect(getByRoleLinkHref(screen.getByRole('link', { name: 'Zugänge verwalten' }))).toBe('/mcp');
    });

    it('clears the revealed secret copy blocks when switching to another token', async () => {
        const user = userEvent.setup();
        mockAccess({ tokens: [token, secondToken] });
        renderSetup('/mcp?setup=1&token=token-1');

        await user.click(screen.getByTestId('mcp-setup-reveal'));
        expect(await screen.findByTestId('mcp-setup-copy-section')).toBeInTheDocument();
        expect(screen.getByTestId('mcp-setup-url')).toHaveValue(secretUrl);

        await user.selectOptions(screen.getByTestId('mcp-setup-token-select'), 'token-2');
        expect(screen.queryByTestId('mcp-setup-copy-section')).not.toBeInTheDocument();
        expect(screen.queryByTestId('mcp-setup-url')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'MCP-URL kopieren' })).not.toBeInTheDocument();
        expect(copyTextToClipboard).not.toHaveBeenCalled();
    });

    it('excludes expired tokens from the active list, preselect warning and scope editing', () => {
        mockAccess({ tokens: [expiredToken, token] });
        renderSetup('/mcp?setup=1&token=token-expired');

        const options = screen.getByTestId('mcp-setup-token-select').querySelectorAll('option');
        expect([...options].map(option => option.value)).toEqual(['', 'token-1']);
        expect(screen.getByText('Der vorausgewählte Zugang ist nicht verfügbar. Bitte wähle einen aktiven Zugang aus.'))
            .toHaveAttribute('role', 'alert');
        expect(screen.queryByTestId('mcp-setup-reveal')).not.toBeInTheDocument();
        expect(screen.queryByTestId('mcp-setup-save-scopes')).not.toBeInTheDocument();
    });

    it('blocks creation with zero scopes before calling the API', async () => {
        const user = userEvent.setup();
        renderSetup();

        await user.type(screen.getByTestId('mcp-setup-name'), 'Ohne Rechte');
        await user.click(screen.getByTestId('mcp-setup-create'));

        expect(createToken).not.toHaveBeenCalled();
        expect(screen.getByText('Bitte mindestens eine Berechtigung auswählen.')).toHaveAttribute('role', 'alert');
    });

    it('saves narrowed scopes without rotating the secret and explains that connections stay valid', async () => {
        const user = userEvent.setup();
        mockAccess({ tokens: [token] });
        renderSetup('/mcp?setup=1&token=token-1');

        await user.click(screen.getByTestId('mcp-setup-reveal'));
        expect(await screen.findByTestId('mcp-setup-url')).toHaveValue(secretUrl);

        await user.click(screen.getByTestId('mcp-setup-scopes-permission-search.read'));
        await user.click(screen.getByTestId('mcp-setup-scopes-permission-notification.read'));
        await user.click(screen.getByTestId('mcp-setup-save-scopes'));

        await waitFor(() => expect(updateToken).toHaveBeenCalledWith({
            id: 'token-1',
            scopes: ['notification.read'],
            allowed_ip_ranges: [],
        }));
        const notice = await screen.findByTestId('mcp-setup-scope-notice');
        expect(notice).toHaveAttribute('role', 'status');
        expect(notice).toHaveTextContent('Die MCP-URL bleibt unverändert und gültig');
        expect(notice).toHaveTextContent('bestehende Verbindungen funktionieren');
        expect(revealToken).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('mcp-setup-url')).toHaveValue(secretUrl);
    });
});

const getByRoleLinkHref = (link: HTMLElement): string | null => link.getAttribute('href');

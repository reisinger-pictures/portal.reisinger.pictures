import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpUsageResponse, McpUsageRow } from '../../api';
import { usePermissions } from '../../logic/usePermissions';
import { mcpUsageCsv, mcpUsageCsvFilename, useMcpUsage } from '../../logic/useMcpAccess';
import { renderWithProviders } from '../../test-setup';
import ManagementMcpUsageView from '../management/ManagementMcpUsageView';

vi.mock('../../logic/usePermissions', () => ({ usePermissions: vi.fn() }));

vi.mock('../../logic/useMcpAccess', async () => {
    const actual = await vi.importActual<typeof import('../../logic/useMcpAccess')>('../../logic/useMcpAccess');
    return { ...actual, useMcpUsage: vi.fn() };
});

vi.mock('../components/PageLayout', () => ({
    // KZ-13c: a real landmark, so the suite proves the <main> contract
    // instead of rendering into a plain div.
    default: ({ children }: { children: React.ReactNode }) => <main data-testid="page-layout">{children}</main>,
}));

const alice: McpUsageRow = {
    user_id: 'user-alice',
    user_name: 'Alice Beispiel',
    user_email: 'alice@example.test',
    token_id: 'token-alice',
    token_name: 'Alice Zugang',
    usage_count: 4,
    last_used_at: '2026-12-01T12:00:00.000Z',
    top_tool: 'search.query',
};

const bob: McpUsageRow = {
    user_id: 'user-bob',
    user_name: 'Bob Beispiel',
    user_email: 'bob@example.test',
    token_id: 'token-bob',
    token_name: 'Bob Zugang',
    usage_count: 2,
    last_used_at: '2026-12-02T12:00:00.000Z',
    top_tool: 'gallery.get',
};

const perUser: NonNullable<McpUsageResponse['per_user']> = [alice, bob].map(row => ({
    user_id: row.user_id,
    user_name: row.user_name,
    user_email: row.user_email ?? null,
    calls: row.usage_count,
    ok: row.usage_count,
    denied: 0,
    error: 0,
    last_used_at: row.last_used_at,
}));

function responseFor(userId: string | null): McpUsageResponse {
    return {
        days: 30,
        user_id: userId,
        rows: userId === 'user-alice' ? [alice] : [alice, bob],
        per_user: perUser,
        per_tool: userId === 'user-alice'
            ? [{ tool: 'search.query', permission: 'search.read', calls: 4, ok: 4, denied: 0, error: 0 }]
            : [
                { tool: 'search.query', permission: 'search.read', calls: 4, ok: 4, denied: 0, error: 0 },
                { tool: 'gallery.get', permission: 'gallery.read', calls: 2, ok: 2, denied: 0, error: 0 },
            ],
        daily: [],
    };
}

function renderView() {
    return renderWithProviders(
        <MemoryRouter><ManagementMcpUsageView /></MemoryRouter>,
    );
}

describe('ManagementMcpUsageView (issue #328)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(usePermissions).mockReturnValue({ isSuperAdmin: true } as ReturnType<typeof usePermissions>);
        vi.mocked(useMcpUsage).mockImplementation((_days, userId = null) => {
            const response = responseFor(userId);
            return {
                rows: response.rows,
                perUser: response.per_user ?? [],
                perTool: response.per_tool ?? [],
                error: null,
                isLoading: false,
            };
        });
    });

    // KZ-13c: the view-level super-admin gate — a non-super user is redirected
    // to / and the usage query stays disabled.
    it('redirects non-super admins to / without enabling the usage query', () => {
        vi.mocked(usePermissions).mockReturnValue({ isSuperAdmin: false } as ReturnType<typeof usePermissions>);
        function LocationProbe() {
            const location = useLocation();
            return <div data-testid="location-pathname">{location.pathname}</div>;
        }
        renderWithProviders(
            <MemoryRouter initialEntries={['/mcp-nutzung']}>
                <LocationProbe />
                <ManagementMcpUsageView />
            </MemoryRouter>,
        );

        expect(screen.getByTestId('location-pathname')).toHaveTextContent('/');
        expect(screen.queryByText('MCP-Nutzung')).not.toBeInTheDocument();
        expect(useMcpUsage).toHaveBeenCalledWith(30, null, false);
    });

    it('offers every user from per_user and refetches with the chosen filter', () => {
        renderView();

        expect(screen.getByRole('option', { name: /Alice Beispiel \(alice@example.test\)/ })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: /Bob Beispiel \(bob@example.test\)/ })).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('Nutzer'), { target: { value: 'user-alice' } });

        expect(useMcpUsage).toHaveBeenCalledWith(30, 'user-alice', true);
        const drilldown = screen.getByRole('region', { name: 'Nutzerauswertung' });
        expect(drilldown).toHaveTextContent('Alice Zugang');
        expect(drilldown).toHaveTextContent('search.query');
        expect(drilldown).not.toHaveTextContent('Bob Zugang');

        fireEvent.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));
        expect(useMcpUsage).toHaveBeenLastCalledWith(30, null, true);
        expect(screen.getByLabelText('Nutzer')).toHaveValue('');
    });

    it('clicking a user in the table applies the same filter', () => {
        renderView();

        fireEvent.click(screen.getByRole('button', { name: /Alice Beispiel/ }));

        expect(useMcpUsage).toHaveBeenLastCalledWith(30, 'user-alice', true);
        expect(screen.getByRole('region', { name: 'Nutzerauswertung' })).toHaveTextContent('Alice Zugang');
    });

    it('exports only allowlisted columns and never IPs, secrets or arguments', () => {
        const rowWithExtras = {
            ...alice,
            ip_address: '192.0.2.99',
            secret: 'mcp-secret-value',
            arguments: '{"internal":"value"}',
            token_hash: 'hash-value',
        } as unknown as McpUsageRow & Record<string, unknown>;
        const csv = mcpUsageCsv([rowWithExtras]);

        expect(csv.split('\r\n')[0]).toBe('Nutzer;E-Mail;Zugang;Tool;Letzte Nutzung;Aufrufe');
        expect(csv).toContain('"Alice Beispiel";"alice@example.test";"Alice Zugang";"search.query";"2026-12-01T12:00:00.000Z";"4"');
        expect(csv).not.toContain('192.0.2.99');
        expect(csv).not.toContain('mcp-secret-value');
        expect(csv).not.toContain('internal');
        expect(csv).not.toContain('hash-value');
    });

    it('neutralises every leading formula character, including a minus', () => {
        const csv = mcpUsageCsv([
            { ...alice, user_name: '=cmd()' },
            { ...alice, user_name: '+1+1' },
            { ...alice, user_name: '-2+3' },
            { ...alice, user_name: '@SUM(A1)' },
        ]);
        const lines = csv.split('\r\n').slice(1, 5);

        expect(lines[0]).toContain('"\'=cmd()"');
        expect(lines[1]).toContain('"\'+1+1"');
        expect(lines[2]).toContain('"\'-2+3"');
        expect(lines[3]).toContain('"\'@SUM(A1)"');
        expect(mcpUsageCsvFilename(30, new Date('2026-12-07T09:00:00.000Z')))
            .toBe('mcp-nutzung-30-tage-2026-12-07.csv');
    });

    it('builds the download from the loaded rows', async () => {
        const createObjectURLMock = vi.fn((_blob: Blob) => 'blob:mcp-usage');
        const revokeObjectURLMock = vi.fn((_url: string) => {});
        class StubURL extends URL {
            static createObjectURL = createObjectURLMock;
            static revokeObjectURL = revokeObjectURLMock;
        }
        vi.stubGlobal('URL', StubURL);
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        try {
            renderView();
            // KZ-09: the export action is a 44px touch target.
            expect(screen.getByRole('button', { name: 'CSV exportieren' })).toHaveClass('min-h-11');
            fireEvent.click(screen.getByRole('button', { name: 'CSV exportieren' }));

            expect(createObjectURLMock).toHaveBeenCalledTimes(1);
            expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mcp-usage');
            const blob = createObjectURLMock.mock.calls[0]?.[0] as Blob;
            expect(blob.type).toBe('text/csv;charset=utf-8');
            expect(await blob.text()).toBe(mcpUsageCsv([alice, bob]));
            expect(click).toHaveBeenCalledTimes(1);
        } finally {
            click.mockRestore();
            vi.unstubAllGlobals();
        }
    });
});

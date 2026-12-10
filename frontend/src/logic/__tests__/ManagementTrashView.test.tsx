import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrashItem } from '../../api';
import { renderWithProviders } from '../../test-setup';
import ManagementTrashView from '../../ui/management/ManagementTrashView';
import { usePermissions } from '../usePermissions';
import { useTrash } from '../useTrash';

const toasts = vi.hoisted(() => ({ showToast: vi.fn() }));
const actions = vi.hoisted(() => ({ restoreItem: vi.fn() }));

vi.mock('../usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../useTrash', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useTrash')>();
    return { ...actual, useTrash: vi.fn() };
});
vi.mock('../../ui/components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../ui/components/UIContext', () => ({ useUI: () => ({ showToast: toasts.showToast }) }));

const item: TrashItem = {
    id: 42,
    label: 'Rechnung 12',
    // Relative to now: a fixed date asserted as "vorgestern" rots with the
    // calendar and fails on any other day (measured 2026-12-08).
    deleted_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    deleted_by: '01a250eb-7eb3-71e3-b9cd-fe1ba4e18bd5',
    deleted_by_label: 'Ada',
    domain: 'ea_entry',
};

function mockTrash(rows: TrashItem[]) {
    vi.mocked(useTrash).mockReturnValue({
        items: rows,
        error: undefined,
        isLoading: false,
        restoreItem: actions.restoreItem,
    } as never);
}

describe('ManagementTrashView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(usePermissions).mockReturnValue({ isAdmin: true } as never);
        actions.restoreItem.mockReset();
        actions.restoreItem.mockResolvedValue(item);
        mockTrash([item]);
    });

    it('hides the restore action and shows the empty state when the domain has no rows', () => {
        mockTrash([]);
        renderWithProviders(<ManagementTrashView />);

        const main = within(screen.getByRole('main'));
        expect(main.queryByRole('button', { name: /wiederherstellen/i })).not.toBeInTheDocument();
        expect(main.getByText('Für diesen Bereich gibt es keine gelöschten Einträge.')).toBeInTheDocument();
        expect(actions.restoreItem).not.toHaveBeenCalled();
    });

    it('restores only after the confirmation inside main, then removes the row and toasts', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementTrashView />);

        const mainElement = screen.getByRole('main');
        const main = within(mainElement);
        await user.click(main.getByRole('button', { name: /eintrag rechnung 12 wiederherstellen/i }));
        expect(actions.restoreItem).not.toHaveBeenCalled();

        const dialogElement = screen.getByTestId('trash-restore-dialog');
        expect(mainElement).toContainElement(dialogElement);
        const dialog = within(dialogElement);
        expect(dialog.getByText(/Soll „Rechnung 12“ wirklich wiederhergestellt werden/)).toBeInTheDocument();
        expect(actions.restoreItem).not.toHaveBeenCalled();

        await user.click(dialog.getByRole('button', { name: 'Wiederherstellen' }));
        await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(item));
        expect(toasts.showToast).toHaveBeenCalledWith('success', expect.stringContaining('wiederhergestellt'));
        expect(main.queryByTestId('trash-row')).not.toBeInTheDocument();
    });

    it('keeps the row and shows the German server message on a rejected restore', async () => {
        const user = userEvent.setup();
        const serverError = Object.assign(
            new Error('Der Eintrag hängt an einem aktiven Vorgang und kann nicht wiederhergestellt werden.'),
            { status: 422 },
        );
        actions.restoreItem.mockRejectedValueOnce(serverError);
        renderWithProviders(<ManagementTrashView />);

        const main = within(screen.getByRole('main'));
        await user.click(main.getByRole('button', { name: /eintrag rechnung 12 wiederherstellen/i }));
        const dialog = within(screen.getByTestId('trash-restore-dialog'));
        await user.click(dialog.getByRole('button', { name: 'Wiederherstellen' }));

        await waitFor(() => expect(toasts.showToast).toHaveBeenCalledWith('error', serverError.message));
        expect(main.getByTestId('trash-row')).toBeInTheDocument();
        expect(actions.restoreItem).toHaveBeenCalledTimes(1);
    });

    it('keeps a same-numbered item in another domain visible after a restore and filter switch', async () => {
        const user = userEvent.setup();
        const projectItem: TrashItem = { ...item, id: 42, label: 'Projekt 42', domain: 'workflow_project' };
        const eaItem: TrashItem = { ...item, id: 42, label: 'EA-Eintrag 42', domain: 'ea_entry' };
        vi.mocked(useTrash).mockImplementation((domain: string) => ({
            items: domain === 'ea_entry' ? [eaItem] : [projectItem],
            error: undefined,
            isLoading: false,
            restoreItem: actions.restoreItem,
        } as never));
        renderWithProviders(<ManagementTrashView />);

        const main = within(screen.getByRole('main'));
        expect(main.getByText('Projekt 42')).toBeInTheDocument();
        await user.click(main.getByRole('button', { name: /eintrag projekt 42 wiederherstellen/i }));
        const dialog = within(screen.getByTestId('trash-restore-dialog'));
        await user.click(dialog.getByRole('button', { name: 'Wiederherstellen' }));
        await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(projectItem));
        await waitFor(() => expect(main.queryByTestId('trash-row')).not.toBeInTheDocument());

        await user.selectOptions(main.getByLabelText('Bereich'), 'ea_entry');

        const row = main.getByTestId('trash-row');
        expect(within(row).getByText('EA-Eintrag 42')).toBeInTheDocument();
        expect(within(row).getByText('EA-Buchungen')).toBeInTheDocument();
    });

    it('shows the domain, relative deletion date and deleting actor in the row', () => {
        renderWithProviders(<ManagementTrashView />);
        const row = within(screen.getByRole('main')).getByTestId('trash-row');
        expect(within(row).getByText('Rechnung 12')).toBeInTheDocument();
        expect(within(row).getByText('EA-Buchungen')).toBeInTheDocument();
        expect(within(row).getByText('Ada')).toBeInTheDocument();
        expect(within(row).getByText('vorgestern')).toBeInTheDocument();
    });
});

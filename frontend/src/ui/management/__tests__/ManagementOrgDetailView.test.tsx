import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { renderWithProviders } from '../../../test-setup';
import { UIContext, type UIContextType } from '../../components/UIContext';
import { apiMutate } from '../../../api';
import { useOrgs, type Org } from '../../../logic/useOrgs';
import { useUsers, UserRole, type UserDetailed } from '../../../logic/useUsers';
import { usePermissions, type Permissions } from '../../../logic/usePermissions';
import { useProtectedGalleries, type GalleryTreeResponse } from '../../../logic/useGalleries';
import ManagementOrgDetailView from '../ManagementOrgDetailView';

// The companion of ManagementOrgsView.test.tsx, and the other half of the
// shared-modal migration that landed without a test holding it. This view owns
// the invite dialog, so the same three clauses apply — named and modal, Escape
// closes, submit goes through the form — plus the settings form next to it,
// which is a second, independent submit path the dialog tests cannot reach.
//
// All four hook mocks are spread over their real module shape rather than
// replacing it, so every `vi.mocked(...).mockReturnValue(...)` below is checked
// against the real inferred return type. A partial mock cannot compile here.

vi.mock('../../../logic/useOrgs', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../logic/useOrgs')>()),
    useOrgs: vi.fn(),
}));

vi.mock('../../../logic/useUsers', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../logic/useUsers')>()),
    useUsers: vi.fn(),
}));

vi.mock('../../../logic/useGalleries', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../logic/useGalleries')>()),
    useProtectedGalleries: vi.fn(),
}));

vi.mock('../../../logic/usePermissions', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../logic/usePermissions')>()),
    usePermissions: vi.fn(),
}));

vi.mock('../../../api', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../api')>()),
    apiMutate: vi.fn(),
}));

const { invitePrefill, invoicePrefill } = vi.hoisted(() => ({
    invitePrefill: {
        current: {
            draft: null as unknown,
            payload: {} as Record<string, unknown>,
            error: null as Error | null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        },
    },
    // The org view consumes two confirmation parameters. Only invitePrefill is
    // driven by the invite tests; the invoice prefill stays empty here.
    invoicePrefill: {
        draft: null as unknown,
        payload: {} as Record<string, unknown>,
        error: null as Error | null,
        isLoading: false,
        completeDraft: vi.fn(),
        clearParam: vi.fn(),
    },
}));

vi.mock('../../../logic/useActionDraftPrefill', () => ({
    useActionDraftPrefill: (param: string) =>
        param === 'collectiveInvoiceDraft' ? invoicePrefill : invitePrefill.current,
}));

// PageLayout pulls in DashboardLayout → Sidebar → GalleryModals, which reads
// `useProtectedGalleries` a second time. None of that is under test here.
vi.mock('../../components/PageLayout', () => ({
    default: ({ children }: { children: ReactNode }) => <div data-testid="page-layout">{children}</div>,
}));

const org: Org = {
    id: 'org-1',
    name: 'Firma XYZ',
    domain: 'firma.de',
    invoice_frequency: 'monthly',
    default_role_id: 'role-client',
    default_role_info: { id: 'role-client', name: 'client', allowed: true },
    default_flatrate_level: 'none',
    shared_flatrate_cents: 0,
    auto_join_policy: 'requires_invite',
    users_count: 2,
    gallery_groups_count: 1,
    open_delivery_notes_count: 0,
    users: [{ id: 'u1', name: 'Max Mustermann', email: 'max@example.com' }],
    gallery_groups: [{ id: 'g1', name: 'Print', parent_id: null }],
};

const users: UserDetailed[] = [
    {
        id: 'u1',
        name: 'Max Mustermann',
        email: 'max@example.com',
        is_super_admin: false,
        is_admin: true,
        is_photographer: false,
        is_pending: false,
        can_edit_metadata: false,
        flatrate_level: 'none',
        roles: [],
        gallery_groups: [],
        galleries: [],
    },
    {
        id: 'u2',
        name: 'Erika Musterfrau',
        email: 'erika@example.com',
        is_super_admin: false,
        is_admin: false,
        is_photographer: false,
        is_pending: false,
        can_edit_metadata: false,
        flatrate_level: 'web',
        roles: [],
        gallery_groups: [],
        galleries: [],
    },
];

const tree: GalleryTreeResponse = {
    groups: [
        {
            id: 'g1',
            name: 'Print',
            parent_id: null,
            children: [{ id: 'g2', name: 'Hochzeit', parent_id: 'g1' }],
        },
    ],
    root_galleries: [],
};

const uiContext: UIContextType = {
    showToast: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
};

const updateOrg = vi.fn().mockResolvedValue(undefined);

const basePermissions: Permissions = {
    isStaff: true,
    isSuperAdmin: false,
    isAdmin: true,
    isPhotographer: false,
    isOrgAdmin: false,
    canEditMetadata: false,
    isPowerUser: false,
    canAccessB2BFeatures: true,
    canAccessProjectsBoard: true,
    canAccessProductionBoard: false,
    showOrgsSection: true,
    showCRM: true,
    showInvoicing: true,
    showPayouts: false,
    orgScope: null,
};

function renderView() {
    return renderWithProviders(
        <MemoryRouter initialEntries={['/orgs/org-1']}>
            <UIContext.Provider value={uiContext}>
                {/* A real route is required: the view builds every API path
                    from `useParams().id`, so without one the invite would post
                    to `/orgs/undefined/invites`. */}
                <Routes>
                    <Route path="/orgs/:id" element={<ManagementOrgDetailView />} />
                </Routes>
            </UIContext.Provider>
        </MemoryRouter>,
    );
}

function mockOrgData(overrides: { org?: Org; isLoading?: boolean } = {}) {
    vi.mocked(useOrgs).mockReturnValue({
        org: 'org' in overrides ? overrides.org : org,
        orgs: undefined,
        isLoading: overrides.isLoading ?? false,
        createOrg: vi.fn().mockResolvedValue(undefined),
        updateOrg,
        deleteOrg: vi.fn().mockResolvedValue(undefined),
        syncUsers: vi.fn().mockResolvedValue(undefined),
        syncGroups: vi.fn().mockResolvedValue(undefined),
        generateCollectiveInvoice: vi.fn().mockResolvedValue({
            success: true,
            invoice_number: 'SR-2026-001',
            processed_orders: 0,
        }),
    });
}

async function openInviteDialog(eventUser: ReturnType<typeof userEvent.setup>) {
    await eventUser.click(screen.getByRole('button', { name: '+ Einladen' }));
    return screen.getByRole('dialog', { name: 'Nutzer in Organisation einladen' });
}

/**
 * Submits the form element itself, never the button. The invite dialog's footer
 * button is a `type="submit"`, but a test that clicks it cannot tell a
 * form-level `onSubmit` from a button-level `onClick` — and this view's
 * behaviour is entirely in the form handler.
 */
function submitFormOf(container: HTMLElement, submitButtonName: string) {
    const submitButton = within(container).getByRole('button', { name: submitButtonName });
    expect(submitButton).toHaveAttribute('type', 'submit');

    const form = submitButton.closest('form');
    if (form === null) {
        throw new Error(`expected the "${submitButtonName}" button to live inside a form element`);
    }
    fireEvent.submit(form);
}

/**
 * Resolves the `.form-control` a label belongs to, so a field is reached by the
 * German text that introduces it rather than by index.
 */
function fieldOf(scope: HTMLElement, labelText: string) {
    // `closest` is typed `Element | null`; `within()` needs an `HTMLElement`, so
    // the guard narrows instead of casting.
    const control = within(scope).getByText(labelText).closest('.form-control');
    if (!(control instanceof HTMLElement)) {
        throw new Error(`expected the "${labelText}" label to sit inside a form-control`);
    }
    return control;
}

describe('ManagementOrgDetailView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        invitePrefill.current = {
            draft: null, payload: {}, error: null, isLoading: false,
            completeDraft: vi.fn(), clearParam: vi.fn(),
        };

        mockOrgData();
        vi.mocked(useUsers).mockReturnValue({
            users,
            roles: [
                { id: 'role-client', name: UserRole.CLIENT },
                { id: 'role-power-user', name: UserRole.POWER_USER },
                { id: 'role-org-admin', name: UserRole.ORG_ADMIN },
            ],
            createUser: vi.fn().mockResolvedValue(undefined),
            updateUser: vi.fn().mockResolvedValue(undefined),
            deleteUser: vi.fn().mockResolvedValue(undefined),
        });
        vi.mocked(useProtectedGalleries).mockReturnValue({
            tree,
            isLoading: false,
            isError: undefined,
            mutate: vi.fn().mockResolvedValue(undefined),
            createGroup: vi.fn().mockResolvedValue(undefined),
            createGallery: vi.fn().mockResolvedValue(undefined),
            updateGroup: vi.fn().mockResolvedValue(undefined),
            updateGallery: vi.fn().mockResolvedValue(undefined),
            deleteGroup: vi.fn().mockResolvedValue(undefined),
            deleteGallery: vi.fn().mockResolvedValue(undefined),
        });
        vi.mocked(usePermissions).mockReturnValue(basePermissions);
        vi.mocked(apiMutate).mockResolvedValue(undefined);
    });

    it('reports a missing organisation instead of rendering an empty form', () => {
        mockOrgData({ org: undefined });

        renderView();

        expect(screen.getByText('Organisation nicht gefunden.')).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Nutzer in Organisation einladen' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '+ Einladen' })).not.toBeInTheDocument();
    });

    it('opens the invite dialog as a named aria-modal dialog and closes it on Escape', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const dialog = await openInviteDialog(eventUser);

        // One assertion covers role, aria-labelledby wiring and the name text.
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        // The page itself has a "Löschen" button; the dialog must not, because
        // the view passes no `onDelete` — this dialog invites, it does not
        // remove an existing member. Scoped to the dialog on purpose.
        expect(within(dialog).queryByRole('button', { name: 'Löschen' })).not.toBeInTheDocument();

        await eventUser.keyboard('{Escape}');
        expect(screen.queryByRole('dialog', { name: 'Nutzer in Organisation einladen' })).not.toBeInTheDocument();
        expect(apiMutate).not.toHaveBeenCalled();
    });

    it('sends the invitation from the form onSubmit and closes on success', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const dialog = await openInviteDialog(eventUser);

        await eventUser.type(within(dialog).getByPlaceholderText('kollege@firma.de'), 'kollege@firma.de');
        submitFormOf(dialog, 'Einladung Senden');

        expect(apiMutate).toHaveBeenCalledWith('/api/management/orgs/org-1/invites', 'POST', {
            email: 'kollege@firma.de',
            send_email: true,
        });

        await waitFor(() => {
            expect(uiContext.showToast).toHaveBeenCalledWith('success', 'Einladung erfolgreich versendet.');
            expect(screen.queryByRole('dialog', { name: 'Nutzer in Organisation einladen' })).not.toBeInTheDocument();
        });
    });

    it('focuses the invite email field and keeps a failed invitation error inline', async () => {
        const eventUser = userEvent.setup();
        vi.mocked(apiMutate).mockRejectedValueOnce(new Error('Einladung konnte nicht versendet werden.'));

        renderView();
        const dialog = await openInviteDialog(eventUser);
        const email = within(dialog).getByRole('textbox', { name: 'E-Mail Adresse' });
        expect(email).toHaveFocus();

        await eventUser.type(email, 'kollege@firma.de');
        submitFormOf(dialog, 'Einladung Senden');

        const error = await within(dialog).findByRole('alert');
        expect(error).toHaveTextContent('Einladung konnte nicht versendet werden.');
        expect(email).toHaveAttribute('aria-invalid', 'true');
        expect(email).toHaveAttribute('aria-describedby', 'org-invite-error');
        expect(screen.getByRole('dialog', { name: 'Nutzer in Organisation einladen' })).toBeInTheDocument();
    });

    it('filters assigned users and galleries by their names', async () => {
        const eventUser = userEvent.setup();
        renderView();

        await eventUser.type(
            screen.getByRole('searchbox', { name: 'Zugeordnete Nutzer durchsuchen' }),
            'erika',
        );
        expect(screen.getByRole('checkbox', { name: /Erika Musterfrau erika@example\.com/ })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /Max Mustermann max@example\.com/ })).not.toBeInTheDocument();

        const groupSearch = screen.getByRole('searchbox', { name: 'Zugewiesene Meta-Galerien durchsuchen' });
        await eventUser.type(groupSearch, 'hochzeit');
        expect(screen.getByRole('checkbox', { name: /Hochzeit/ })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /Print/ })).not.toBeInTheDocument();
    });

    it('closes the invite dialog on cancel without sending anything', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const dialog = await openInviteDialog(eventUser);

        await eventUser.type(within(dialog).getByPlaceholderText('kollege@firma.de'), 'nie.gesendet@firma.de');
        await eventUser.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));

        expect(screen.queryByRole('dialog', { name: 'Nutzer in Organisation einladen' })).not.toBeInTheDocument();
        expect(apiMutate).not.toHaveBeenCalled();
        expect(uiContext.showToast).not.toHaveBeenCalled();
    });

    it('saves the settings through the settings form onSubmit with its seeded values', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const main = screen.getByTestId('page-layout');

        // The form state is seeded from the fetched org, not from defaults: the
        // domain, the monthly frequency and the invite-only join policy only
        // reach the payload if the seeding on load is intact.
        const nameInput = within(fieldOf(main, 'Organisations-Name')).getByRole('textbox');
        expect(nameInput).toHaveValue('Firma XYZ');

        await eventUser.clear(nameInput);
        await eventUser.type(nameInput, 'Firma XYZ GmbH');
        submitFormOf(main, 'Speichern');

        expect(updateOrg).toHaveBeenCalledWith('org-1', {
            name: 'Firma XYZ GmbH',
            domain: 'firma.de',
            invoice_frequency: 'monthly',
            default_flatrate_level: 'none',
            shared_flatrate_cents: 0,
            auto_join_policy: 'requires_invite',
        });

        await waitFor(() => {
            expect(uiContext.showToast).toHaveBeenCalledWith('success', 'Organisation aktualisiert.');
        });
    });

    it('keeps the German settings labels and hides the shared budget while no flatrate is selected', () => {
        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(main).getByText('Organisations-Name')).toBeInTheDocument();
        expect(within(main).getByText('Auto-Join Domain')).toBeInTheDocument();
        expect(within(main).getByText('Rechnungs-Rhythmus')).toBeInTheDocument();
        expect(within(main).getByText('Standard-Flatrate-Level')).toBeInTheDocument();
        expect(within(main).getByText('Auto-Join Policy')).toBeInTheDocument();

        // Conditional field: the label and its placeholder only exist once a
        // flatrate level is chosen, so nothing else pins them.
        expect(within(main).queryByText('Geteiltes Flatrate-Budget (€)')).not.toBeInTheDocument();

        expect(within(main).queryByText(/\(optional\)/i)).not.toBeInTheDocument();
    });

    it('lets a global admin choose org_admin and explains the scope before saving', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const main = screen.getByTestId('page-layout');
        const roleSelect = within(main).getByRole('combobox', { name: 'Standardrolle für neue Mitglieder' });

        expect(within(roleSelect).getByRole('option', { name: 'Kunde (Standard, nicht explizit gespeichert)' })).toBeInTheDocument();
        expect(within(roleSelect).getByRole('option', { name: 'Kunde (explizite Rolle)' })).toBeInTheDocument();
        expect(within(roleSelect).getByRole('option', { name: 'Power-User' })).toBeInTheDocument();
        expect(within(roleSelect).getByRole('option', { name: 'Organisationsadministrator' })).toBeInTheDocument();

        await eventUser.selectOptions(roleSelect, 'role-org-admin');

        expect(within(main).getByRole('alert')).toHaveTextContent(
            'Neue Nutzer, die künftig per Domain-Auto-Join beitreten, von einem Organisationsadministrator angelegt oder per Einladung aufgenommen werden, erhalten diese Rolle. Das gilt auch für bereits bestehende Accounts, die per Einladung beitreten. Mit der Rolle „Organisationsadministrator“ können sie Nutzer in dieser Organisation verwalten. Bereits bestehende Mitglieder bleiben unverändert.',
        );

        submitFormOf(main, 'Speichern');

        expect(updateOrg).toHaveBeenCalledWith('org-1', expect.objectContaining({
            default_role_id: 'role-org-admin',
        }));
    });

    it('shows an invalid legacy role and leaves it untouched when only viewing or saving other settings', () => {
        mockOrgData({
            org: {
                ...org,
                default_role_id: 'legacy-role-id',
                default_role_info: { id: 'legacy-role-id', name: 'photographer', allowed: false },
            },
        });

        renderView();
        const main = screen.getByTestId('page-layout');
        const roleSelect = within(main).getByRole('combobox', { name: 'Standardrolle für neue Mitglieder' });

        expect(roleSelect).toHaveValue('legacy-role-id');
        expect(within(roleSelect).getByRole('option', { name: /photographer · legacy-role-id \(ungültig\)/ })).toBeInTheDocument();
        expect(within(main).getByRole('alert')).toHaveTextContent(
            'Die gespeicherte Standardrolle „photographer“ (ID legacy-role-id) ist nicht zulässig.',
        );

        submitFormOf(main, 'Speichern');

        expect(updateOrg).toHaveBeenCalledWith('org-1', expect.not.objectContaining({ default_role_id: expect.anything() }));
    });

    it('hides the default-role selector from org admins while preserving their other settings form', () => {
        vi.mocked(usePermissions).mockReturnValue({
            ...basePermissions,
            isAdmin: false,
            isOrgAdmin: true,
            orgScope: { gallery_ids: [], gallery_group_ids: ['g1'] },
        });

        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(main).queryByRole('combobox', { name: 'Standardrolle für neue Mitglieder' })).not.toBeInTheDocument();
        expect(within(fieldOf(main, 'Organisations-Name')).getByRole('textbox')).toHaveValue('Firma XYZ');
    });

    it('reveals the shared budget field once a flatrate level is picked and saves its value', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const main = screen.getByTestId('page-layout');

        await eventUser.selectOptions(
            within(fieldOf(main, 'Standard-Flatrate-Level')).getByRole('combobox'),
            'web',
        );

        const budgetControl = fieldOf(main, 'Geteiltes Flatrate-Budget (€)');
        const budgetInput = within(budgetControl).getByRole('textbox');
        expect(budgetInput).toHaveAttribute('placeholder', 'z.B. 500,00');

        await eventUser.type(budgetInput, '500,00');
        submitFormOf(main, 'Speichern');

        expect(updateOrg).toHaveBeenCalledWith(
            'org-1',
            expect.objectContaining({
                default_flatrate_level: 'web',
                shared_flatrate_cents: 50000,
            }),
        );
    });

    it('shows a stored shared budget as German euros', () => {
        mockOrgData({
            org: {...org, default_flatrate_level: 'web', shared_flatrate_cents: 123450},
        });
        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(fieldOf(main, 'Geteiltes Flatrate-Budget (€)')).getByRole('textbox'))
            .toHaveValue('1.234,50');
    });

    it('does not render "0,00" for an unset shared budget', () => {
        mockOrgData({
            org: {...org, default_flatrate_level: 'web', shared_flatrate_cents: null},
        });
        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(fieldOf(main, 'Geteiltes Flatrate-Budget (€)')).getByRole('textbox'))
            .toHaveValue('');
    });

    it('parses a German euro budget with thousands separators into whole cents', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const main = screen.getByTestId('page-layout');
        await eventUser.selectOptions(
            within(fieldOf(main, 'Standard-Flatrate-Level')).getByRole('combobox'),
            'web',
        );

        await eventUser.type(
            within(fieldOf(main, 'Geteiltes Flatrate-Budget (€)')).getByRole('textbox'),
            '1.250,50',
        );
        submitFormOf(main, 'Speichern');

        expect(updateOrg).toHaveBeenCalledWith(
            'org-1',
            expect.objectContaining({shared_flatrate_cents: 125050}),
        );
    });

    it('rejects an invalid euro budget with a German error toast instead of saving it', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const main = screen.getByTestId('page-layout');
        await eventUser.selectOptions(
            within(fieldOf(main, 'Standard-Flatrate-Level')).getByRole('combobox'),
            'web',
        );

        // Three fraction digits are not a valid German euro amount; the parser
        // must not round or default it to zero.
        await eventUser.type(
            within(fieldOf(main, 'Geteiltes Flatrate-Budget (€)')).getByRole('textbox'),
            '500,000',
        );
        submitFormOf(main, 'Speichern');

        expect(updateOrg).not.toHaveBeenCalled();
        expect(uiContext.showToast).toHaveBeenCalledWith(
            'error',
            'Bitte einen gültigen Betrag in Euro angeben, z. B. 1.250,50.',
        );
    });

    it('keeps the invite dialog labels, the custom submit text and native required validation', async () => {
        const eventUser = userEvent.setup();

        renderView();
        const dialog = await openInviteDialog(eventUser);

        expect(within(dialog).getByText('E-Mail Adresse')).toBeInTheDocument();

        // The dialog overrides the shell's default submit label. A string change
        // that drops the override would silently turn this into "Speichern",
        // which is the wrong verb for sending an invitation.
        expect(within(dialog).getByRole('button', { name: 'Einladung Senden' })).toBeInTheDocument();

        // Field Label Policy: the star comes from `required`, and the view
        // deliberately keeps native constraint validation, so the shell must not
        // have added `noValidate`.
        const emailInput = within(dialog).getByPlaceholderText('kollege@firma.de');
        expect(emailInput).toBeRequired();
        expect(emailInput).toHaveAttribute('type', 'email');
        expect(emailInput.closest('form')).not.toHaveAttribute('novalidate');

        expect(within(dialog).queryByText(/\(optional\)/i)).not.toBeInTheDocument();
    });

    // SEC-20261018-02: the server rejects attaching a group outside the org's
    // delegation scope. The view must not offer it in the first place — the
    // permission-filtered tree still shows ancestors and groups that merely
    // contain one org gallery.
    it('offers an org admin only the groups inside the organisation scope', () => {
        vi.mocked(usePermissions).mockReturnValue({
            ...basePermissions,
            isAdmin: false,
            isOrgAdmin: true,
            orgScope: { gallery_ids: [], gallery_group_ids: ['g1'] },
        });

        renderView();
        const main = screen.getByTestId('page-layout');

        // Checkbox names, not text: the label wraps the input and carries the
        // same text, so `getByText` would match two nodes per group.
        expect(within(main).getByRole('checkbox', { name: 'Print' })).toBeInTheDocument();
        expect(within(main).queryByRole('checkbox', { name: /Hochzeit/ })).not.toBeInTheDocument();
    });

    it('fails closed for an org admin without a server-resolved scope', () => {
        vi.mocked(usePermissions).mockReturnValue({
            ...basePermissions,
            isAdmin: false,
            isOrgAdmin: true,
            orgScope: null,
        });

        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(main).queryByRole('checkbox', { name: 'Print' })).not.toBeInTheDocument();
        expect(within(main).queryByRole('checkbox', { name: /Hochzeit/ })).not.toBeInTheDocument();
    });

    it('keeps an already assigned group visible for removal when it is not a user-assignment option', () => {
        mockOrgData({
            org: {
                ...org,
                gallery_groups: [{ id: 'legacy-group', name: 'Legacy selection group', parent_id: null }],
            },
        });
        vi.mocked(usePermissions).mockReturnValue({
            ...basePermissions,
            isAdmin: false,
            isOrgAdmin: true,
            orgScope: {
                org_id: 'org-1',
                gallery_ids: [],
                gallery_group_ids: ['g1', 'legacy-group'],
            },
        });

        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(main).getByRole('checkbox', { name: 'Legacy selection group' })).toBeChecked();
        expect(within(main).getByRole('checkbox', { name: 'Print' })).toBeInTheDocument();
    });

    it('keeps the full group list for an admin', () => {
        vi.mocked(usePermissions).mockReturnValue(basePermissions);

        renderView();
        const main = screen.getByTestId('page-layout');

        expect(within(main).getByRole('checkbox', { name: 'Print' })).toBeInTheDocument();
        expect(within(main).getByRole('checkbox', { name: /Hochzeit/ })).toBeInTheDocument();
        expect(within(main).getByRole('checkbox', { name: 'Print' })).toBeEnabled();
        expect(within(main).getByRole('checkbox', { name: /Hochzeit/ })).toBeEnabled();
    });

    it('prefills the invite email from an org draft and creates a copyable link without mail', async () => {
        invitePrefill.current = {
            draft: { id: 'draft-org', action: 'invite' },
            payload: {
                org_id: 'org-1', invite_type: 'org', delivery: 'copy_link',
                email: 'draft@example.com',
            },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };
        vi.mocked(apiMutate).mockResolvedValue({
            success: true, link: 'https://portal.example/org-invite/token',
        });

        renderView();
        const dialog = await screen.findByRole('dialog', { name: 'Nutzer in Organisation einladen' });

        expect(within(dialog).getByPlaceholderText('kollege@firma.de')).toHaveValue('draft@example.com');
        expect(within(dialog).getByRole('checkbox', { name: 'Nur Link erzeugen (keine E-Mail)' })).toBeChecked();

        submitFormOf(dialog, 'Link erzeugen');
        await waitFor(() => {
            expect(apiMutate).toHaveBeenCalledWith('/api/management/orgs/org-1/invites', 'POST', {
                email: 'draft@example.com', send_email: false,
            });
            expect(within(screen.getByTestId('org-invite-created-link')).getByRole('textbox'))
                .toHaveValue('https://portal.example/org-invite/token');
            expect(invitePrefill.current.completeDraft).toHaveBeenCalledOnce();
        });
    });

    it('reports a draft for a different org instead of opening the invite dialog', () => {
        invitePrefill.current = {
            draft: { id: 'draft-foreign', action: 'invite' },
            payload: { org_id: 'org-2', invite_type: 'org', email: 'draft@example.com' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();

        expect(screen.getByRole('alert')).toHaveTextContent('anderen Aktion oder Organisation');
        expect(screen.queryByRole('dialog', { name: 'Nutzer in Organisation einladen' })).not.toBeInTheDocument();
        expect(invitePrefill.current.completeDraft).not.toHaveBeenCalled();
    });

    it('keeps a manually opened invite dialog independent of a foreign draft in the URL', async () => {
        const eventUser = userEvent.setup();
        invitePrefill.current = {
            draft: { id: 'draft-foreign', action: 'invite' },
            payload: { org_id: 'org-2', invite_type: 'org', email: 'draft@example.com' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();
        expect(screen.getByRole('alert')).toHaveTextContent('anderen Aktion oder Organisation');
        const dialog = await openInviteDialog(eventUser);
        expect(within(dialog).getByPlaceholderText('kollege@firma.de')).toHaveValue('');

        await eventUser.type(within(dialog).getByPlaceholderText('kollege@firma.de'), 'manuell@example.de');
        submitFormOf(dialog, 'Einladung Senden');
        await waitFor(() => expect(apiMutate).toHaveBeenCalledWith('/api/management/orgs/org-1/invites', 'POST', {
            email: 'manuell@example.de', send_email: true,
        }));
        expect(invitePrefill.current.completeDraft).not.toHaveBeenCalled();
    });

    it('reports an unexecuted draft when the prefilled invite dialog is cancelled', async () => {
        const eventUser = userEvent.setup();
        invitePrefill.current = {
            draft: { id: 'draft-org', action: 'invite' },
            payload: { org_id: 'org-1', invite_type: 'org', delivery: 'copy_link', email: 'draft@example.com' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();
        const dialog = await screen.findByRole('dialog', { name: 'Nutzer in Organisation einladen' });
        expect(within(dialog).getByPlaceholderText('kollege@firma.de')).toHaveValue('draft@example.com');

        await eventUser.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));

        expect(uiContext.showToast).toHaveBeenCalledWith('info', 'Der Entwurf wurde nicht ausgeführt.');
        expect(invitePrefill.current.clearParam).toHaveBeenCalledOnce();
        expect(invitePrefill.current.completeDraft).not.toHaveBeenCalled();
    });
});

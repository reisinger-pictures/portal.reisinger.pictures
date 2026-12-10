import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ClientCartView from '../client/ClientCartView';
import { useCart } from '../../logic/CartContext';
import { useAuth } from '../../logic/useAuth';
import { useMolliePaymentMethods } from '../../logic/useMolliePaymentMethods';
import { apiMutate } from '../../api';

/**
 * KK-01/KK-15: this suite deliberately does NOT mock react-hook-form or zod
 * (unlike ClientCartView.test.tsx, whose RHF mock always submits valid data).
 * Only the cart list, page layout, turnstile widget and data hooks are
 * stubbed, so an empty/invalid submit must surface the real German Zod
 * messages at the fields, wired with aria-invalid/aria-describedby, plus a
 * linked error summary — including for the AGB/Widerruf checkboxes.
 */

const {mockShowToast} = vi.hoisted(() => ({
    mockShowToast: vi.fn(),
}));

vi.mock('../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../../logic/CartContext', () => ({
    useCart: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(() => ({
        showToast: mockShowToast,
    })),
}));

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(() => ({
        isPowerUser: false,
        isAdmin: false,
        isStaff: false,
    })),
}));

vi.mock('../../logic/useMolliePaymentMethods', () => ({
    useMolliePaymentMethods: vi.fn(),
}));

vi.mock('../components/PageLayout', () => ({
    default: ({children}: {children: React.ReactNode}) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

vi.mock('../client/components/TurnstileWidget', () => ({
    TurnstileWidget: () => <div role="group" aria-label="Sicherheitsprüfung" />,
}));

vi.mock('../client/components/CartItemList', () => ({
    CartItemList: () => <div data-testid="cart-item-list" />,
}));

// A user without any stored billing address: the form starts empty.
const emptyBillingUser = {
    id: 'u1',
    guest_id: null,
    name: '',
    email: 'user@example.com',
    billing_name: '',
    billing_company: '',
    billing_street: '',
    billing_zip: '',
    billing_city: '',
    brand: null,
    is_cross_brand: false,
    is_super_admin: false,
    is_admin: false,
    is_photographer: false,
    is_org_admin: false,
    is_power_user: false,
    is_pending: false,
    can_edit_metadata: false,
    can_purchase_upgrades: false,
    roles: [],
    transient_galleries: [],
    transient_meta_galleries: [],
    photographer_gallery_groups: [],
};

function setupMocks() {
    vi.mocked(useMolliePaymentMethods).mockReturnValue(['creditcard']);
    vi.mocked(useAuth).mockReturnValue({
        user: emptyBillingUser,
        isLoading: false,
        isError: undefined,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
        mutate: vi.fn(),
    });
    vi.mocked(useCart).mockReturnValue({
        items: [
            {photoId: 'p1', tier: 'web' as const, price: 1500, filename: 'test.jpg'},
            {photoId: 'p2', tier: 'print' as const, price: 2500},
        ],
        quoteToken: null,
        setQuoteToken: vi.fn(),
        removeFromCart: vi.fn(),
        totalAmount: 4000,
        clearCart: vi.fn(),
        addToCart: vi.fn(),
        itemCount: 2,
        unresolvedItemCount: 0,
    });
}

function renderCartView() {
    return renderWithProviders(
        <MemoryRouter>
            <ClientCartView />
        </MemoryRouter>,
    );
}

async function fillBillingAddress(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText('Vor- & Nachname'), 'Test User');
    await user.type(screen.getByLabelText('Straße & Hausnummer'), 'Test St 1');
    await user.type(screen.getByLabelText('PLZ'), '12345');
    await user.type(screen.getByLabelText('Ort'), 'Vienna');
}

describe('ClientCartView checkout validation errors (KK-01, real RHF + Zod)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        setupMocks();
    });

    it('(a) submitting empty required fields renders the German messages with aria-invalid/aria-describedby', async () => {
        const user = userEvent.setup();
        renderCartView();

        await user.click(screen.getByRole('button', {name: /zahlungspflichtig bestellen/i}));

        // Every required field shows its existing German Zod message as text.
        expect(await screen.findByText('Name ist erforderlich')).toBeInTheDocument();
        expect(screen.getByText('Straße ist erforderlich')).toBeInTheDocument();
        expect(screen.getByText('PLZ ist erforderlich')).toBeInTheDocument();
        expect(screen.getByText('Ort ist erforderlich')).toBeInTheDocument();
        expect(screen.getByText('Zustimmung erforderlich')).toBeInTheDocument();

        // ... tied to its control via aria-invalid + aria-describedby + stable id.
        const nameInput = screen.getByLabelText('Vor- & Nachname');
        expect(nameInput).toHaveAttribute('aria-invalid', 'true');
        expect(nameInput).toHaveAttribute('aria-describedby', 'checkout-billing-name-error');
        expect(document.getElementById('checkout-billing-name-error')).toHaveTextContent('Name ist erforderlich');

        const zipInput = screen.getByLabelText('PLZ');
        expect(zipInput).toHaveAttribute('aria-invalid', 'true');
        expect(zipInput).toHaveAttribute('aria-describedby', 'checkout-billing-zip-error');

        // Error summary at the top of the form lists the fields as jump links.
        const summary = screen.getByTestId('checkout-error-summary');
        expect(summary).toHaveTextContent('Name ist erforderlich');
        expect(summary).toHaveTextContent('Zustimmung erforderlich');
        expect(summary.querySelector('a[href="#checkout-billing-name"]')).not.toBeNull();
        expect(summary.querySelector('a[href="#checkout-agb-accepted"]')).not.toBeNull();

        // Nothing was submitted.
        expect(apiMutate).not.toHaveBeenCalled();
    });

    it('(b1) the AGB checkbox error is visible at the checkbox and reachable via the summary', async () => {
        const user = userEvent.setup();
        renderCartView();
        await fillBillingAddress(user);

        await user.click(screen.getByRole('button', {name: /zahlungspflichtig bestellen/i}));

        expect(await screen.findByText('Zustimmung erforderlich')).toBeInTheDocument();

        const agbCheckbox = screen.getByRole('checkbox', {name: /allgemeinen geschäftsbedingungen/i});
        expect(agbCheckbox).toHaveAttribute('aria-invalid', 'true');
        expect(agbCheckbox).toHaveAttribute('aria-describedby', 'checkout-agb-accepted-error');
        expect(document.getElementById('checkout-agb-accepted-error')).toHaveTextContent('Zustimmung erforderlich');

        // The summary link moves focus (and scroll) to the checkbox below the fold.
        const summaryLink = screen.getByTestId('checkout-error-summary').querySelector('a[href="#checkout-agb-accepted"]');
        expect(summaryLink).not.toBeNull();
        await user.click(summaryLink!);
        await waitFor(() => expect(document.activeElement).toBe(agbCheckbox));

        expect(apiMutate).not.toHaveBeenCalled();
    });

    it('(b2) the Widerruf waiver error is visible at the checkbox, summarised and focused', async () => {
        const user = userEvent.setup();
        renderCartView();
        await fillBillingAddress(user);
        await user.click(screen.getByRole('checkbox', {name: /allgemeinen geschäftsbedingungen/i}));

        await user.click(screen.getByRole('button', {name: /zahlungspflichtig bestellen/i}));

        expect(await screen.findByText('Verzicht auf Widerruf ist zwingend erforderlich')).toBeInTheDocument();

        const withdrawalCheckbox = screen.getByRole('checkbox', {name: /widerrufsrecht/i});
        expect(withdrawalCheckbox).toHaveAttribute('aria-invalid', 'true');
        expect(withdrawalCheckbox).toHaveAttribute('aria-describedby', 'checkout-withdrawal-waived-error');
        expect(document.getElementById('checkout-withdrawal-waived-error')).toHaveTextContent(
            'Verzicht auf Widerruf ist zwingend erforderlich',
        );
        expect(screen.getByTestId('checkout-error-summary').querySelector('a[href="#checkout-withdrawal-waived"]')).not.toBeNull();

        // The manual waiver check moves focus straight to the checkbox.
        await waitFor(() => expect(document.activeElement).toBe(withdrawalCheckbox));

        expect(apiMutate).not.toHaveBeenCalled();
    });
});

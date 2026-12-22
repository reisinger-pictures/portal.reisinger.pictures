import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import LicenseSelectorCard from '../client/components/LicenseSelectorCard';

vi.mock('../../logic/useLicenseCatalog', () => ({
    useLicenseCatalog: vi.fn(),
}));

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../../logic/CartContext', () => ({
    useCart: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useSearchParams: () => [new URLSearchParams(), vi.fn()],
    };
});

import { useLicenseCatalog } from '../../logic/useLicenseCatalog';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';
import { useCart } from '../../logic/CartContext';
import { useUI } from '../components/UIContext';

const mockPhoto = {
    id: 'p1',
    gallery_id: 'g1',
    filename: 'photo1.jpg',
    lr_uuid: 'uuid-1',
    url: '/p1.jpg',
    thumb_url: '/p1-thumb.jpg',
    title: 'Photo 1',
    width: 800,
    height: 600,
    rating: 0,
    comment: '',
    gallery: { id: 'g1', name: 'Gallery', slug: 'g1', full_path: 'g1', type: 'delivery' as const, is_live: false, is_public: true, gallery_group_id: 'group-a', effective_is_free_download: false },
};

const mockCatalog = {
    use_cases: [
        { id: 'uc1', name: 'Web-Nutzung', description: 'Für Web & Social Media', base_price: 5000, flatrate_tier: 'web', sort_order: 0, is_commercial: false },
        { id: 'uc2', name: 'Print', description: 'Für Printmedien', base_price: 15000, flatrate_tier: 'print', sort_order: 1, is_commercial: false },
    ],
    modifiers: [
        { id: 'm1', name: 'Titelseite', description: 'Nutzung auf Titelseite', percent_surcharge: 100, is_included_in_flatrate: false, sort_order: 0 },
    ],
};

const defaultAuth = {
    user: {
        id: 'u1',
        guest_id: null,
        name: 'Test',
        email: 'test@test.com',
        billing_name: null,
        billing_company: null,
        billing_street: null,
        billing_zip: null,
        billing_city: null,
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
        roles: ['power_user'],
        flatrate_level: 'web' as const,
        transient_galleries: [],
        transient_meta_galleries: [],
        photographer_gallery_groups: [],
    },
    isLoading: false,
    isError: undefined,
    logout: vi.fn(),
    mutate: vi.fn(),
};

function renderCard(photo = mockPhoto) {
    return renderWithProviders(
        <MemoryRouter>
            <LicenseSelectorCard photo={photo} />
        </MemoryRouter>,
    );
}

describe('LicenseSelectorCard', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        vi.mocked(useLicenseCatalog).mockReturnValue({
            catalog: mockCatalog,
            isLoading: false,
            createUseCase: vi.fn(),
            updateUseCase: vi.fn(),
            deleteUseCase: vi.fn(),
            createModifier: vi.fn(),
            updateModifier: vi.fn(),
            deleteModifier: vi.fn(),
        });

        vi.mocked(useAuth).mockReturnValue(defaultAuth);

        vi.mocked(usePermissions).mockReturnValue({
            isStaff: false,
            isAdmin: false,
            isSuperAdmin: false,
            isPhotographer: false,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: false,
            isPowerUser: false,
            canAccessB2BFeatures: false,
            canAccessProjectsBoard: false,
            canAccessProductionBoard: false,
            showCRM: false,
            showInvoicing: false,
            showPayouts: false,
        });

        vi.mocked(useCart).mockReturnValue({
            items: [],
            quoteToken: null,
            addToCart: vi.fn(),
            setQuoteToken: vi.fn(),
            removeFromCart: vi.fn(),
            clearCart: vi.fn(),
            totalAmount: 0,
            itemCount: 0,
            unresolvedItemCount: 0,
        });

        vi.mocked(useUI).mockReturnValue({
            showToast: vi.fn(),
            confirm: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shows loading spinner while catalog is loading', () => {
        vi.mocked(useLicenseCatalog).mockReturnValue({
            catalog: undefined,
            isLoading: true,
            createUseCase: vi.fn(),
            updateUseCase: vi.fn(),
            deleteUseCase: vi.fn(),
            createModifier: vi.fn(),
            updateModifier: vi.fn(),
            deleteModifier: vi.fn(),
        });

        renderCard();
        const spinner = document.querySelector('.loading.loading-spinner');
        expect(spinner).toBeInTheDocument();
    });

    it('renders use cases with correct names and prices', () => {
        renderCard();
        expect(screen.getByTestId('license-selector-card')).toBeInTheDocument();
        expect(screen.getByText('Lizenz wählen')).toBeInTheDocument();
        expect(screen.getByText('Web-Nutzung')).toBeInTheDocument();
        expect(screen.getByText('Print')).toBeInTheDocument();

        // KK-16: the prices are asserted as German euro text — a unit mix-up
        // (cents read as euro) must fail here, not render 150.000,00 €.
        // The default user holds a web flatrate, so uc1 shows „Inklusive"
        // and uc2 its base price of 15000 cents.
        const exactEuro = (amount: string) => (_: string, el: Element | null) =>
            el?.textContent?.replace(/\u00A0/g, ' ').trim() === amount;
        expect(screen.getByText('Inklusive')).toBeInTheDocument();
        expect(screen.getByText(exactEuro('150,00 €'))).toBeInTheDocument();
        // Final price in the action row: covered base ⇒ exactly 0,00 €.
        expect(screen.getByText(exactEuro('0,00 €'))).toBeInTheDocument();
    });

    // KK-06/KK-16: one rounding rule for the surcharge display and the sum,
    // with crooked cents: 999 × 33 % = 329.67 → 330 displayed, total 1329.
    it('rounds the surcharge display exactly like the total sum', async () => {
        const user = userEvent.setup();
        const addToCart = vi.fn();

        vi.mocked(useLicenseCatalog).mockReturnValue({
            catalog: {
                use_cases: [
                    { id: 'uc9', name: 'Krumm', description: '', base_price: 999, flatrate_tier: 'web', sort_order: 0, is_commercial: false },
                ],
                modifiers: [
                    { id: 'm9', name: 'Aufschlag', description: '', percent_surcharge: 33, is_included_in_flatrate: false, sort_order: 0 },
                ],
            },
            isLoading: false,
            createUseCase: vi.fn(), updateUseCase: vi.fn(), deleteUseCase: vi.fn(),
            createModifier: vi.fn(), updateModifier: vi.fn(), deleteModifier: vi.fn(),
        });
        vi.mocked(useAuth).mockReturnValue({
            ...defaultAuth,
            user: {...defaultAuth.user, flatrate_level: 'none' as const},
        });
        vi.mocked(useCart).mockReturnValue({
            items: [], quoteToken: null, addToCart, setQuoteToken: vi.fn(),
            removeFromCart: vi.fn(), clearCart: vi.fn(), totalAmount: 0,
            itemCount: 0, unresolvedItemCount: 0,
        });

        renderCard();

        const totalText = () =>
            document.querySelector('div.text-2xl')?.textContent?.replace(/\u00A0/g, ' ').trim();
        // Before selecting: base price (999) is the total.
        expect(totalText()).toBe('9,99 €');
        await user.click(screen.getByText('Aufschlag'));

        expect(screen.getByText(/\+3,30\s*€ \(\+33%\)/)).toBeInTheDocument();
        // 999 + round(999 × 33 %) = 999 + 330 = 1329 — display and sum agree.
        expect(totalText()).toBe('13,29 €');

        await user.click(screen.getByText('In den Warenkorb'));
        expect(addToCart).toHaveBeenCalledWith(expect.objectContaining({ price: 1329 }));
    });

    it('selects a use case by clicking its radio button', async () => {
        const user = userEvent.setup();
        renderCard();

        const radioButtons = screen.getAllByRole('radio');
        await user.click(radioButtons[1]);
        expect(radioButtons[1]).toBeChecked();
    });

    it('shows modifiers section when catalog has modifiers', async () => {
        const user = userEvent.setup();
        renderCard();
        expect(screen.getByText('Titelseite')).toBeInTheDocument();
        expect(screen.getByText(/100%/)).toBeInTheDocument();
        const modifier = screen.getByRole('checkbox');
        expect(modifier).not.toBeChecked();
        await user.click(modifier);
        expect(modifier).toBeChecked();
    });

    it('adds item to cart when In den Warenkorb is clicked', async () => {
        const user = userEvent.setup();
        const addToCart = vi.fn();
        const showToast = vi.fn();

        vi.mocked(useAuth).mockReturnValue({
            ...defaultAuth,
            user: {...defaultAuth.user, flatrate_level: 'none' as const},
        });

        vi.mocked(useCart).mockReturnValue({
            items: [],
            quoteToken: null,
            addToCart,
            setQuoteToken: vi.fn(),
            removeFromCart: vi.fn(),
            clearCart: vi.fn(),
            totalAmount: 0,
            itemCount: 0,
            unresolvedItemCount: 0,
        });

        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });

        renderCard();
        await user.click(screen.getByText('In den Warenkorb'));

        expect(addToCart).toHaveBeenCalledWith(
            expect.objectContaining({
                photoId: 'p1',
                galleryId: 'g1',
                galleryGroupId: 'group-a',
                useCaseId: 'uc1',
                // KK-16: no modifier selected ⇒ the cart price is the base
                // price in cents (5000), asserted — not just the ids.
                price: 5000,
            }),
        );
        expect(showToast).toHaveBeenCalledWith('success', 'In den Warenkorb gelegt');
    });

    it('shows Admin Download button for staff users', () => {
        vi.mocked(usePermissions).mockReturnValue({
            isStaff: true,
            isAdmin: true,
            isSuperAdmin: false,
            isPhotographer: true,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: true,
            isPowerUser: false,
            canAccessB2BFeatures: false,
            canAccessProjectsBoard: false,
            canAccessProductionBoard: false,
            showCRM: false,
            showInvoicing: false,
            showPayouts: false,
        });

        renderCard();
        expect(screen.getByText('Admin Download')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Admin Download/ }))
            .toHaveAttribute('href', '/api/photos/p1/download?tier=original');
    });

    it('shows Sonderanfrage section for users who can buy', () => {
        renderCard();
        expect(screen.getByText('Sonderanfrage (Angebot)')).toBeInTheDocument();
        expect(screen.getByText('Als Angebot anfragen')).toBeInTheDocument();
        expect(screen.getByRole('textbox')).toBeEnabled();
        expect(screen.getByRole('button', { name: /Als Angebot anfragen/ })).toBeEnabled();
    });

    it('hides Sonderanfrage section for blocked clients', () => {
        vi.mocked(useAuth).mockReturnValue({
            ...defaultAuth,
            user: {...defaultAuth.user, roles: ['client']},
        });

        renderCard();
        expect(screen.queryByText('Sonderanfrage (Angebot)')).not.toBeInTheDocument();
        expect(screen.getByText('Download')).toBeInTheDocument();
    });

    it('hides commercial use cases for editorial-only photos', () => {
        vi.mocked(useLicenseCatalog).mockReturnValue({
            catalog: {
                use_cases: [
                    { id: 'uc1', name: 'Web-Nutzung', description: 'Für Web & Social Media', base_price: 5000, flatrate_tier: 'web', sort_order: 0, is_commercial: false },
                    { id: 'uc2', name: 'Werbung', description: 'Kommerzielle Werbekampagne', base_price: 30000, flatrate_tier: 'print', sort_order: 1, is_commercial: true },
                ],
                modifiers: [],
            },
            isLoading: false,
            createUseCase: vi.fn(),
            updateUseCase: vi.fn(),
            deleteUseCase: vi.fn(),
            createModifier: vi.fn(),
            updateModifier: vi.fn(),
            deleteModifier: vi.fn(),
        });

        const editorialPhoto = {
            ...mockPhoto,
            effective_is_editorial_only: true,
        };

        renderCard(editorialPhoto);
        expect(screen.getByText('Web-Nutzung')).toBeInTheDocument();
        expect(screen.queryByText('Werbung')).not.toBeInTheDocument();
    });

    it('names the included resolution per use case from its flatrate_tier (KK-05)', () => {
        renderCard();

        const badges = screen.getAllByTestId('resolution-tier-badge').map(b => b.textContent);
        expect(badges).toContain('Enthalten: Web & Social');
        expect(badges).toContain('Enthalten: Print (A4)');

        // The badge belongs to its use-case row, not just somewhere on the card.
        expect(screen.getByText('Web-Nutzung').closest('label')).toHaveTextContent('Enthalten: Web & Social');
        expect(screen.getByText('Print').closest('label')).toHaveTextContent('Enthalten: Print (A4)');
    });

    it('keeps each use-case name as its own exact-text element beside the resolution badge', () => {
        renderCard();

        // The E2E cart flow selects a scope licence by exact text
        // (getByText(name, {exact: true}) in cart-pricing-coupons.spec.ts).
        // That matches an element whose whole text is the catalog name, so
        // the badge must be a sibling of the name, never merged into the
        // name element's text (e.g. "Web & SocialEnthalten: Web & Social").
        for (const [name, badge] of [['Web-Nutzung', 'Enthalten: Web & Social'], ['Print', 'Enthalten: Print (A4)']] as const) {
            const nameElement = screen.getByText(name);
            expect(nameElement.textContent).toBe(name);
            expect(nameElement.closest('label')).toHaveTextContent(badge);
        }
    });
});

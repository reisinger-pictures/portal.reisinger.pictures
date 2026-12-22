import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../test-setup';
import { CartItemList } from '../components/CartItemList';
import type { CartItemListProps } from '../components/CartItemList';
import type { CartItem, CartPricingGroup } from '../../../logic/CartContext';

/**
 * Money is rendered by `formatMoney`, i.e. `Intl` de-DE: comma decimal
 * separator plus a U+00A0 between amount and symbol. Testing Library collapses
 * that non-breaking space to a normal one before matching, so the expectations
 * below spell the amounts out in German with a plain space — which also keeps
 * them independent of the formatter under test.
 */

const mockItems: CartItem[] = [
    {
        photoId: 'p1',
        tier: 'web' as const,
        price: 1500,
        filename: 'photo1.jpg',
        thumb_url: '/thumbs/p1.jpg',
        useCaseName: 'Web-Nutzung',
    },
    {
        photoId: 'p2',
        tier: 'print' as const,
        price: 2500,
        thumb_url: '/thumbs/p2.jpg',
        useCaseName: 'Print-Nutzung',
    },
];

const defaultProps: CartItemListProps = {
    items: [] as CartItem[],
    handleUpdateItem: vi.fn(),
    removeFromCart: vi.fn(),
    hasQuotes: false,
    totalAmount: 0,
    volumeLicensing: undefined,
};

function renderList(props: Partial<CartItemListProps> = {}) {
    return renderWithProviders(
        <CartItemList {...defaultProps} {...props} />,
    );
}

describe('CartItemList', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders empty state when no items', () => {
        renderList();

        expect(screen.getByText('Deine Lizenzen')).toBeInTheDocument();
        expect(screen.getByText('Gesamtsumme')).toBeInTheDocument();
        expect(screen.getByText('0,00 €')).toBeInTheDocument();
        expect(screen.queryByAltText('Vorschau')).not.toBeInTheDocument();
    });

    it('renders cart items with thumbnails and names', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        const imgs = screen.getAllByAltText('Vorschau');
        expect(imgs).toHaveLength(mockItems.length);
        mockItems.forEach((item, idx) => {
            expect(imgs[idx]).toHaveAttribute('src', item.thumb_url);
            expect(screen.getByText(item.useCaseName!)).toBeInTheDocument();
        });
    });

    it('displays correct total amount', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        expect(screen.getByText('40,00 €')).toBeInTheDocument();
        expect(screen.queryByText('4.000,00 €')).not.toBeInTheDocument();
    });

    it('calls removeFromCart when delete button is clicked', async () => {
        const removeFromCart = vi.fn();
        const user = (await import('@testing-library/user-event')).default;
        user.setup();

        renderList({ items: mockItems, removeFromCart, totalAmount: 4000 });

        const removeButtons = screen.getAllByTitle('Entfernen');
        expect(removeButtons).toHaveLength(2);

        await user.click(removeButtons[0]);
        expect(removeFromCart).toHaveBeenCalledWith('p1');
    });

    it('displays quote items with textarea and price-on-request note, without any "--- €"', () => {
        const quoteItems: CartItem[] = [
            {
                photoId: 'q1',
                tier: 'web' as const,
                price: 0,
                isQuote: true,
                notes: 'My special request',
            },
        ];

        renderList({ items: quoteItems, hasQuotes: true });

        expect(screen.getByText('Individuelles Angebot')).toBeInTheDocument();
        expect(screen.getByText('(Preis auf Anfrage)')).toBeInTheDocument();
        expect(screen.queryAllByText('--- €')).toHaveLength(0);
        expect(screen.getByTestId('cart-quote-notice')).toHaveTextContent(
            'unverbindliche Angebotsanfrage an den Fotografen übermittelt – es wird keine Zahlung abgebucht',
        );
        expect(screen.getByText('Unverbindliche Angebotsanfrage')).toBeInTheDocument();
        expect(screen.queryByText('Gesamtsumme')).not.toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('Keine Zahlung fällig');

        const textarea = screen.getByPlaceholderText(/Beschreibe deine speziellen Nutzungsanforderungen/);
        expect(textarea).toBeInTheDocument();
        expect(textarea).toHaveValue('My special request');
    });

    it('calls handleUpdateItem when quote textarea changes', async () => {
        const handleUpdateItem = vi.fn();
        const user = (await import('@testing-library/user-event')).default;
        user.setup();

        const quoteItems: CartItem[] = [
            {
                photoId: 'q1',
                tier: 'web' as const,
                price: 0,
                isQuote: true,
                notes: '',
            },
        ];

        renderList({ items: quoteItems, handleUpdateItem, hasQuotes: true });

        const textarea = screen.getByPlaceholderText(/Beschreibe deine speziellen Nutzungsanforderungen/);
        await user.type(textarea, 'New request');

        // The textarea is controlled, so every keystroke reports the item and the
        // field plus the character the user typed; pin the first one exactly.
        expect(handleUpdateItem).toHaveBeenNthCalledWith(1, quoteItems[0], 'notes', 'N');
    });

    it('renders volume licensing banner when enabled', () => {
        renderList({
            items: mockItems,
            totalAmount: 4000,
            volumeLicensing: {
                tierIndex: 2 as const,
                isMaxTier: false,
                pricePerItemCents: 2500,
                totalCents: 5000,
                nextTierCount: 10,
                nextTierLabel: '20 Bilder (20 €)',
                tiers: [],
                isVolumePricing: true,
                isLoading: false,
            },
        });

        expect(screen.getByText('Mengenrabatt')).toBeInTheDocument();
        expect(screen.getByText(/Noch 10.*er.*bis 20 Bilder \(20 €\)/)).toBeInTheDocument();
        expect(screen.queryByText('Bester Rabatt aktiv')).not.toBeInTheDocument();
    });

    it('shows "Bester Rabatt aktiv" when max tier is active', () => {
        renderList({
            items: mockItems,
            totalAmount: 4000,
            volumeLicensing: {
                tierIndex: 2 as const,
                isMaxTier: true,
                pricePerItemCents: 2000,
                totalCents: 4000,
                nextTierCount: 0,
                nextTierLabel: '',
                tiers: [],
                isVolumePricing: true,
                isLoading: false,
            },
        });

        expect(screen.getByText('Bester Rabatt aktiv')).toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('40,00 €');
    });

    it('shows per-item volume price instead of individual price', () => {
        renderList({
            items: mockItems,
            totalAmount: 4000,
            volumeLicensing: {
                tierIndex: 1 as const,
                isMaxTier: false,
                pricePerItemCents: 3000,
                totalCents: 6000,
                nextTierCount: 8,
                nextTierLabel: '10 Bilder (25 €)',
                tiers: [],
                isVolumePricing: true,
                isLoading: false,
            },
        });

        const priceElements = screen.getAllByText('30,00 €');
        expect(priceElements.length).toBeGreaterThanOrEqual(2);
        const volumeLabels = screen.getAllByText('(Volumenpreis)');
        expect(volumeLabels.length).toBe(2);
    });

    it('shows item count × pricePerItem in total section for volume', () => {
        renderList({
            items: mockItems,
            totalAmount: 6000,
            volumeLicensing: {
                tierIndex: 1 as const,
                isMaxTier: false,
                pricePerItemCents: 3000,
                totalCents: 6000,
                nextTierCount: 8,
                nextTierLabel: '10 Bilder (25 €)',
                tiers: [],
                isVolumePricing: true,
                isLoading: false,
            },
        });

        expect(screen.getByText(/2 Bilder × 30,00 € \(Staffel 1\)/)).toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('60,00 €');
    });

    it('hides volume banner when not in volume licensing mode', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        expect(screen.queryByText('Mengenrabatt')).not.toBeInTheDocument();
        expect(screen.queryByText('Bester Rabatt aktiv')).not.toBeInTheDocument();
    });

    it('renders modifier names when present', () => {
        const itemsWithModifiers: CartItem[] = [
            {
                photoId: 'p3',
                tier: 'web' as const,
                price: 2000,
                useCaseName: 'Web-Nutzung',
                modifierNames: ['Exklusivrecht', 'Weltweit'],
            },
        ];

        renderList({ items: itemsWithModifiers, totalAmount: 2000 });

        expect(screen.getByText('Exklusivrecht, Weltweit')).toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('20,00 €');
    });

    it('shows "Deine Lizenzen & Anfragen" when hasQuotes is true', () => {
        renderList({ items: mockItems, hasQuotes: true, totalAmount: 4000 });

        expect(screen.getByText('Deine Lizenzen & Anfragen')).toBeInTheDocument();
        expect(screen.queryByText('Deine Lizenzen')).not.toBeInTheDocument();
    });

    it('mixed cart: explains that the whole order becomes a quote request and shows no "--- €" (KK-04)', () => {
        const mixedItems: CartItem[] = [
            mockItems[0],
            {
                photoId: 'q1',
                tier: 'original' as const,
                price: 0,
                isQuote: true,
                notes: 'Exklusivrecht',
            },
        ];

        renderList({ items: mixedItems, hasQuotes: true, totalAmount: 1500 });

        // The server turns the WHOLE order into a quote request when any
        // item is a quote (CheckoutService::validateItems) — say so plainly.
        const notice = screen.getByTestId('cart-quote-notice');
        expect(notice).toHaveTextContent('Du hast bezahlte Lizenzen und Angebotsanfragen gemischt.');
        expect(notice).toHaveTextContent('gesamte Warenkorb zur unverbindlichen Angebotsanfrage');
        expect(notice).toHaveTextContent('auch für die bezahlten Lizenzen');
        expect(notice).toHaveTextContent('Es wird keine Zahlung abgebucht');
        expect(notice).toHaveTextContent('nur zur Information');

        // No mystery amount anywhere.
        expect(screen.queryAllByText('--- €')).toHaveLength(0);

        // The paid licence keeps its per-item price, but only as information —
        // never as a payable-looking partial/total sum.
        expect(screen.getByText('15,00 €')).toBeInTheDocument();
        expect(screen.getByText('(nur zur Information)')).toBeInTheDocument();
        expect(screen.queryByText('Gesamtsumme')).not.toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('Keine Zahlung fällig');
        expect(screen.getByTestId('cart-total')).not.toHaveTextContent('15,00');
    });

    it('cart without quotes keeps the exact euro total and no quote notice (KK-04)', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        expect(screen.queryByTestId('cart-quote-notice')).not.toBeInTheDocument();
        expect(screen.getByText('Gesamtsumme')).toBeInTheDocument();
        expect(screen.getByTestId('cart-total')).toHaveTextContent('40,00 €');
        expect(screen.queryByText('(nur zur Information)')).not.toBeInTheDocument();
    });

    it('names the bought resolution per line from item.tier, and not for quote lines (KK-05)', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        const badges = screen.getAllByTestId('resolution-tier-badge').map(b => b.textContent);
        expect(badges).toEqual(['Enthalten: Web & Social', 'Enthalten: Print (A4)']);
    });

    it('quote lines carry no resolution badge — their tier is not a bought resolution (KK-05)', () => {
        renderList({
            items: [
                mockItems[0],
                { photoId: 'q1', tier: 'original' as const, price: 0, isQuote: true, notes: 'Exklusivrecht' },
            ],
            hasQuotes: true,
            totalAmount: 1500,
        });

        const badges = screen.getAllByTestId('resolution-tier-badge').map(b => b.textContent);
        expect(badges).toEqual(['Enthalten: Web & Social']);
    });

    it('remove buttons are at least 44px touch targets (KK-03)', () => {
        renderList({ items: mockItems, totalAmount: 4000 });

        for (const button of screen.getAllByTitle('Entfernen')) {
            expect(button).toHaveClass('min-h-11');
            expect(button).toHaveClass('min-w-11');
        }
    });

    it('shows "Deine Lizenzen" when hasQuotes is false', () => {
        renderList({ items: mockItems, hasQuotes: false, totalAmount: 4000 });

        expect(screen.getByText('Deine Lizenzen')).toBeInTheDocument();
        expect(screen.queryByText('Deine Lizenzen & Anfragen')).not.toBeInTheDocument();
    });

    it('shows custom prices for two volume groups and keeps scope prices separate', () => {
        const scopeItem: CartItem = {...mockItems[0], photoId: 'scope', galleryId: 'scope-gallery', price: 500};
        const presetAItem: CartItem = {...mockItems[0], photoId: 'preset-a', galleryId: 'gallery-a', price: 0};
        const presetBItem: CartItem = {...mockItems[1], photoId: 'preset-b', galleryId: 'gallery-b', price: 0};
        const groups: CartPricingGroup[] = [
            {
                key: 'scope_licensing|default', licensingMode: 'scope_licensing' as const,
                presetId: 'default', presetName: null, items: [scopeItem], itemIds: ['scope'],
                totalCents: 500, pricePerItemCents: null, tiers: [], tierIndex: 0, isMaxTier: false,
                nextTierCount: 0, nextTierLabel: '', isVolumePricing: false, itemPriceCents: {},
            },
            {
                key: 'volume_licensing|preset-a', licensingMode: 'volume_licensing' as const,
                presetId: 'preset-a', presetName: 'Preset A', items: [presetAItem], itemIds: ['preset-a'],
                totalCents: 4000, pricePerItemCents: 4000, tiers: [{minQuantity: 0, priceCents: 4000}],
                tierIndex: 0, isMaxTier: true, nextTierCount: 0, nextTierLabel: '', isVolumePricing: true,
                itemPriceCents: {'preset-a': 4000},
            },
            {
                key: 'volume_licensing|preset-b', licensingMode: 'volume_licensing' as const,
                presetId: 'preset-b', presetName: 'Preset B', items: [presetBItem], itemIds: ['preset-b'],
                totalCents: 7000, pricePerItemCents: 7000, tiers: [{minQuantity: 0, priceCents: 7000}],
                tierIndex: 0, isMaxTier: true, nextTierCount: 0, nextTierLabel: '', isVolumePricing: true,
                itemPriceCents: {'preset-b': 7000},
            },
        ];
        renderList({
            items: [scopeItem, presetAItem, presetBItem],
            totalAmount: 11500,
            volumeLicensing: {
                isLoading: false,
                tierIndex: 0, isMaxTier: true, pricePerItemCents: 4000, totalCents: 11000,
                nextTierCount: 0, nextTierLabel: '', tiers: [], isVolumePricing: true, groups,
                groupedTotalCents: 11500, volumeSubtotalCents: 11000,
                volumeItemPrices: {'preset-a': 4000, 'preset-b': 7000},
            },
        });

        expect(screen.getByTestId('volume-pricing-group-preset-a')).toHaveTextContent('Preset A');
        expect(screen.getByTestId('volume-pricing-group-preset-b')).toHaveTextContent('Preset B');
        expect(screen.getAllByText('40,00 €').length).toBeGreaterThan(0);
        expect(screen.getAllByText('70,00 €').length).toBeGreaterThan(0);
        expect(screen.getByText('5,00 €')).toBeInTheDocument();
    });

    it('keeps explicit scope groups on their server item prices even if legacy flags are inconsistent', () => {
        const scopeGroups: CartPricingGroup[] = [{
            key: 'scope_licensing|default',
            licensingMode: 'scope_licensing' as const,
            presetId: 'default',
            presetName: null,
            items: mockItems,
            itemIds: mockItems.map(item => item.photoId),
            totalCents: 4000,
            pricePerItemCents: null,
            tiers: [],
            tierIndex: 0,
            isMaxTier: false,
            nextTierCount: 0,
            nextTierLabel: '',
            isVolumePricing: false,
            itemPriceCents: {},
        }];

        renderList({
            items: mockItems,
            totalAmount: 4000,
            volumeLicensing: {
                tierIndex: 0,
                isMaxTier: false,
                pricePerItemCents: 9999,
                totalCents: 0,
                nextTierCount: 0,
                nextTierLabel: '',
                tiers: [],
                isVolumePricing: true,
                isLoading: false,
                groups: scopeGroups,
                groupedTotalCents: 4000,
            },
        });

        expect(screen.queryByTestId('volume-pricing-groups')).not.toBeInTheDocument();
        expect(screen.getByText('15,00 €')).toBeInTheDocument();
        expect(screen.getByText('25,00 €')).toBeInTheDocument();
        expect(screen.queryByText('99,99 €')).not.toBeInTheDocument();
    });

    it('shows the server-consistent discount and net total', () => {
        renderList({
            items: mockItems,
            totalAmount: 6000,
            discountAmount: 1500,
            netTotalAmount: 4500,
        });

        expect(screen.getByTestId('cart-subtotal')).toHaveTextContent('Zwischensumme: 60,00 €');
        expect(screen.getByTestId('cart-discount')).toHaveTextContent('Rabatt: −15,00 €');
        expect(screen.getByTestId('cart-discount-note')).toHaveTextContent(
            'Der Rabatt wird auf den serverberechneten Warenkorb angewendet.',
        );
        expect(screen.getByTestId('cart-total')).toHaveTextContent('45,00 €');
    });

    it('shows mock data tax notice', () => {
        renderList();

        expect(screen.getByText(/Steuerfrei gem/)).toBeInTheDocument();
        expect(screen.getByText(/Steuerfrei gem/))
            .toHaveTextContent('Steuerfrei gem. Kleinunternehmerregelung § 6 Abs. 1 Z 27 UStG.');
    });
});

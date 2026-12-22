import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import CouponFormDrawer, { type Coupon } from '../management/components/CouponFormDrawer';
import { UIContext } from '../components/UIContext';

import type { UIContextType } from '../components/UIContext';

const mockUIContext: UIContextType = {
    showToast: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
};

describe('CouponFormDrawer', () => {
    const onClose = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);

    beforeEach(() => {
        vi.clearAllMocks();
    });

    function renderDrawer(editingCoupon: Coupon | null = null) {
        return renderWithProviders(
            <UIContext.Provider value={mockUIContext}>
                <CouponFormDrawer
                    isOpen={true}
                    onClose={onClose}
                    editingCoupon={editingCoupon}
                    onSave={onSave}
                />
            </UIContext.Provider>,
        );
    }

    it('renders create modal with all fields', () => {
        renderDrawer();

        expect(screen.getByText('Neuen Gutscheincode anlegen')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('z.B. SOMMER2026')).toBeInTheDocument();
        expect(screen.getAllByRole('combobox')).toHaveLength(2);
        expect(screen.getByRole('button', { name: 'Speichern' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Schließen' })).toBeInTheDocument();
    });

    it('shows max_items input when type=percentage', async () => {
        renderDrawer();

        const selects = screen.getAllByRole('combobox');
        const typeSelect = selects[0];

        await userEvent.selectOptions(typeSelect, 'percentage');

        expect(screen.getByPlaceholderText('leer = auf gesamten Warenkorb')).toBeInTheDocument();
        const maxItems = screen.getByLabelText('Auf X günstigste Bilder beschränken');
        expect(maxItems).toHaveAttribute('type', 'number');
        expect(maxItems).toBeEnabled();
    });

    it('hides max_items input when type=fixed', async () => {
        renderDrawer();

        const selects = screen.getAllByRole('combobox');
        const typeSelect = selects[0];

        await userEvent.selectOptions(typeSelect, 'fixed');

        expect(screen.queryByPlaceholderText('leer = auf gesamten Warenkorb')).not.toBeInTheDocument();
    });

    it('shows scope_id input for organisation scope', async () => {
        renderDrawer();

        const selects = screen.getAllByRole('combobox');
        const scopeSelect = selects[1];

        await userEvent.selectOptions(scopeSelect, 'organisation');

        // PR-06 regression: organisation must not offer the gallery-group placeholder.
        expect(screen.getByPlaceholderText('Organisations-ID')).toBeInTheDocument();
        expect(screen.getByLabelText('Organisations-ID')).toBeInTheDocument();
        expect(screen.getByText(/Organisationsübersicht/)).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('Galerie-Gruppen-ID')).not.toBeInTheDocument();
    });

    it('organisation option appears in scope dropdown', () => {
        renderDrawer();

        const scopeSelect = screen.getAllByRole('combobox')[1];
        const options = Array.from(scopeSelect.querySelectorAll('option'));
        const orgOption = options.find(opt => opt.value === 'organisation');

        expect(orgOption).toBeDefined();
        expect(orgOption!.textContent).toBe('Organisation');
    });

    it('submit calls onSave with form data', async () => {
        renderDrawer();

        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'TESTCODE');

        const selects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(selects[0], 'fixed');
        await userEvent.selectOptions(selects[1], 'global');

        // PR-04: the money field is a labelled German text input, not a spinbutton.
        const valueInput = screen.getByLabelText('Betrag in €');
        await userEvent.clear(valueInput);
        await userEvent.type(valueInput, '25');

        // Fill optional number fields to prevent NaN validation errors from valueAsNumber
        const spinbuttons = screen.getAllByRole('spinbutton');
        const maxGlobalInput = spinbuttons.find(
            input => input.getAttribute('name') === 'max_uses_global',
        );
        const maxAccountInput = spinbuttons.find(
            input => input.getAttribute('name') === 'max_uses_per_account',
        );
        expect(maxGlobalInput).toBeDefined();
        expect(maxAccountInput).toBeDefined();
        await userEvent.type(maxGlobalInput!, '100');
        await userEvent.type(maxAccountInput!, '5');

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => {
            expect(onSave).toHaveBeenCalledTimes(1);
        });

        // 25 € typed, 2500 cents sent: the form is the boundary where the wire
        // becomes money (cents rule, AGENTS.md §5).
        expect(onSave).toHaveBeenCalledWith(
            expect.objectContaining({
                code: 'TESTCODE',
                type: 'fixed',
                value: 2500,
                scope_type: 'global',
                active: true,
            }),
        );

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    /**
     * The conversion boundary on the write path, and the two branches of the
     * single `value` field in one test: `fixed` is money and is scaled,
     * `percentage` is a percent and must not be. If the percentage branch were
     * scaled too, 10 % would reach the API as 1000 %.
     */
    it('sends a fixed value as cents and a percentage value as percent', async () => {
        const { unmount } = renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'FIXEDX');
        const selects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(selects[0], 'fixed');
        const valueInput = screen.getByLabelText('Betrag in €');
        await userEvent.clear(valueInput);
        await userEvent.type(valueInput, '15');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({
            type: 'fixed',
            value: 1500,
        }));
        unmount();

        onSave.mockClear();
        renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'PERCENTX');
        const percentSelects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(percentSelects[0], 'percentage');
        const percentInput = screen.getByLabelText('Prozent');
        await userEvent.clear(percentInput);
        await userEvent.type(percentInput, '15');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({
            type: 'percentage',
            value: 15,
        }));
    });

    /**
     * The other direction: a stored coupon is re-opened in the unit the admin
     * reads, without drift. A `fixed` value of 1000 cents is 10,00 € in the
     * field — and re-saving it must send 1000 back, not 100000. The
     * `photo_package` sibling is pinned in the same pass because it travels
     * through the identical code path.
     */
    it('loads a stored cents value into the euro field without drift', async () => {
        const { unmount } = renderDrawer({
            id: 1,
            code: 'STORED',
            type: 'fixed',
            value: 1000,
            scope_type: 'global',
            active: true,
            used_count: 0,
        });
        // PR-04: prefill is German euro text, not a float number input.
        const valueInput = screen.getByLabelText('Betrag in €');
        expect(valueInput).toHaveValue('10,00');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({value: 1000}));
        unmount();

        onSave.mockClear();
        renderDrawer({
            id: 2,
            code: 'STOREDPCT',
            type: 'percentage',
            value: 15,
            scope_type: 'global',
            active: true,
            used_count: 0,
        });
        const percentInput = screen.getByLabelText('Prozent');
        expect(percentInput).toHaveValue('15,00');
    });

    /**
     * `package_price_cents` in, `package_price_cents` out. The field was named
     * cents and the backend multiplied by 100; now the drawer does, so 40,00 €
     * typed is 4000 stored. The round trip below is what a photographer would
     * actually see: re-open the coupon and the price is still 40,00 €.
     */
    it('sends the package price as cents and reads it back as the same euros', async () => {
        const { unmount } = renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'PHOTOPKG');
        const selects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(selects[0], 'photo_package');
        await userEvent.selectOptions(selects[1], 'global');
        await userEvent.type(screen.getByPlaceholderText('z.B. 10'), '10');
        await userEvent.type(screen.getByPlaceholderText('z.B. 40'), '40');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({
            package_quantity: 10,
            package_price_cents: 4000,
        }));
        unmount();

        onSave.mockClear();
        renderDrawer({
            id: 3,
            code: 'PHOTOPKG2',
            type: 'photo_package',
            value: 0,
            package_quantity: 10,
            package_price_cents: 4000,
            scope_type: 'global',
            active: true,
            used_count: 0,
        });
        const priceInput = screen.getByLabelText('Festpreis in € (Y)');
        expect(priceInput).toHaveValue('40,00');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({
            package_price_cents: 4000,
        }));
    });

    it('shows package fields when type=photo_package', async () => {
        renderDrawer();

        const selects = screen.getAllByRole('combobox');
        const typeSelect = selects[0];

        await userEvent.selectOptions(typeSelect, 'photo_package');

        expect(screen.getByPlaceholderText('z.B. 10')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('z.B. 40')).toBeInTheDocument();
        // The plain value field is hidden for photo_package.
        expect(screen.queryByText('Betrag in €')).not.toBeInTheDocument();
    });

    it('keeps value field for fixed and hides package fields', async () => {
        renderDrawer();

        const selects = screen.getAllByRole('combobox');
        const typeSelect = selects[0];

        await userEvent.selectOptions(typeSelect, 'fixed');

        expect(screen.getByText('Betrag in €')).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('z.B. 10')).not.toBeInTheDocument();
    });

    it('requires package fields for photo_package', async () => {
        renderDrawer();

        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'PHOTOPKG');

        const selects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(selects[0], 'photo_package');

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => {
            expect(onSave).not.toHaveBeenCalled();
            expect(screen.getByText('Anzahl Fotos muss mindestens 1 sein')).toBeInTheDocument();
        });
    });

    it('submits photo_package with package fields', async () => {
        renderDrawer();

        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'PHOTOPKG');

        const selects = screen.getAllByRole('combobox');
        await userEvent.selectOptions(selects[0], 'photo_package');
        await userEvent.selectOptions(selects[1], 'global');

        const quantityInput = screen.getByPlaceholderText('z.B. 10');
        const priceInput = screen.getByPlaceholderText('z.B. 40');
        await userEvent.type(quantityInput, '10');
        await userEvent.type(priceInput, '40');

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => {
            expect(onSave).toHaveBeenCalledTimes(1);
        });

        expect(onSave).toHaveBeenCalledWith(
            expect.objectContaining({
                code: 'PHOTOPKG',
                type: 'photo_package',
                package_quantity: 10,
                // 40,00 € typed, 4000 cents sent.
                package_price_cents: 4000,
                scope_type: 'global',
                active: true,
            }),
        );

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    /**
     * The backdrop close path of the management coupon form.
     *
     * `handleClose` is the drawer's one close path: the header button, the
     * backdrop, Escape and the cancel button all route through it, so a
     * changed form asks before it is discarded. The backdrop is the path a
     * pointer takes by accident — a click next to the dialog — and it is the
     * one that used to drop typed input without a word. Only Escape was
     * covered before, and only for an untouched form.
     */
    it('asks before it discards a changed form when the backdrop is clicked', async () => {
        const user = userEvent.setup();
        renderDrawer();

        // Typing marks the form dirty; from here on the close path has to ask.
        await user.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'ABANDON');

        const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
        expect(backdrop).not.toBeNull();
        await user.click(backdrop);

        await waitFor(() => {
            expect(mockUIContext.confirm).toHaveBeenCalledTimes(1);
        });
        expect(mockUIContext.confirm).toHaveBeenCalledWith(
            expect.objectContaining({ confirmText: 'Verwerfen' }),
        );
        // The warning comes first, the close second — the form is only dropped
        // after the user confirmed the loss.
        await waitFor(() => {
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });

    it('closes an unchanged form on a backdrop click without asking', async () => {
        const user = userEvent.setup();
        renderDrawer();

        const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
        expect(backdrop).not.toBeNull();
        await user.click(backdrop);

        // Nothing was typed, so there is nothing to warn about: the drawer
        // closes straight away.
        expect(mockUIContext.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the form open when the discard warning is declined', async () => {
        const user = userEvent.setup();
        vi.mocked(mockUIContext.confirm).mockResolvedValueOnce(false);
        renderDrawer();

        await user.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'KEEP');

        const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
        await user.click(backdrop);

        await waitFor(() => {
            expect(mockUIContext.confirm).toHaveBeenCalledTimes(1);
        });
        // A declined warning must not close the drawer — that is the whole
        // point of asking.
        expect(onClose).not.toHaveBeenCalled();
    });

    // PR-01 regression: the API delivers `expires_at` as an ISO timestamp,
    // but `<input type="date">` only accepts `yyyy-mm-dd`. Without the
    // `split('T')[0]` the existing expiry looked empty when editing and a
    // re-save silently dropped it.
    it('shows the date part of an ISO expires_at in the date field and sends it back', async () => {
        const { container } = renderDrawer({
            id: 9,
            code: 'EXPIRING',
            type: 'fixed',
            value: 1000,
            scope_type: 'global',
            expires_at: '2026-12-31T00:00:00.000000Z',
            active: true,
            used_count: 0,
        });

        const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement;
        expect(dateInput).not.toBeNull();
        expect(dateInput.value).toBe('2026-12-31');

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ expires_at: '2026-12-31' }));
    });

    // CI 48598904888 regression: CouponResource delivers `null` for unset
    // optionals (max_items, package_*, max_uses_*, scope_id), not undefined.
    // The hidden fields for a fixed coupon have no error slot, so a null
    // there failed zod silently — no save, no toast — when only the expiry
    // date was changed. The form must normalize null → undefined on load.
    it('saves an editing coupon delivered with null optionals (CouponResource shape)', async () => {
        const apiCoupon = {
            id: 42,
            brand: 'rp',
            code: 'EXP-ABC123',
            type: 'fixed',
            value: 1000,
            max_items: null,
            package_quantity: null,
            package_price_cents: null,
            scope_type: 'global',
            scope_id: null,
            max_uses_global: null,
            max_uses_per_account: null,
            used_count: 0,
            expires_at: '2027-12-31T00:00:00.000000Z',
            active: true,
            created_at: '2026-12-01T00:00:00.000000Z',
            updated_at: '2026-12-01T00:00:00.000000Z',
        } as unknown as Coupon;
        renderDrawer(apiCoupon);

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
            code: 'EXP-ABC123',
            type: 'fixed',
            value: 1000,
            expires_at: '2027-12-31',
        }));
    });

    // PR-02 regression: a rejected save (duplicate code, >100 %, invalid
    // scope) must keep the drawer open with the typed values instead of
    // closing it and discarding the form.
    it('keeps the drawer open with the entered values when onSave rejects', async () => {
        onSave.mockRejectedValueOnce(new Error('Percentage value must not exceed 100.'));
        renderDrawer();

        const codeInput = screen.getByPlaceholderText('z.B. SOMMER2026');
        await userEvent.type(codeInput, 'KEEPSOPEN');
        // PR-05: value is required now, so a valid amount must be present for
        // the save to reach onSave at all.
        await userEvent.type(screen.getByLabelText('Betrag in €'), '10');

        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByPlaceholderText('z.B. SOMMER2026')).toHaveValue('KEEPSOPEN');
    });

    // PR-05 regression: percent >100 and a missing scope target are blocked
    // at the field with a German message, not by an English server 422.
    it('blocks a percentage above 100 at the field', async () => {
        renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'TOOMUCH');
        await userEvent.selectOptions(screen.getAllByRole('combobox')[0], 'percentage');
        await userEvent.type(screen.getByLabelText('Prozent'), '150');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(screen.getByText('Prozent darf maximal 100 sein')).toBeInTheDocument());
        expect(onSave).not.toHaveBeenCalled();
    });

    it('blocks a scope that requires a target when the ID is empty', async () => {
        renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'NOTARGET');
        await userEvent.type(screen.getByLabelText('Betrag in €'), '10');
        await userEvent.selectOptions(screen.getAllByRole('combobox')[1], 'organisation');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(screen.getByText('Ziel-ID ist für diesen Geltungsbereich erforderlich')).toBeInTheDocument());
        expect(onSave).not.toHaveBeenCalled();
    });

    // PR-04 regression: a German thousands amount parses digit-wise.
    it('parses a German thousands amount into whole cents', async () => {
        renderDrawer();
        await userEvent.type(screen.getByPlaceholderText('z.B. SOMMER2026'), 'THOUSAND');
        await userEvent.type(screen.getByLabelText('Betrag in €'), '1.234,56');
        await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ value: 123456 }));
    });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import CalculatorSettingsCard from '../CalculatorSettingsCard';
import { useLicenseTerms, type LicenseTerms } from '../../../../logic/useLicenseTerms';
import { useUI } from '../../../components/UIContext';

vi.mock('../../../../logic/useLicenseTerms', () => ({
    useLicenseTerms: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: vi.fn(),
}));

const updateTerms = vi.fn().mockResolvedValue(undefined);

function mockTerms(terms: LicenseTerms | undefined, isLoading = false) {
    vi.mocked(useLicenseTerms).mockReturnValue({ terms, isLoading, updateTerms });
}

/**
 * The card's labels are not associated with their inputs yet (ES-04), so the
 * field for a visible label is located through its `.form-control` wrapper —
 * the same scoping the E2E spec uses.
 */
function fieldByLabel(container: HTMLElement, label: string): HTMLInputElement {
    const control = Array.from(container.querySelectorAll('.form-control'))
        .find((el) => el.textContent?.includes(label));
    const input = control?.querySelector('input');
    if (!input) throw new Error(`No input for label "${label}"`);
    return input as HTMLInputElement;
}

describe('CalculatorSettingsCard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useUI).mockReturnValue({ showToast: vi.fn() } as never);
    });

    it('hydrates missing srp_* terms at 149,00 € and saves 14900 cents (ES-01)', async () => {
        const user = userEvent.setup();
        // Terms answer without any srp_* (and without calc_*): every money
        // fallback must cross the cents→euros boundary exactly once.
        mockTerms({});

        const { container } = renderWithProviders(<CalculatorSettingsCard />);

        await waitFor(() => expect(fieldByLabel(container, 'Basispreis').value).toBe('149,00'));
        expect(fieldByLabel(container, 'Einrichtungsgebühr').value).toBe('50,00');
        expect(fieldByLabel(container, 'Datenschutz-Aufschlag').value).toBe('200,00');
        expect(fieldByLabel(container, 'Extra-Bild').value).toBe('15,00');

        // ES-13: a pristine form does not submit — retype the same amount in
        // a different notation to dirty the field before saving.
        fireEvent.change(fieldByLabel(container, 'Basispreis'), { target: { value: '149' } });
        await user.click(screen.getByRole('button', { name: 'Einstellungen anwenden' }));

        await waitFor(() => expect(updateTerms).toHaveBeenCalledTimes(1));
        expect(updateTerms).toHaveBeenCalledWith(expect.objectContaining({
            srp_base_price: 14900,
            srp_setup_fee: 5000,
            srp_privacy_fee: 20000,
            srp_extra_image_fee: 1500,
        }));
        expect(screen.getByRole('status')).toHaveTextContent('Kalkulator-Einstellungen gespeichert.');
    });

    it('keeps the calc_* cent fallbacks and divides present srp_* cents (ES-01)', () => {
        mockTerms({ srp_base_price: 16000, srp_setup_fee: 5050 });

        const { container } = renderWithProviders(<CalculatorSettingsCard />);

        // calc_* absent → the unchanged cent defaults (5000/8000) shown as German euro text.
        expect(fieldByLabel(container, 'Grundpreis').value).toBe('50,00');
        expect(fieldByLabel(container, 'Stundensatz').value).toBe('80,00');
        // srp_* present in cents → formatted for the euro form, like calc_*.
        expect(fieldByLabel(container, 'Basispreis').value).toBe('160,00');
        expect(fieldByLabel(container, 'Einrichtungsgebühr').value).toBe('50,50');
    });

    it('does not overwrite a typed value when the terms revalidate (ES-02)', async () => {
        mockTerms({ calc_hourly_rate: 8000 });

        const { container, rerender } = renderWithProviders(<CalculatorSettingsCard />);
        const hourlyRate = fieldByLabel(container, 'Stundensatz');
        await waitFor(() => expect(hourlyRate.value).toBe('80,00'));

        fireEvent.change(hourlyRate, { target: { value: '95' } });
        expect(hourlyRate.value).toBe('95');

        // A later SWR answer with different values arrives while dirty.
        mockTerms({ calc_hourly_rate: 9900, calc_base_price: 12345 });
        rerender(<CalculatorSettingsCard />);

        expect(hourlyRate.value).toBe('95');
    });

    it('disables all fields and the submit button until the terms arrive (ES-02)', async () => {
        mockTerms(undefined, true);

        const { container, rerender } = renderWithProviders(<CalculatorSettingsCard />);

        const inputs = container.querySelectorAll('input');
        expect(inputs).toHaveLength(9);
        inputs.forEach((input) => expect(input).toBeDisabled());
        expect(screen.getByRole('button', { name: 'Einstellungen anwenden' })).toBeDisabled();
        expect(container.querySelector('.loading-spinner')).toBeInTheDocument();

        mockTerms({});
        rerender(<CalculatorSettingsCard />);

        await waitFor(() => expect(fieldByLabel(container, 'Basispreis')).not.toBeDisabled());
        expect(fieldByLabel(container, 'Basispreis').value).toBe('149,00');
    });
});

import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
    EA_PAYMENT_OPENING_BALANCES_URL,
    formatGermanEuroInput,
    parseGermanEuroCents,
    saveEaPaymentOpeningBalances,
} from '../eaPaymentBalancesApi';
import {apiMutate} from '../../api';
import {revalidateEa} from '../useEa';

vi.mock('../../api', () => ({apiMutate: vi.fn()}));
vi.mock('../useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useEa')>();
    return {...actual, revalidateEa: vi.fn()};
});

describe('German euro opening-balance input', () => {
    it.each([
        ['', null],
        ['1.234,56', 123456],
        ['1.234,56 €', 123456],
        ['1234,56', 123456],
        ['100,00', 10000],
        ['8,29', 829],
        ['-5,00', -500],
        ['0', 0],
        ['1.234,567', null],
        ['1,234.56', null],
        ['abc', null],
    ])('parses %s into %s whole cents', (input, expected) => {
        expect(parseGermanEuroCents(input)).toBe(expected);
    });

    it('formats persisted cents back into the German input format', () => {
        expect(formatGermanEuroInput(123456)).toBe('1.234,56');
        expect(formatGermanEuroInput(-500)).toBe('-5,00');
        expect(formatGermanEuroInput(null)).toBe('');
    });
});

describe('saveEaPaymentOpeningBalances', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(apiMutate).mockResolvedValue(undefined);
        vi.mocked(revalidateEa).mockResolvedValue(undefined);
    });

    it('writes one whole-cent value per method and revalidates the EAR cache', async () => {
        await saveEaPaymentOpeningBalances({Bar: 123456, Bankkonto: null});

        expect(EA_PAYMENT_OPENING_BALANCES_URL).toBe('/api/management/ea/settings/payment-opening-balances');
        expect(apiMutate).toHaveBeenCalledWith(EA_PAYMENT_OPENING_BALANCES_URL, 'PUT', {
            balances: {Bar: 123456, Bankkonto: null},
        });
        expect(revalidateEa).toHaveBeenCalledOnce();
    });

    it('does not revalidate when the write fails', async () => {
        vi.mocked(apiMutate).mockRejectedValueOnce(new Error('Speichern fehlgeschlagen'));

        await expect(saveEaPaymentOpeningBalances({Bar: 100})).rejects.toThrow('Speichern fehlgeschlagen');
        expect(revalidateEa).not.toHaveBeenCalled();
    });
});

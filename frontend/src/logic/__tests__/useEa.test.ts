import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('swr', () => ({
    default: vi.fn(),
    mutate: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
    apiUpload: vi.fn(),
}));

import { apiMutate } from '../../api';
import {
    createEaInvoiceCorrection,
    eaExportMonthUrl,
    eaExportYearUrl,
    switchEaAssetDirectory,
    type EaExportScope,
} from '../useEa';

describe('EA export URLs (#317)', () => {
    it('baut beide Monats-Exportpfade mit Jahr, Monat und Scope', () => {
        expect(eaExportMonthUrl(2026, 5, 'signed'))
            .toBe('/api/management/ea/export/month?year=2026&month=5&scope=signed');
        expect(eaExportMonthUrl(2027, 12, 'all'))
            .toBe('/api/management/ea/export/month?year=2027&month=12&scope=all');
    });

    it('baut beide Jahres-Exportpfade mit Jahr und Scope', () => {
        expect(eaExportYearUrl(2026, 'signed'))
            .toBe('/api/management/ea/export/year?year=2026&scope=signed');
        expect(eaExportYearUrl(2027, 'all'))
            .toBe('/api/management/ea/export/year?year=2027&scope=all');
    });

    it('akzeptiert genau die beiden exportierten Scope-Werte', () => {
        const scopes: EaExportScope[] = ['signed', 'all'];
        expect(scopes.map((scope) => eaExportYearUrl(2026, scope))).toEqual([
            '/api/management/ea/export/year?year=2026&scope=signed',
            '/api/management/ea/export/year?year=2026&scope=all',
        ]);
    });
});

describe('createEaInvoiceCorrection', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('posts the refund as whole cents to the correction endpoint', async () => {
        vi.mocked(apiMutate).mockResolvedValue(undefined);

        await createEaInvoiceCorrection({
            invoice_number: 'P-2026-0001-0001',
            refund_cents: 7000,
            reason: 'Teilweise erstattet',
            year: 2026,
            month: 5,
            day: 4,
        });

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/entries/invoice-corrections', 'POST', {
            invoice_number: 'P-2026-0001-0001',
            refund_cents: 7000,
            reason: 'Teilweise erstattet',
            year: 2026,
            month: 5,
            day: 4,
        });
    });

    it('propagates API errors so the panel can show the server reason', async () => {
        vi.mocked(apiMutate).mockRejectedValue(new Error('Rechnung nicht gefunden.'));

        await expect(createEaInvoiceCorrection({
            invoice_number: 'P-2026-0001-9999',
            refund_cents: 100,
            reason: 'Erstattung',
            year: 2026,
            month: 5,
            day: 4,
        })).rejects.toThrow('Rechnung nicht gefunden.');
    });
});

describe('switchEaAssetDirectory', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('posts the mandatory reason to the dedicated switch endpoint', async () => {
        vi.mocked(apiMutate).mockResolvedValue({asset: {}, document: {}});

        await switchEaAssetDirectory(17, 'Die Nutzung wechselt zum Betrieb.');

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/assets/17/switch-directory', 'POST', {
            reason: 'Die Nutzung wechselt zum Betrieb.',
        });
    });
});

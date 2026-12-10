import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiMutate, apiUpload, fetcher } from '../../api';
import {
    calculateEaIncomeTax,
    eaInterneAusgabePdfUrl,
    fetchEaComparison,
    importEaEntries,
    uploadEaDocument,
} from '../useEa';

/**
 * #240 — Payload- und URL-Builder in `useEa` waren nur über Panel-Mocks
 * berührt. Optional gesetzte Steuerwerte und falsch kodierte PDF-Parameter
 * fielen dadurch erst als stille Fehlberechnung bzw. 400 auf.
 */
vi.mock('../../api', () => ({
    apiMutate: vi.fn(),
    apiUpload: vi.fn(),
    fetcher: vi.fn(),
}));

beforeEach(() => {
    vi.clearAllMocks();
});

describe('calculateEaIncomeTax (#240)', () => {
    it('sends null and 0 values and omits undefined options', async () => {
        await calculateEaIncomeTax(123456, {
            year: 2027,
            mode: 'business',
            e1a: null,
            e1b: '',
            employment_income_cents: null,
            wage_tax_cents: 0,
            prepayment_cents: null,
            arbeitsplatzpauschale_cents: 0,
            arbeitszimmer_cents: null,
            prognose: false,
            business_forecast_cents: 0,
        });

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/est/calc', 'POST', {
            year: 2027,
            profit_cents: 123456,
            mode: 'business',
            e1a: null,
            e1b: '',
            employment_income_cents: null,
            wage_tax_cents: 0,
            prepayment_cents: null,
            arbeitsplatzpauschale_cents: 0,
            arbeitszimmer_cents: null,
            prognose: false,
            business_forecast_cents: 0,
        });
    });

    it('defaults the year to the pinned rule basis and sends only the profit', async () => {
        await calculateEaIncomeTax(5000);

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/est/calc', 'POST', {
            year: 2026,
            profit_cents: 5000,
        });
    });
});

describe('fetchEaComparison (#240)', () => {
    it('omits an empty name but sends a business share of 0', async () => {
        await fetchEaComparison({
            cost_cents: 120000,
            useful_life_years: 3,
            degressive_rate: 3000,
            acquisition_month: 7,
            name: '',
            business_share: 0,
        });

        const url = vi.mocked(fetcher).mock.calls[0][0] as string;
        expect(url.startsWith('/api/management/ea/assets/compare?')).toBe(true);
        const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
        expect(query.get('cost_cents')).toBe('120000');
        expect(query.get('useful_life_years')).toBe('3');
        expect(query.get('degressive_rate')).toBe('3000');
        expect(query.get('acquisition_month')).toBe('7');
        expect(query.has('name')).toBe(false);
        expect(query.get('business_share')).toBe('0');
    });

    it('sends a name when one is given', async () => {
        await fetchEaComparison({
            cost_cents: 100,
            useful_life_years: 1,
            degressive_rate: 0,
            acquisition_month: 1,
            name: 'Kamera & Objektiv',
        });

        const url = vi.mocked(fetcher).mock.calls[0][0] as string;
        expect(new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('name'))
            .toBe('Kamera & Objektiv');
    });
});

describe('eaInterneAusgabePdfUrl (#240)', () => {
    it('encodes umlauts and ampersands via URLSearchParams', () => {
        const url = eaInterneAusgabePdfUrl(2026, 5, 'Büromaterial & Porto für Ärzte', -1234);

        expect(url.startsWith('/api/management/ea/pdf/interne-ausgabe?')).toBe(true);
        const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
        expect(query.get('year')).toBe('2026');
        expect(query.get('month')).toBe('5');
        expect(query.get('description')).toBe('Büromaterial & Porto für Ärzte');
        expect(query.get('amount_cents')).toBe('-1234');
    });
});

describe('uploadEaDocument (#240)', () => {
    it('appends optional expectations only when they are set', async () => {
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});

        await uploadEaDocument({
            file,
            year: 2026,
            month: 5,
            receipt_no: 'A-2026-0001',
            expected_amount_cents: 0,
            expected_date: null,
            draft_kind: 'sv',
        });

        const body = vi.mocked(apiUpload).mock.calls[0][1] as FormData;
        expect(vi.mocked(apiUpload).mock.calls[0][0]).toBe('/api/management/ea/documents/ocr');
        expect(body.get('year')).toBe('2026');
        expect(body.get('month')).toBe('5');
        expect(body.get('receipt_no')).toBe('A-2026-0001');
        expect(body.get('expected_amount_cents')).toBe('0');
        expect(body.has('expected_date')).toBe(false);
        expect(body.get('draft_kind')).toBe('sv');
        expect((body.get('file') as File).name).toBe('beleg.pdf');
    });

    it('leaves month and expectations out when the caller omits them', async () => {
        await uploadEaDocument({file: new File(['x'], 'x.pdf'), year: 2026});

        const body = vi.mocked(apiUpload).mock.calls[0][1] as FormData;
        expect(body.has('month')).toBe(false);
        expect(body.has('receipt_no')).toBe(false);
        expect(body.has('expected_amount_cents')).toBe(false);
        expect(body.has('expected_date')).toBe(false);
        expect(body.has('draft_kind')).toBe(false);
    });

    // #402/Item 8: der Karten-Drop sendet `asset_id` statt einer Belegnummer —
    // der Server speichert `receipt_no: null` und ordnet das Gut im selben
    // Request zu. Der Verdrahtungstest pinnt genau dieses Multipart-Paar.
    it('sends asset_id and no receipt_no when attaching to an asset (#391)', async () => {
        await uploadEaDocument({
            file: new File(['%PDF-1.4'], 'karte.pdf', {type: 'application/pdf'}),
            year: 2026,
            month: 5,
            asset_id: 77,
        });

        expect(vi.mocked(apiUpload).mock.calls[0][0]).toBe('/api/management/ea/documents/ocr');
        const body = vi.mocked(apiUpload).mock.calls[0][1] as FormData;
        expect(body.get('asset_id')).toBe('77');
        expect(body.has('receipt_no')).toBe(false);
        expect((body.get('file') as File).name).toBe('karte.pdf');
    });
});

describe('importEaEntries (#240)', () => {
    it('posts the file with year and month as multipart', async () => {
        const file = new File(['Belegnummer;Betrag'], 'buchungen.csv', {type: 'text/csv'});

        await importEaEntries({file, year: 2026, month: 9});

        expect(vi.mocked(apiUpload).mock.calls[0][0]).toBe('/api/management/ea/entries/import');
        const body = vi.mocked(apiUpload).mock.calls[0][1] as FormData;
        expect(body.get('year')).toBe('2026');
        expect(body.get('month')).toBe('9');
        expect((body.get('file') as File).name).toBe('buchungen.csv');
    });
});

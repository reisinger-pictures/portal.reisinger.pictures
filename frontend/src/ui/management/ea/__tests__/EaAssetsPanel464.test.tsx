import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import type { ReactElement } from 'react';
import {
    useEaAssetGroups,
    useEaAssets,
    useEaDocuments,
    useEaReference,
    type EaAsset,
    type EaPlanYear,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaAssetsPanel from '../EaAssetsPanel';

const { confirmMock } = vi.hoisted(() => ({confirmMock: vi.fn()}));

vi.mock('../../../components/UIContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../components/UIContext')>();
    return {
        ...actual,
        useUI: () => ({
            confirm: confirmMock,
            showToast: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }),
    };
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        revalidateEa: vi.fn(),
        useEaAssetGroups: vi.fn(),
        useEaAssets: vi.fn(),
        useEaDocuments: vi.fn(),
        useEaReference: vi.fn(),
        updateEaAsset: vi.fn(),
        deleteEaAsset: vi.fn(),
        createEaAsset: vi.fn(),
        fetchEaComparison: vi.fn(),
        uploadEaDocument: vi.fn(),
        uploadSignedMonthlyEaDocument: vi.fn(),
        switchEaAssetToLinear: vi.fn(),
        disposeEaAsset: vi.fn(),
        undoEaAssetDisposal: vi.fn(),
        carryOverEaAssets: vi.fn(),
        classifyEaIntakeFile: vi.fn(),
        takeOverEaInvoice: vi.fn(),
        attachEaAssetDocument: vi.fn(),
        detachEaAssetDocument: vi.fn(),
        switchEaAssetDirectory: vi.fn(),
    };
});

const plan = (overrides: Partial<EaPlanYear> = {}): EaPlanYear => ({
    year: 2026,
    method: 'linear',
    depreciation_cents: 20000,
    book_value_cents: 180000,
    private_use_percent: 0,
    private_use_cents: 0,
    business_use_cents: 20000,
    status: 'open',
    ea_entry_id: null,
    ...overrides,
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 1,
    name: 'Kamera',
    invoice_no: 'R-1',
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 200000,
    useful_life_years: 10,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    is_nutzungseinlage: false,
    years: [plan()],
    ...overrides,
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function setAssets(...assets: EaAsset[]) {
    vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets}));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
        assets: {gwg_limit_cents: 100000},
    }));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
}

function renderPanel(node: ReactElement) {
    return renderWithProviders(
        <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0}}>{node}</SWRConfig>,
    );
}

function assetCards() {
    return within(screen.getByTestId('ea-assets-cards'));
}

describe('EaAssetsPanel #464 card vectors', () => {
    beforeEach(() => {
        confirmMock.mockReset();
        vi.mocked(useEaAssetGroups).mockReturnValue(
            swrResult<ReturnType<typeof useEaAssetGroups>>({groups: []}),
        );
    });

    // #464 Finding 2/3: the LP-E6NH prod case — no 2026 row; the annual
    // basis continues, but at 0 % no NE beleg consumption has occurred.
    it('zeigt ohne Jahreszeile die Jahresbasis, Euro-Anteile und offene Nutzungseinlage (Battery Pack, #464)', () => {
        setAssets(asset({
            id: 1,
            name: 'Canon LP-E6NH Battery Pack',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            purchase_date: '2023-01-15',
            cost_cents: 9990,
            useful_life_years: 3,
            business_share: 0,
            years: [
                plan({year: 2023, depreciation_cents: 3330, business_use_cents: 0, private_use_cents: 3330, nutzungseinlage_beleg_cents: null}),
                plan({year: 2024, depreciation_cents: 3330, business_use_cents: 0, private_use_cents: 3330, nutzungseinlage_beleg_cents: null}),
                plan({year: 2025, depreciation_cents: 3329, business_use_cents: 0, private_use_cents: 3329, nutzungseinlage_beleg_cents: null}),
            ],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Canon LP-E6NH Battery Pack').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-annual-depreciation')).toHaveTextContent('33,30 €');
        expect(within(row).queryByTestId('ea-afa-documentation-badge')).not.toBeInTheDocument();
        expect(within(row).queryByText('Betriebl. Anteil')).not.toBeInTheDocument();
        expect(within(row).queryByTestId('ea-asset-business-share-amount')).not.toBeInTheDocument();
        expect(within(row).getByTestId('ea-asset-private-share-amount')).toHaveTextContent('33,30 €');
        expect(within(row).getByTestId('ea-asset-open-nutzungseinlage')).toHaveTextContent('99,90 €');
        expect(within(row).getByTestId('ea-asset-remaining-cost')).toHaveTextContent(/Restkosten 99,90/);
    });

    it('halbiert die Jahresbasis ohne Zeile nur im Juli-Anschaffungsjahr (#464)', () => {
        setAssets(asset({
            id: 1,
            name: 'Juli-Gut',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            purchase_date: '2026-07-15',
            cost_cents: 100000,
            useful_life_years: 5,
            business_share: 20,
            years: [],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Juli-Gut').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-annual-depreciation')).toHaveTextContent('100,00 €');
        expect(within(row).getByTestId('ea-afa-documentation-badge')).toBeVisible();
        expect(within(row).getByTestId('ea-asset-business-share-amount')).toHaveTextContent('20,00 €');
        expect(within(row).getByTestId('ea-asset-business-share-amount')).not.toHaveTextContent('(gebucht)');
        expect(within(row).getByTestId('ea-asset-private-share-amount')).toHaveTextContent('80,00 €');
        expect(within(row).getByTestId('ea-asset-open-nutzungseinlage')).toHaveTextContent('1.000,00 €');
    });

    it('nutzt für die Jahresbasis ohne Zeile den effektiven Gruppenanteil (#464)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gruppen-Jahresbasis',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            ea_asset_group_id: 5,
            purchase_date: '2026-01-15',
            cost_cents: 240000,
            useful_life_years: 3,
            business_share: 100,
            effective_business_share: 30,
            years: [],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gruppen-Jahresbasis').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-annual-depreciation')).toHaveTextContent('800,00 €');
        expect(within(row).getByTestId('ea-afa-documentation-badge')).toBeVisible();
        expect(within(row).getByTestId('ea-asset-business-share-amount')).toHaveTextContent('240,00 €');
        expect(within(row).getByTestId('ea-asset-private-share-amount')).toHaveTextContent('560,00 €');
    });

    // #464 Finding 2/3 owner vector Canon R1: the booked NE expense is the
    // stored beleg amount, visibly marked once booked; open NE is costs
    // minus that beleg consumption.
    it('zeigt den R1-Vektor mit gebuchtem 31.12.-Betrag und offener Nutzungseinlage (#464)', () => {
        const bookedPlan = plan({
            year: 2026,
            scope: 'nutzungseinlage',
            depreciation_cents: 149980,
            business_use_cents: 59992,
            private_use_cents: 89988,
            theoretical_depreciation_cents: 149980,
            usage_percent: 40,
            nutzungseinlage_beleg_cents: 59992,
            nutzungseinlage_beleg_no: 'NE-2026-001',
            nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
            ea_entry_id: 9,
        });
        setAssets(
            asset({
                id: 1,
                name: 'Canon R1 gebucht',
                scope: 'nutzungseinlage',
                is_nutzungseinlage: true,
                purchase_date: '2026-01-15',
                cost_cents: 749900,
                useful_life_years: 5,
                business_share: 40,
                years: [bookedPlan],
            }),
            asset({
                id: 2,
                name: 'Canon R1 offen',
                scope: 'nutzungseinlage',
                is_nutzungseinlage: true,
                purchase_date: '2026-01-15',
                cost_cents: 749900,
                useful_life_years: 5,
                business_share: 40,
                years: [plan({
                    year: 2026,
                    scope: 'nutzungseinlage',
                    depreciation_cents: 149980,
                    business_use_cents: 59992,
                    private_use_cents: 89988,
                    theoretical_depreciation_cents: 149980,
                    usage_percent: 40,
                    nutzungseinlage_beleg_cents: 59992,
                    nutzungseinlage_beleg_no: null,
                    nutzungseinlage_beleg_created_at: null,
                    ea_entry_id: null,
                })],
            }),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const bookedRow = assetCards().getByText('Canon R1 gebucht').closest('article') as HTMLElement;
        expect(within(bookedRow).getByTestId('ea-asset-annual-depreciation')).toHaveTextContent('1.499,80 €');
        expect(within(bookedRow).getByTestId('ea-asset-annual-depreciation')).not.toHaveTextContent('Ausgabe am 31.12.');
        const badge = within(bookedRow).getByTestId('ea-afa-documentation-badge');
        expect(badge).toBeVisible();
        expect(badge.closest('dt')).toHaveTextContent('Betriebl. Anteil');
        expect(within(bookedRow).getByTestId('ea-asset-business-share-amount'))
            .toHaveTextContent(/599,92\s*€\s*\(gebucht\)/);
        expect(within(bookedRow).getByTestId('ea-asset-private-share-amount')).toHaveTextContent('899,88 €');
        expect(within(bookedRow).getByTestId('ea-asset-open-nutzungseinlage')).toHaveTextContent('6.899,08 €');

        const openRow = assetCards().getByText('Canon R1 offen').closest('article') as HTMLElement;
        expect(within(openRow).getByTestId('ea-asset-business-share-amount')).toHaveTextContent('599,92 €');
        expect(within(openRow).getByTestId('ea-asset-business-share-amount')).not.toHaveTextContent('(gebucht)');
        expect(within(openRow).getByTestId('ea-asset-private-share-amount')).toHaveTextContent('899,88 €');
    });

    it('zeigt das Wechsel-Badge weder in Nutzungseinlagen noch ohne Hinweis (#464)', () => {
        setAssets(asset({
            id: 1,
            name: 'Private Degressiv',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            method: 'degressive',
            degressive_rate: 3000,
            switch_hint: {
                year: 2027,
                linear_cents: 84000,
                degressive_cents: 50400,
                advantage_cents: 33600,
            },
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(assetCards().queryByTestId('ea-asset-switch-hint-badge')).not.toBeInTheDocument();
        expect(assetCards().queryByTestId('ea-asset-switch-hint-detail')).not.toBeInTheDocument();
    });
});

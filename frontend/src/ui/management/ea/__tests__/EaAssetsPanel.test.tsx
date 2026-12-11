import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { useState, type ReactElement } from 'react';
import {
    attachEaAssetDocument,
    carryOverEaAssets,
    classifyEaIntakeFile,
    createEaAsset,
    deleteEaAsset,
    detachEaAssetDocument,
    disposeEaAsset,
    fetchEaComparison,
    revalidateEa,
    switchEaAssetDirectory,
    switchEaAssetToLinear,
    takeOverEaInvoice,
    undoEaAssetDisposal,
    updateEaAsset,
    uploadEaDocument,
    uploadSignedMonthlyEaDocument,
    useEaAssets,
    useEaDocuments,
    useEaReference,
    type EaAsset,
    type EaAssetComparison,
    type EaAssetDisposalResult,
    type EaDocument,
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
        useEaAssets: vi.fn(),
        useEaReference: vi.fn(),
        useEaDocuments: vi.fn(),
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

function disposalResult(overrides: Partial<EaAssetDisposalResult> = {}): EaAssetDisposalResult {
    return {
        asset: asset({status: 'disposed', disposed_on: '2026-06-30', disposal_proceeds_cents: 271000}),
        bookings: [],
        already_booked: false,
        final_year: 2026,
        final_depreciation_cents: 40000,
        residual_book_value_cents: 120000,
        removed_years: 1,
        ...overrides,
    };
}

const comparison: EaAssetComparison = {
    linear: [{year: 2026, method: 'linear', depreciation_cents: 200000, book_value_cents: 0}],
    degressive: [{year: 2026, method: 'degressive', depreciation_cents: 600000, book_value_cents: 1400000}],
    first_year: {
        linear_cents: 200000,
        degressive_cents: 600000,
        linear_business_cents: 200000,
        degressive_business_cents: 600000,
    },
    suggested_category: {type: 'Kamera', e1a: '9130', share_percent: null},
    switch_recommended_year: null,
    switch_advantage_cents: 0,
};

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

/** SWR-Zustand der ersten Abfrage: noch keine Daten, `isLoading` aktiv. */
function pendingSwr<R>(): R {
    return {
        data: undefined,
        error: undefined,
        isLoading: true,
        isValidating: true,
        mutate: vi.fn(),
    } as unknown as R;
}

function setAssets(...assets: EaAsset[]) {
    vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets}));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
        assets: {gwg_limit_cents: 100000},
    }));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
}

/**
 * Stateful asset response for share saves: the mocked PUT records the new
 * share, and later renders expose it like an SWR revalidation.
 */
function serveStatefulAssets(initial: EaAsset[]) {
    const shares = new Map(initial.map((item) => [item.id, item.business_share]));
    vi.mocked(updateEaAsset).mockImplementation(async (id, payload) => {
        shares.set(id, payload.business_share);
        const base = initial.find((item) => item.id === id) ?? asset();
        return {asset: {...base, business_share: payload.business_share}};
    });
    vi.mocked(useEaAssets).mockImplementation(() => ({
        data: {
            assets: initial.map((item) => ({
                ...item,
                business_share: shares.get(item.id) ?? item.business_share,
            })),
        },
        error: undefined,
        isLoading: false,
        mutate: vi.fn(async () => undefined),
    }) as unknown as ReturnType<typeof useEaAssets>);
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
        assets: {gwg_limit_cents: 100000},
    }));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
}

type DeferredSharePut = {
    id: number;
    businessShare: number;
    settle: () => void;
};

/**
 * Deferred PUT mock for the in-flight races (#388 NEW-5): every PUT is
 * recorded and its share reaches the served assets only when the test
 * settles that call, so resolution order is deterministic.
 */
function serveDeferredAssets(initial: EaAsset[]) {
    const shares = new Map(initial.map((item) => [item.id, item.business_share]));
    const mutate = vi.fn(async () => undefined);
    const calls: DeferredSharePut[] = [];
    vi.mocked(updateEaAsset).mockImplementation(
        (id, payload) => new Promise<{asset: EaAsset}>((resolvePromise) => {
            const base = initial.find((item) => item.id === id) ?? asset();
            const businessShare = payload.business_share;
            calls.push({
                id,
                businessShare,
                settle: () => {
                    shares.set(id, businessShare);
                    resolvePromise({asset: {...base, business_share: businessShare}});
                },
            });
        }),
    );
    vi.mocked(useEaAssets).mockImplementation(() => ({
        data: {
            assets: initial.map((item) => ({
                ...item,
                business_share: shares.get(item.id) ?? item.business_share,
            })),
        },
        error: undefined,
        isLoading: false,
        mutate,
    }) as unknown as ReturnType<typeof useEaAssets>);
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
        assets: {gwg_limit_cents: 100000},
    }));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    return {mutate, calls, shares};
}

function panelTree(node: ReactElement) {
    return (
        <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0}}>{node}</SWRConfig>
    );
}

function renderPanel(node: ReactElement) {
    return renderWithProviders(panelTree(node));
}

/** Mimics ManagementEaView dropping its whole draft when the panel reports it handled. */
function IntakeDraftHarness() {
    const [intakeFile, setIntakeFile] = useState<File | undefined>(
        () => new File(['%PDF-1.4'], 'intake.pdf', {type: 'application/pdf'}),
    );
    return (
        <EaAssetsPanel
            year={2026}
            scope="business"
            prefill={{
                name: 'Intake Gut', supplier: 'Händler', purchase_date: '2026-02-15',
                cost_cents: 10000, useful_life_years: 5, business_share: 100, category: 'Kamera',
            }}
            intakeFile={intakeFile}
            onDraftHandled={() => setIntakeFile(undefined)}
        />
    );
}

/** Owner 2026-12-10 (#387): cards only — the scope every test names. */
function assetCards() {
    return within(screen.getByTestId('ea-assets-cards'));
}

/** Signed receipt fixture for the yearly directory the picker reads from. */
const receiptDocument: EaDocument = {
    id: 7,
    year: 2026,
    month: null,
    receipt_no: 'R-7',
    original_name: 'rechnung.pdf',
    mime_type: 'application/pdf',
    size_bytes: 12,
    status: 'signed',
    sha256: 'abc',
    signed_at: null,
    signed_sha256: null,
    signed_storage_path: null,
    signed_size_bytes: null,
    linked_entry_ids: [],
    total_cents: null,
    allocated_cents: 0,
    remaining_cents: null,
    positions: [],
    ocr: null,
};

describe('EaAssetsPanel (#82, #84, #89, #90)', () => {
    beforeEach(() => {
        confirmMock.mockReset();
        vi.mocked(createEaAsset).mockReset();
        vi.mocked(updateEaAsset).mockReset();
        vi.mocked(revalidateEa).mockReset();
        vi.mocked(revalidateEa).mockResolvedValue(undefined);
        vi.mocked(deleteEaAsset).mockReset();
        vi.mocked(switchEaAssetToLinear).mockReset();
        vi.mocked(switchEaAssetDirectory).mockReset();
        vi.mocked(disposeEaAsset).mockReset();
        vi.mocked(undoEaAssetDisposal).mockReset();
        vi.mocked(disposeEaAsset).mockResolvedValue(disposalResult());
        vi.mocked(undoEaAssetDisposal).mockResolvedValue({
            asset: asset(), removed_entries: 2, restored_years: 2,
        });
        vi.mocked(attachEaAssetDocument).mockReset();
        vi.mocked(uploadEaDocument).mockReset();
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset();
        vi.mocked(uploadSignedMonthlyEaDocument).mockResolvedValue({document: {id: 77}} as never);
        // Q5: die Datei wird vor dem Upload eingestuft; Standard ist eine
        // harmlose Vorschau-Entscheidung, einzelne Tests schärfen das zu.
        vi.mocked(classifyEaIntakeFile).mockReset();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'beleg.pdf', mime: 'application/pdf',
            size: 8, booking_source: null,
        } as never);
        vi.mocked(takeOverEaInvoice).mockReset();
        vi.mocked(detachEaAssetDocument).mockReset();
        vi.mocked(carryOverEaAssets).mockReset();
        vi.mocked(fetchEaComparison).mockResolvedValue(comparison);
        vi.mocked(createEaAsset).mockResolvedValue({asset: asset()});
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        vi.mocked(deleteEaAsset).mockResolvedValue(undefined);
    });

    it('zeigt im Anlagenverzeichnis ausschließlich betriebliche Zeilen', () => {
        setAssets(
            asset({id: 1, name: 'Betrieb-Kamera', scope: 'business'}),
            asset({id: 2, name: 'Privat-Notebook', scope: 'nutzungseinlage', is_nutzungseinlage: true}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.getByTestId('ea-assets-title')).toHaveTextContent('Anlagenverzeichnis');
        expect(assetCards().getByText('Betrieb-Kamera')).toBeVisible();
        expect(assetCards().queryByText('Privat-Notebook')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Nutzungseinlagen'})).not.toBeInTheDocument();
    });

    it('zeigt unter „Nutzungseinlagen" ausschließlich private Zeilen', () => {
        setAssets(
            asset({id: 1, name: 'Betrieb-Kamera', scope: 'business'}),
            asset({id: 2, name: 'Privat-Notebook', scope: 'nutzungseinlage', is_nutzungseinlage: true}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.getByTestId('ea-assets-title')).toHaveTextContent('Nutzungseinlagen');
        expect(assetCards().getByText('Privat-Notebook')).toBeVisible();
        expect(assetCards().queryByText('Betrieb-Kamera')).not.toBeInTheDocument();
    });

    it('lässt in der Privat-Ansicht das redundante „Privat"-Badge und die Euro-Anteilswerte weg (Nachtrag 2026-11-28)', () => {
        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 30,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Privat-Kamera').closest('article') as HTMLElement;
        expect(within(row).queryByText('Betriebl. Anteil')).not.toBeInTheDocument();
        expect(within(row).queryByText('Privatanteil')).not.toBeInTheDocument();
        expect(within(row).queryByText('Privat', {exact: true})).not.toBeInTheDocument();
    });

    it('zeigt die Euro-Anteilswerte unverändert in der Karte des betrieblichen Verzeichnisses (Nachtrag 2026-11-28)', () => {
        setAssets(asset({id: 1, name: 'Betrieb-Kamera', scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Betrieb-Kamera').closest('article') as HTMLElement;
        expect(within(row).getByText('Betriebl. Anteil')).toBeVisible();
        expect(within(row).getByText('Privatanteil')).toBeVisible();
    });

    // #164: `badge-success badge-outline` painted the pale fill token as the
    // label colour (1.99:1 on white); the filled pill keeps success-content.
    it('zeigt Status-Chips als gefüllte Success-Chips (#164)', () => {
        setAssets(asset({id: 1, name: 'Gebuchte Kamera', years: [plan({ea_entry_id: 5})]}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Gebuchte Kamera').closest('article') as HTMLElement;
        const badge = within(row).getByText('Gebucht');
        expect(badge).toHaveClass('badge', 'badge-success');
        expect(badge).not.toHaveClass('badge-outline');
    });

    // #163: `badge-warning badge-outline` painted the pale fill token as the
    // label colour (1.77:1 on white). A filled pill keeps the label on
    // `--color-warning-content`, which the contrast token test measures.
    it('zeigt Warn-Merkmale als gefüllte Chips statt als Outline-Chips (#163)', () => {
        setAssets(asset({id: 1, name: 'Gebrauchte Kamera', is_used: true, special_depreciation: true}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Gebrauchte Kamera').closest('article') as HTMLElement;
        for (const label of ['Gebraucht', 'Sonder-AfA']) {
            const badge = within(row).getByText(label);
            expect(badge).toHaveClass('badge', 'badge-warning');
            expect(badge).not.toHaveClass('badge-outline');
        }
    });

    it('hält die Statuszelle kurz und öffnet die Beleg der Nutzungseinlage-Details nur lesend (#101, Owner 2026-11-28)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            years: [plan({
                scope: 'nutzungseinlage',
                depreciation_cents: 4273,
                business_use_cents: 0,
                usage_percent: 30,
                theoretical_depreciation_cents: 14243,
                nutzungseinlage_beleg_no: 'EB-2026-002',
                nutzungseinlage_beleg_cents: 4273,
                nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const status = assetCards().getByTestId('ea-asset-status');
        const badge = within(status).getByTestId('ea-asset-status-action');
        expect(badge).toHaveTextContent(/^Beleg der Nutzungseinlage EB-2026-002$/);
        expect(badge).toHaveAttribute('title', expect.stringContaining('Theoretische AfA'));
        expect(badge.getAttribute('title')).toContain('Nutzung 30 %');

        await user.click(badge);

        const detail = await screen.findByTestId('ea-nutzungseinlage-beleg-detail-dialog');
        expect(within(detail).getByTestId('ea-nutzungseinlage-beleg-detail-values')).toHaveTextContent(/Theoretische AfA/);
        // #377: rein lesend — kein Eingabefeld, kein Bearbeiten-Schritt und kein
        // manuelles Buchungsformular mehr. Nur die Ansicht bleibt erreichbar.
        expect(within(detail).queryByLabelText('Betriebsanteil (%)')).not.toBeInTheDocument();
        expect(within(detail).queryByTestId('ea-nutzungseinlage-beleg-detail-edit')).not.toBeInTheDocument();
        expect(within(detail).getByTestId('ea-nutzungseinlage-beleg-detail-preview'))
            .toHaveAttribute('src', expect.stringContaining('/api/management/ea/pdf/nutzungseinlage_beleg?'));
        expect(screen.queryByTestId('ea-nutzungseinlage-beleg-dialog')).not.toBeInTheDocument();
    });

    // F12 (#201): der Hinweis bleibt am AfA-Feld der Karte sichtbar, während
    // Tooltip und Kleinsatz unverändert weitergelten.
    it('kennzeichnet das AfA-Feld in Privat dauerhaft als Ausgabe am 31.12. (#201, D-133)', () => {
        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            years: [plan({
                scope: 'nutzungseinlage',
                depreciation_cents: 4273,
                business_use_cents: 0,
                usage_percent: 0,
                theoretical_depreciation_cents: 4273,
                nutzungseinlage_beleg_no: 'EB-2026-003',
                nutzungseinlage_beleg_cents: 0,
                nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const card = assetCards().getByRole('article');
        const badge = within(card).getByTestId('ea-afa-documentation-badge');
        expect(badge).toBeVisible();
        expect(badge).toHaveTextContent('Ausgabe am 31.12.');
        expect(badge).toHaveAttribute('title',
            'Der Betriebsanteil der Nutzungseinlage wird am 31.12. als AfA-Ausgabe gebucht; der Beleg dokumentiert die fiktive AfA.');

        // Der Tooltip des Status-Badges bleibt unverändert.
        const status = assetCards().getByTestId('ea-asset-status-action');
        // `formatEuro` trennt Betrag und Währung mit einem geschützten Leerzeichen.
        expect(status).toHaveAttribute('title', expect.stringMatching(
            /Beleg der Nutzungseinlage EB-2026-003 · Theoretische AfA 42,73\s€ · Nutzung 0 % · Beleg der Nutzungseinlage 0,00\s€/,
        ));
        // Der Kleinsatz über der Kartenliste bleibt erhalten, nennt aber
        // seit #377 die automatische Entstehung statt einer manuellen Ausgabe.
        expect(screen.getByText(/Die Höhe der Nutzungseinlage wird linear abgeschrieben/))
            .toHaveTextContent(/automatisch im Hintergrund/);
    });

    // NE-02: bei genau 0 % Betriebsanteil entsteht keine Buchung — das
    // AfA-Feld darf dann keine „Ausgabe am 31.12." behaupten.
    it('zeigt bei 0 % kein „Ausgabe am 31.12."-Badge am AfA-Feld (NE-02)', () => {
        setAssets(asset({
            id: 1,
            name: 'Rein privat',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 0,
            years: [plan({
                scope: 'nutzungseinlage',
                usage_percent: 0,
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const card = assetCards().getByRole('article');
        expect(within(card).queryByTestId('ea-afa-documentation-badge')).not.toBeInTheDocument();
        expect(within(card).queryByText('Ausgabe am 31.12.')).not.toBeInTheDocument();
        expect(within(card).getByTestId('ea-asset-booking-status'))
            .toHaveTextContent('rein privat – keine Buchung');
    });

    // NE-02 (Rest): auch ohne Jahreszeile im gewählten Jahr und nach dem
    // Ausscheiden verspricht das AfA-Feld keine 31.12.-Ausgabe.
    it('zeigt ohne Jahreszeile und nach Ausscheiden kein „Ausgabe am 31.12."-Badge (NE-02)', () => {
        setAssets(
            asset({
                id: 1,
                name: 'Ohne Zeile',
                scope: 'nutzungseinlage',
                is_nutzungseinlage: true,
                business_share: 30,
                years: [plan({year: 2025, scope: 'nutzungseinlage'})],
            }),
            asset({
                id: 2,
                name: 'Ausgeschieden',
                scope: 'nutzungseinlage',
                is_nutzungseinlage: true,
                business_share: 30,
                status: 'disposed',
                disposed_on: '2026-06-30',
                years: [plan({scope: 'nutzungseinlage'})],
            }),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        for (const name of ['Ohne Zeile', 'Ausgeschieden']) {
            const card = assetCards().getByText(name).closest('article') as HTMLElement;
            expect(within(card).queryByTestId('ea-afa-documentation-badge'), name).not.toBeInTheDocument();
        }
    });

    it('kennzeichnet das AfA-Feld im betrieblichen Verzeichnis nicht als Dokumentation (#201)', () => {
        setAssets(asset());

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.queryByTestId('ea-afa-documentation-badge')).not.toBeInTheDocument();
    });

    it('öffnet das Anlegen in einem eigenen Dialog statt im Seitenformular (D-95)', async () => {
        const user = userEvent.setup();
        setAssets(asset());

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.queryByLabelText('Bezeichnung')).not.toBeInTheDocument();
        await user.click(screen.getByTestId('ea-asset-create-open'));

        expect(screen.getByTestId('ea-asset-create-dialog')).toBeInTheDocument();
        expect(screen.getByLabelText('Bezeichnung')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: 'Schließen'}));
        expect(screen.queryByTestId('ea-asset-create-dialog')).not.toBeInTheDocument();
    });

    // #304: cancelling the intake dialog consumes the hand-off too; the next
    // manual create must not upload/attach the cancelled file.
    it('verbraucht den Entwurf beim Abbrechen: die nächste manuelle Anlage lädt keine Datei', async () => {
        const user = userEvent.setup();
        setAssets(asset());
        vi.mocked(createEaAsset).mockResolvedValue({asset: asset({id: 77, invoice_no: 'ANG-2026-9'})});
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}} as never);
        vi.mocked(attachEaAssetDocument).mockResolvedValue({
            document: {id: 12}, already_linked: false,
        } as never);

        renderPanel(<IntakeDraftHarness/>);

        const first = screen.getByTestId('ea-asset-create-dialog');
        await user.click(within(first).getByRole('button', {name: 'Schließen'}));
        expect(screen.queryByTestId('ea-asset-create-dialog')).not.toBeInTheDocument();

        await user.click(screen.getByTestId('ea-asset-create-open'));
        const second = screen.getByTestId('ea-asset-create-dialog');
        const save = within(second).getByRole('button', {name: 'Linear anlegen'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledTimes(1));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
    });

    // #394/M8: schlägt der Intake-Beleg fehl, zeigt das Panel den Fehler —
    // die Erfolgsmeldung zum neuen Gut darf ihn nicht überdecken.
    it('zeigt im Panel den Intake-Fehler statt der Erfolgsmeldung, wenn der Beleg nicht zugeordnet wird', async () => {
        const user = userEvent.setup();
        setAssets(asset());
        vi.mocked(createEaAsset).mockResolvedValue({asset: asset({id: 77, invoice_no: null})});
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('Upload fehlgeschlagen'));

        renderPanel(<IntakeDraftHarness/>);
        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const save = within(dialog).getByRole('button', {name: 'Linear anlegen'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(await screen.findByTestId('ea-assets-error'))
            .toHaveTextContent('Das Anlagegut wurde angelegt, aber die Datei konnte nicht als Beleg zugeordnet werden');
        expect(screen.queryByTestId('ea-assets-message')).not.toBeInTheDocument();
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file: expect.any(File), year: 2026, month: 2, asset_id: 77,
        });
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
    });

    // #391/Q8: der Verzeichniswechsel aus dem Anlage-Dialog behält die
    // Intake-Datei — sie folgt dem Entwurf in das andere Verzeichnis.
    it('behält die Intake-Datei beim Verzeichniswechsel aus dem Anlage-Dialog', async () => {
        const user = userEvent.setup();
        setAssets(asset());
        const onSwitchScope = vi.fn();
        const file = new File(['%PDF-1.4'], 'intake.pdf', {type: 'application/pdf'});

        renderPanel(
            <EaAssetsPanel
                year={2026}
                scope="business"
                prefill={{
                    name: 'Intake Gut', supplier: 'Händler', purchase_date: '2026-02-15',
                    cost_cents: 10000, useful_life_years: 5, business_share: 100, category: 'Kamera',
                }}
                intakeFile={file}
                onSwitchScope={onSwitchScope}
            />,
        );

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '10');
        await user.click(within(dialog).getByTestId('ea-switch-scope'));

        expect(onSwitchScope).toHaveBeenCalledTimes(1);
        expect(onSwitchScope.mock.calls[0][0]).toBe('nutzungseinlage');
        expect(onSwitchScope.mock.calls[0][1]).toMatchObject({business_share: 10, name: 'Intake Gut'});
        expect(onSwitchScope.mock.calls[0][2]).toBe(file);
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    // #394/M4: a private asset created at 0 % must not be reported as if a
    // Beleg der Nutzungseinlage were created automatically.
    it('meldet ein neu angelegtes Gut mit 0 % als rein privat statt mit Automatismus (#394/M4)', async () => {
        const user = userEvent.setup();
        setAssets();

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        await user.click(screen.getByTestId('ea-asset-create-open'));
        const dialog = await screen.findByTestId('ea-asset-create-dialog');
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Privat-Neu');
        await user.type(within(dialog).getByLabelText('Lieferant'), 'Händler');
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(0);
        const save = within(dialog).getByRole('button', {name: 'Linear anlegen'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(await screen.findByTestId('ea-assets-message'))
            .toHaveTextContent('Rein privat – keine Buchung');
        expect(screen.getByTestId('ea-assets-panel')).not.toHaveTextContent(/erzeugt das System im Hintergrund automatisch/);
    });

    it('öffnet beim Wechsel des Verzeichnisses den Dialog mit dem übernommenen Entwurf (D-85)', () => {
        setAssets(asset());

        renderPanel(<EaAssetsPanel
            year={2026}
            scope="nutzungseinlage"
            prefill={{
                name: 'Canon 16mm',
                supplier_invoice_no: 'R-77',
                supplier: 'Händler',
                purchase_date: '2022-03-09',
                cost_cents: 149560,
                useful_life_years: 7,
                business_share: 30,
            }}
        />);

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Canon 16mm');
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toHaveValue('R-77');
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toHaveValue('2022-03-09');
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(30);
    });

    // AN-11: die Methode mit Zahl — linear über die Nutzungsdauer,
    // degressiv mit ihrem Satz (3000 Basispunkte = 30 %).
    it('führt die Abschreibung als Methode mit Zahl: „linear, 10 Jahre" bzw. „degressiv 30 %"', () => {
        setAssets(
            asset({id: 1, name: 'Linear-Gut', method: 'linear'}),
            asset({id: 2, name: 'Degressiv-Gut', method: 'degressive', degressive_rate: 3000}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const linearRow = assetCards().getByText('Linear-Gut').closest('article') as HTMLElement;
        const degressiveRow = assetCards().getByText('Degressiv-Gut').closest('article') as HTMLElement;
        expect(within(linearRow).getByTestId('ea-asset-method')).toHaveTextContent('linear, 10 Jahre');
        expect(within(degressiveRow).getByTestId('ea-asset-method')).toHaveTextContent('degressiv 30 %');
    });

    // #396 (Owner 2026-12-10): kein manueller Buchungsweg auf der Karte —
    // die betriebliche 31.12.-AfA entsteht ausschließlich in der
    // Abschlussvorbereitung. Der gespeicherte Buchungszustand bleibt lesbar.
    it('bietet für ein offenes betriebliches Jahr keine manuelle AfA-Buchung an (#396)', () => {
        setAssets(asset());

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(assetCards().queryByRole('button', {name: 'AfA buchen'})).not.toBeInTheDocument();
    });

    it('zeigt Bearbeiten und Löschen nur für ungebuchte Anlagen (#84)', () => {
        setAssets(
            asset({id: 1, name: 'Offenes Gut', years: [plan()]}),
            asset({id: 2, name: 'Gebuchtes Gut', years: [plan({ea_entry_id: 5})]}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const openRow = assetCards().getByText('Offenes Gut').closest('article') as HTMLElement;
        const bookedRow = assetCards().getByText('Gebuchtes Gut').closest('article') as HTMLElement;

        expect(within(openRow).getByRole('button', {name: 'Bearbeiten'})).toBeEnabled();
        expect(within(openRow).getByRole('button', {name: 'Löschen'})).toBeEnabled();
        expect(within(bookedRow).getByRole('button', {name: 'Bearbeiten'})).toBeDisabled();
        expect(within(bookedRow).getByRole('button', {name: 'Löschen'})).toBeDisabled();
    });

    // #166: the reason for a disabled control used to live in `title` only, which
    // is a hover affordance and invisible on touch. It is visible text now and is
    // wired to the buttons through aria-describedby.
    it('nennt den Grund für deaktivierte Aktionen sichtbar statt nur im Titel (#166)', () => {
        setAssets(
            asset({id: 1, name: 'Offenes Gut', years: [plan()]}),
            asset({id: 2, name: 'Gebuchtes Gut', years: [plan({ea_entry_id: 5})]}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const openRow = assetCards().getByText('Offenes Gut').closest('article') as HTMLElement;
        const bookedRow = assetCards().getByText('Gebuchtes Gut').closest('article') as HTMLElement;

        expect(within(openRow).queryByTestId('ea-disabled-reason')).not.toBeInTheDocument();

        // One sentence next to the selection checkbox, one at the head of the
        // action column; the action buttons point at the second one.
        const reasons = within(bookedRow).getAllByTestId('ea-disabled-reason');
        expect(reasons).toHaveLength(2);
        for (const reason of reasons) {
            expect(reason).toBeVisible();
            expect(reason).toHaveTextContent('Gebuchte Jahre bleiben unverändert');
        }

        const actions = within(bookedRow).getByTestId('ea-asset-actions');
        const actionReason = within(actions).getByTestId('ea-disabled-reason');
        for (const name of ['Bearbeiten', 'Löschen']) {
            const button = within(bookedRow).getByRole('button', {name});
            expect(button).toHaveAttribute('aria-describedby', actionReason.id);
        }
    });

    it('bearbeitet ein ungebuchtes Anlagegut über den vorbelegten Dialog (#84)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Altes Gut'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByRole('button', {name: 'Bearbeiten'}));
        const dialog = await screen.findByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Altes Gut');

        await user.clear(within(dialog).getByLabelText('Bezeichnung'));
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Korrigiertes Gut');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            name: 'Korrigiertes Gut',
        })));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
    });

    it('löscht ein ungebuchtes Anlagegut erst nach Bestätigung (#84)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        setAssets(asset({id: 1, name: 'Altes Gut'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByRole('button', {name: 'Löschen'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({confirmColor: 'error'}));
        await waitFor(() => expect(deleteEaAsset).toHaveBeenCalledWith(1));
        expect(screen.getByTestId('ea-assets-panel')).toHaveTextContent(/gelöscht/);
    });

    it('löscht nichts, wenn die Bestätigung abgelehnt wird (#84)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        setAssets(asset({id: 1, name: 'Altes Gut'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByRole('button', {name: 'Löschen'}));

        expect(confirmMock).toHaveBeenCalled();
        expect(deleteEaAsset).not.toHaveBeenCalled();
    });

    it('führt GWG im betrieblichen Verzeichnis in einem eigenen Bereich (D-93)', () => {
        setAssets(
            asset({id: 1, name: 'GWG-Gut', cost_cents: 80000}),
            asset({id: 2, name: 'Teures Gut', cost_cents: 200000}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const section = screen.getByTestId('ea-gwg-section');
        expect(within(section).getByText('Geringwertige Wirtschaftsgüter (GWG)')).toBeVisible();
        expect(within(section).getByText('GWG-Gut')).toBeVisible();
        expect(within(section).queryByText('Teures Gut')).not.toBeInTheDocument();
        // AN-16: auch der Bereichshinweis trägt die formatierte Kataloggrenze.
        expect(screen.getByTestId('ea-gwg-pinned-hint')).toHaveTextContent(/Unter GWG-Grenze \(1\.000,00/);
        expect(screen.getByTestId('ea-gwg-pinned-hint')).not.toHaveTextContent('1000€');
    });

    // AN-16/AN-21: der Kartenhinweis nennt die formatierte Kataloggrenze
    // statt eines hartkodierten Betrags; die Anschaffung erscheint deutsch.
    it('zeigt die GWG-Grenze auf der Karte dynamisch formatiert und Anschaffung deutsch (AN-16, AN-21)', () => {
        setAssets(asset({id: 1, name: 'GWG-Gut', cost_cents: 50000, purchase_date: '2026-01-15'}));
        vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
            assets: {gwg_limit_cents: 80000},
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const hint = screen.getByTestId('ea-gwg-hint');
        expect(hint).toHaveTextContent(/Unter GWG-Grenze \(800,00/);
        expect(hint).not.toHaveTextContent('1000€');
        const section = screen.getByTestId('ea-gwg-section');
        expect(section).toHaveTextContent(/Anschaffung.*15\.01\.2026/);
        expect(section).not.toHaveTextContent('2026-01-15');
    });

    it('führt nur Güter des Erwerbsjahres im GWG-Bereich und mit GWG-Kennzeichen (D-93)', () => {
        setAssets(
            asset({id: 1, name: 'GWG im Erwerbsjahr', cost_cents: 80000, purchase_date: '2026-03-01'}),
            asset({id: 2, name: 'GWG aus dem Vorjahr', cost_cents: 80000, purchase_date: '2025-03-01'}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const section = screen.getByTestId('ea-gwg-section');
        expect(within(section).getByText('GWG im Erwerbsjahr')).toBeVisible();
        expect(within(section).queryByText('GWG aus dem Vorjahr')).not.toBeInTheDocument();

        const currentRow = assetCards().getByText('GWG im Erwerbsjahr').closest('article') as HTMLElement;
        const previousRow = assetCards().getByText('GWG aus dem Vorjahr').closest('article') as HTMLElement;
        expect(within(currentRow).getByTestId('ea-gwg-hint')).toBeVisible();
        expect(within(previousRow).queryByTestId('ea-gwg-hint')).not.toBeInTheDocument();
    });

    it('behandelt die GWG-Grenze strikt unterhalb des Katalogwerts (D-93)', () => {
        setAssets(
            asset({id: 1, name: 'Genau an der Grenze', cost_cents: 100000, purchase_date: '2026-03-01'}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.queryByTestId('ea-gwg-section')).not.toBeInTheDocument();
        const row = assetCards().getByText('Genau an der Grenze').closest('article') as HTMLElement;
        expect(within(row).queryByTestId('ea-gwg-hint')).not.toBeInTheDocument();
    });

    it('zeigt keinen GWG-Bereich in „Nutzungseinlagen"', () => {
        setAssets(asset({id: 1, name: 'Privat-GWG', cost_cents: 80000, scope: 'nutzungseinlage', is_nutzungseinlage: true}));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.queryByTestId('ea-gwg-section')).not.toBeInTheDocument();
    });

    // #377: Der Anteil ändert den Beleg und die Buchung im Hintergrund — es gibt
    // keinen geführten Dialog mehr, den der Nutzer dafür auslösen müsste.
    it('bietet nach einer Anteilsänderung keine manuelle Buchung mehr an (#377)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 30,
            years: [plan({
                scope: 'nutzungseinlage',
                private_use_percent: 70,
                usage_percent: 30,
                theoretical_depreciation_cents: 20000,
                depreciation_cents: 20000,
                business_use_cents: 6000,
                nutzungseinlage_beleg_no: 'EB-2026-001',
                nutzungseinlage_beleg_cents: 6000,
                nutzungseinlage_beleg_created_at: '2026-11-23T00:00:00Z',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);
        const panel = screen.getByTestId('ea-assets-panel');
        const row = assetCards().getByText('Privat-Kamera').closest('article') as HTMLElement;
        const card = assetCards().getByRole('article');
        const input = within(row).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '40');

        for (const area of [row, card]) {
            expect(within(area).queryByRole('button', {name: 'Nutzungseinlage buchen'})).not.toBeInTheDocument();
            expect(within(area).queryByRole('button', {name: 'Beleg der Nutzungseinlage erzeugen'}))
                .not.toBeInTheDocument();
        }
        expect(panel).toHaveTextContent(/automatisch im Hintergrund/);

        // Der Beleg bleibt über die Statuszelle lesbar.
        await user.click(within(row).getByTestId('ea-asset-status-action'));
        expect(await screen.findByTestId('ea-nutzungseinlage-beleg-detail-dialog')).toBeVisible();
    });

    // D-133/#369: der Beleg bleibt lesbar; die Buchung entsteht ohne eigenen
    // Schritt (#377). Genau das prüft dieser Test jetzt statt eines Buchungsdurchlaufs.
    it('zeigt einen vorhandenen Beleg nur lesend und bietet keine manuelle Buchung an (#302, #369, #377)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 5,
            name: 'NE-Buchgut',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 10,
            years: [plan({
                scope: 'nutzungseinlage',
                theoretical_depreciation_cents: 20000,
                usage_percent: 10,
                nutzungseinlage_beleg_no: 'NE-2026-007',
                nutzungseinlage_beleg_cents: 2000,
                nutzungseinlage_beleg_created_at: '2026-01-01T00:00:00Z',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);
        const row = assetCards().getByText('NE-Buchgut').closest('article') as HTMLElement;

        expect(within(row).queryByRole('button', {name: 'Nutzungseinlage buchen'})).not.toBeInTheDocument();
        await user.click(within(row).getByTestId('ea-asset-status-action'));
        const detail = await screen.findByTestId('ea-nutzungseinlage-beleg-detail-dialog');
        expect(within(detail).getByText(/Nur Ansicht/)).toBeVisible();
    });

    it('bietet auch bei 0 % Betriebsanteil keine manuelle Buchung an (#302, #377)', () => {
        setAssets(asset({
            id: 6,
            name: 'NE-Null',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 0,
            years: [plan({
                scope: 'nutzungseinlage',
                theoretical_depreciation_cents: 20000,
                usage_percent: 0,
                nutzungseinlage_beleg_no: 'NE-2026-009',
                nutzungseinlage_beleg_cents: 0,
                nutzungseinlage_beleg_created_at: '2026-01-01T00:00:00Z',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);
        const row = assetCards().getByText('NE-Null').closest('article') as HTMLElement;

        expect(within(row).queryByRole('button', {name: 'Nutzungseinlage buchen'})).not.toBeInTheDocument();
        expect(within(row).queryByRole('button', {name: 'Beleg der Nutzungseinlage erzeugen'}))
            .not.toBeInTheDocument();
    });

    it('bietet nach einer Buchung keine manuelle AfA- oder Nutzungseinlage-Aktion an (#302, #377)', () => {
        setAssets(asset({
            id: 7,
            name: 'NE-Gebucht',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 10,
            years: [plan({
                scope: 'nutzungseinlage',
                ea_entry_id: 42,
                status: 'booked',
                nutzungseinlage_beleg_no: 'NE-2026-010',
                nutzungseinlage_beleg_cents: 2000,
                nutzungseinlage_beleg_created_at: '2026-01-01T00:00:00Z',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);
        const row = assetCards().getByText('NE-Gebucht').closest('article') as HTMLElement;

        expect(within(row).queryByRole('button', {name: 'AfA buchen'})).not.toBeInTheDocument();
        expect(within(row).queryByRole('button', {name: 'Nutzungseinlage buchen'})).not.toBeInTheDocument();
        expect(within(row).queryByRole('button', {name: 'Beleg der Nutzungseinlage erzeugen'}))
            .not.toBeInTheDocument();
    });

    // #171: der Hinweis nennt jetzt, welche Werte das Übernehmen kopiert.
    it('erklärt vor dem Übernehmen, welche Werte kopiert werden (#171)', () => {
        setAssets(asset());
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');

        const hint = within(panel).getByTestId('ea-carry-over-hint');
        expect(hint).toBeVisible();
        expect(hint).toHaveTextContent('AfA-Art, Jahres-AfA, Restbuchwert und den Betriebsanteil');
        expect(hint).toHaveTextContent('aus 2025');
        expect(hint).toHaveTextContent('vorhandene und gebuchte Jahre bleiben unverändert');

        const button = within(panel).getByTestId('ea-carry-over');
        expect(button).toHaveAttribute('aria-describedby', 'ea-carry-over-hint');
        expect(button.getAttribute('title')).toContain('2025');
        expect(button.getAttribute('title')).toContain('gebuchte Jahre bleiben unverändert');
    });

    it('übernimmt das Jahr idempotent (D-85)', async () => {
        const user = userEvent.setup();
        // #386: der Knopf ist nur mit einer Vorjahreszeile aktiv.
        setAssets(asset({years: [plan({year: 2025}), plan()]}));
        vi.mocked(carryOverEaAssets)
            .mockResolvedValueOnce({year: 2026, created: 2})
            .mockResolvedValueOnce({year: 2026, created: 0});

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');
        const button = within(panel).getByRole('button', {name: 'Aus Vorjahr übernehmen'});

        await user.click(button);
        expect(carryOverEaAssets).toHaveBeenCalledWith(2026);
        expect(within(panel).getByRole('status')).toHaveTextContent(/2 Anlagen ergänzt/);

        await user.click(button);
        expect(carryOverEaAssets).toHaveBeenCalledTimes(2);
        expect(within(panel).getByRole('status')).toHaveTextContent(/bereits vollständig übernommen/);
    });

    it('deaktiviert „Aus Vorjahr übernehmen" im Leerzustand mit sichtbarer Begründung (#246)', async () => {
        const user = userEvent.setup();
        setAssets();

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');
        const button = within(panel).getByTestId('ea-carry-over');

        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-describedby', 'ea-carry-over-hint');
        const reason = within(panel).getByTestId('ea-carry-over-empty-reason');
        expect(reason).toBeVisible();
        expect(reason).toHaveTextContent(/keine Güter, für die das Vorjahr übernommen werden könnte/);
        expect(within(panel).getByTestId('ea-carry-over-hint')).toContainElement(reason);

        await user.click(button);
        expect(carryOverEaAssets).not.toHaveBeenCalled();
    });

    // #386: ohne Vorjahreszeile im gezeigten Verzeichnis ist der Knopf
    // deaktiviert, der Grund steht sichtbar im Hinweis, und der Handler
    // läuft auch per Klick nicht an.
    it('deaktiviert „Aus Vorjahr übernehmen" ohne Vorjahreszeile und nennt das Vorjahr (#386)', async () => {
        const user = userEvent.setup();
        setAssets(asset());

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');
        const button = within(panel).getByTestId('ea-carry-over');

        expect(button).toBeDisabled();
        const reason = within(panel).getByTestId('ea-carry-over-no-previous-year-reason');
        expect(reason).toBeVisible();
        expect(reason).toHaveTextContent(/Für dieses Verzeichnis gibt es kein Vorjahr/);
        expect(reason).toHaveTextContent('2025');
        expect(within(panel).getByTestId('ea-carry-over-hint')).toContainElement(reason);
        expect(within(panel).queryByTestId('ea-carry-over-empty-reason')).not.toBeInTheDocument();

        await user.click(button);
        expect(carryOverEaAssets).not.toHaveBeenCalled();
    });

    // #386: eine Vorjahreszeile auf einem gezeigten Gut aktiviert den Knopf.
    it('aktiviert „Aus Vorjahr übernehmen" mit einer Vorjahreszeile (#386)', async () => {
        const user = userEvent.setup();
        setAssets(asset({years: [plan({year: 2025}), plan()]}));
        vi.mocked(carryOverEaAssets).mockResolvedValueOnce({year: 2026, created: 1});

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');
        const button = within(panel).getByTestId('ea-carry-over');

        expect(button).toBeEnabled();
        expect(within(panel).queryByTestId('ea-carry-over-no-previous-year-reason')).not.toBeInTheDocument();

        await user.click(button);
        expect(carryOverEaAssets).toHaveBeenCalledTimes(1);
        expect(carryOverEaAssets).toHaveBeenCalledWith(2026);
    });

    it('hängt einen Beleg aus dem Jahresverzeichnis an (D-85)', async () => {
        const user = userEvent.setup();
        setAssets(asset({documents: []}));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [receiptDocument],
        }));
        vi.mocked(attachEaAssetDocument).mockResolvedValue({
            document: {id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'},
            already_linked: false,
        });

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const panel = screen.getByTestId('ea-assets-panel');

        await user.selectOptions(assetCards().getByLabelText('Beleg zum Anhängen wählen'), '7');
        await user.click(assetCards().getByRole('button', {name: 'Beleg anhängen'}));

        expect(attachEaAssetDocument).toHaveBeenCalledWith(1, 7);
        expect(within(panel).getByRole('status')).toHaveTextContent(/rechnung.pdf/);
    });

    // AN-01: Register durchsuchbar/sortierbar — reine Anzeige, kein Schreibpfad.
    it('filtert das Register nach Name, Lieferant und Beleg-/Rechnungsnummer (AN-01)', async () => {
        setAssets(
            asset({id: 1, name: 'Kamera', supplier: 'Fotohaus', invoice_no: 'ANG-2026-0001', supplier_invoice_no: 'RE-100'}),
            asset({id: 2, name: 'Stativ', supplier: 'Musikhaus', invoice_no: 'ANG-2026-0002', supplier_invoice_no: 'RE-200'}),
        );
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const search = screen.getByTestId('ea-asset-search');
        const visibleNames = () => assetCards().getAllByRole('article')
            .map((card) => within(card).getByRole('heading').textContent);

        fireEvent.change(search, {target: {value: 'kamera'}});
        expect(visibleNames()).toEqual(['Kamera']);
        expect(screen.getByTestId('ea-asset-search-count')).toHaveTextContent('1 von 2');

        fireEvent.change(search, {target: {value: 'Musikhaus'}});
        expect(visibleNames()).toEqual(['Stativ']);

        fireEvent.change(search, {target: {value: 'ang-2026-0002'}});
        expect(visibleNames()).toEqual(['Stativ']);

        fireEvent.change(search, {target: {value: 'RE-100'}});
        expect(visibleNames()).toEqual(['Kamera']);
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('zeigt bei leerer Suche einen eigenen Trefferzustand mit Rücksetzen statt des Leerzustands (AN-01)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera'}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        fireEvent.change(screen.getByTestId('ea-asset-search'), {target: {value: 'gibtsnicht'}});

        expect(screen.getByTestId('ea-assets-search-empty')).toHaveTextContent('Keine Anlagegüter für „gibtsnicht“ gefunden.');
        expect(screen.queryByTestId('ea-assets-cards')).not.toBeInTheDocument();
        expect(screen.queryByText(/keine Anlagen erfasst/)).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-asset-search-count')).toHaveTextContent('0 von 1');

        await user.click(screen.getByTestId('ea-asset-search-reset'));
        expect(screen.getByTestId('ea-assets-cards')).toBeVisible();
        expect(assetCards().getByRole('heading', {name: 'Kamera'})).toBeVisible();
        expect(screen.getByTestId('ea-asset-search')).toHaveValue('');
    });

    it('sortiert das Register nach Name, Anschaffung und Anschaffungskosten (AN-01)', async () => {
        const user = userEvent.setup();
        setAssets(
            asset({id: 1, name: 'Zeta', purchase_date: '2025-01-01', cost_cents: 300000}),
            asset({id: 2, name: 'Alpha', purchase_date: '2026-06-01', cost_cents: 100000}),
        );
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const sort = screen.getByTestId('ea-asset-sort');
        const visibleNames = () => assetCards().getAllByRole('article')
            .map((card) => within(card).getByRole('heading').textContent);

        // Default bleibt die Erfassungsreihenfolge der API.
        expect(visibleNames()).toEqual(['Zeta', 'Alpha']);

        await user.selectOptions(sort, 'name');
        expect(visibleNames()).toEqual(['Alpha', 'Zeta']);

        await user.selectOptions(sort, 'purchase-desc');
        expect(visibleNames()).toEqual(['Alpha', 'Zeta']);

        await user.selectOptions(sort, 'purchase-asc');
        expect(visibleNames()).toEqual(['Zeta', 'Alpha']);

        await user.selectOptions(sort, 'cost-asc');
        expect(visibleNames()).toEqual(['Alpha', 'Zeta']);

        await user.selectOptions(sort, 'cost-desc');
        expect(visibleNames()).toEqual(['Zeta', 'Alpha']);
    });

    it('filtert den Beleg-Picker bei vielen Belegen und nennt den Leerstand (AN-01)', () => {
        setAssets(asset({id: 1, documents: []}));
        const documents = [7, 8, 9, 10, 11, 12, 13].map((id) => ({
            ...receiptDocument, id, receipt_no: `R-${id}`, original_name: `beleg-${id}.pdf`,
        }));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const picker = within(card).getByLabelText('Beleg zum Anhängen wählen');
        const optionTexts = () => [...picker.querySelectorAll('option')].map((option) => option.textContent);

        expect(optionTexts()).toHaveLength(8);
        fireEvent.change(within(card).getByTestId('ea-asset-document-search-1'), {target: {value: 'beleg-11'}});
        expect(optionTexts()).toEqual(['Beleg zum Anhängen wählen', 'R-11']);

        fireEvent.change(within(card).getByTestId('ea-asset-document-search-1'), {target: {value: 'nichts'}});
        expect(optionTexts()).toEqual(['Beleg zum Anhängen wählen']);
        expect(within(card).getByTestId('ea-asset-document-search-empty-1'))
            .toHaveTextContent('Keine Belege für „nichts“ gefunden.');

        fireEvent.change(within(card).getByTestId('ea-asset-document-search-1'), {target: {value: ''}});
        expect(optionTexts()).toHaveLength(8);
    });

    // Drop-on-card (Owner 2026-12-10, Q1/#391 korrigiert): EIN Upload mit
    // `asset_id` lädt hoch und ordnet zu; der Monat kommt aus dem Kaufdatum,
    // eine Nummer sendet der Client nie (sie folgt mit der
    // Abschlussvorbereitung, #384). Die globalen Zonen bleiben reine Intake.
    const dropTransfer = (files: File[]) => ({dataTransfer: {files, types: ['Files']}});

    it('zeigt beim Darüberziehen den Ablage-Hinweis; ein Wechsel auf ein Kind-Element blendet ihn nicht aus (Zähler)', () => {
        setAssets(asset({id: 1, documents: []}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const child = card.querySelector('.card-body') as HTMLElement;
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        expect(within(card).queryByTestId('ea-asset-drop-hint')).not.toBeInTheDocument();
        fireEvent.dragEnter(card, dropTransfer([file]));
        expect(within(card).getByTestId('ea-asset-drop-hint'))
            .toHaveTextContent('Beleg hier ablegen — wird hochgeladen und diesem Gut zugeordnet.');
        // Kind-Kreuzung: enter/leave auf dem Kind — der Zähler hält den Hinweis.
        fireEvent.dragEnter(child, dropTransfer([file]));
        fireEvent.dragLeave(child);
        expect(within(card).getByTestId('ea-asset-drop-hint')).toBeInTheDocument();
        fireEvent.dragLeave(card);
        expect(within(card).queryByTestId('ea-asset-drop-hint')).not.toBeInTheDocument();
    });

    it('lädt einen losgelassenen Beleg in EINEM Request mit asset_id hoch — ohne receipt_no und ohne Attach', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        expect(classifyEaIntakeFile).toHaveBeenCalledWith(file);
        // #398: Jahr und Monat aus purchase_date 2026-01-15; der
        // Anschaffungswert geht als erwarteter Betrag mit.
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file, year: 2026, month: 1, asset_id: 1, expected_amount_cents: 200000,
        });
        expect(vi.mocked(uploadEaDocument).mock.calls[0][0]).not.toHaveProperty('receipt_no');
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('rechnung.pdf wurde hochgeladen und diesem Gut zugeordnet; die Belegnummer folgt mit der Abschlussvorbereitung.');
    });

    // #400: die Karte braucht einen sichtbaren Einstieg für genau diesen
    // Upload — der Button startet dieselbe Pipeline wie der Drop.
    it('lädt über den sichtbaren Karten-Button denselben Upload mit asset_id hoch (#400)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');

        const uploadButton = within(card).getByText('Neuen Beleg hochladen');
        expect(uploadButton).toBeVisible();
        expect(uploadButton.closest('label')?.className).toContain('min-h-11');

        const file = new File(['%PDF-1.4'], 'karten-beleg.pdf', {type: 'application/pdf'});
        fireEvent.change(within(card).getByTestId('ea-asset-card-upload-1'), {target: {files: [file]}});

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        expect(classifyEaIntakeFile).toHaveBeenCalledWith(file);
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file, year: 2026, month: 1, asset_id: 1, expected_amount_cents: 200000,
        });
        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('karten-beleg.pdf wurde hochgeladen und diesem Gut zugeordnet; die Belegnummer folgt mit der Abschlussvorbereitung.');
    });

    it('weist eine unzulässige Datei am Karten-Button mit deutscher Meldung in der Karte ab (#400)', async () => {
        setAssets(asset({id: 1, documents: []}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');

        const file = new File(['txt'], 'notizen.txt', {type: 'text/plain'});
        fireEvent.change(within(card).getByTestId('ea-asset-card-upload-1'), {target: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
    });

    it('leitet Jahr und Monat aus dem Kaufdatum ab und meldet das Kaufjahr (#398)', async () => {
        // invoice_no/supplier_invoice_no existieren am Gut, dürfen aber nie
        // als receipt_no oder gar als Systemnummer gesendet werden (#384).
        setAssets(asset({
            id: 1, documents: [], purchase_date: '2024-03-15',
            invoice_no: 'ANG-2026-1', supplier_invoice_no: 'R-99',
        }));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        // #398: Kaufjahr 2024 statt Ansichtsjahr 2026, Monat 3 aus dem Kaufdatum.
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file, year: 2024, month: 3, asset_id: 1, expected_amount_cents: 200000,
        });
        expect(vi.mocked(uploadEaDocument).mock.calls[0][0]).not.toHaveProperty('receipt_no');
        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Der Beleg wird dem Kaufjahr 2024 zugeordnet.');
    });

    it('startet ohne gültiges Kaufdatum keinen Upload und meldet das in der Karte', async () => {
        setAssets(asset({id: 1, documents: [], purchase_date: 'kein-datum'}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Das Kaufdatum des Guts ist ungültig; die Datei wurde nicht hochgeladen.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('bucht eine markierte Einnahmen-Rechnung automatisch als Einnahme statt sie anzuhängen (#398/Q1)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'manual_invoice', invoice_number: 'RE-1', date: '2026-01-01',
            amount_cents: 10000, brand: 'test',
        } as never);
        vi.mocked(takeOverEaInvoice).mockResolvedValue({
            status: 'booked', entry_id: 5, document_id: 9, invoice_number: 'RE-1',
            amount_cents: 10000, year: 2026, month: 1, day: 1,
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(takeOverEaInvoice).toHaveBeenCalledWith(file));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('Die markierte Rechnung RE-1');
        expect(feedback).toHaveTextContent('wurde als Einnahme gebucht und nicht diesem Gut zugeordnet.');
    });

    it('meldet ein Replay der markierten Rechnung ehrlich in der Karte (#398)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'manual_invoice', invoice_number: 'RE-2', date: '2026-01-01',
            amount_cents: 5000, brand: 'test',
        } as never);
        vi.mocked(takeOverEaInvoice).mockResolvedValue({
            status: 'replay', entry_id: 5, document_id: 9, invoice_number: 'RE-2',
            amount_cents: 5000, year: 2026, month: 1, day: 1,
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Die Rechnung RE-2 war bereits als Einnahme gebucht; sie wurde nicht diesem Gut zugeordnet.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('zeigt den deutschen Serverfehler, wenn die Übernahme fehlschlägt (#398)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'manual_invoice', invoice_number: 'RE-3', date: '2026-01-01',
            amount_cents: 5000, brand: 'test',
        } as never);
        vi.mocked(takeOverEaInvoice).mockRejectedValue(new Error(
            'doppelte Nummer mit abweichenden Daten: Die bestehende Buchung bleibt unverändert.',
        ));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('doppelte Nummer mit abweichenden Daten');
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('weist ein signiertes Portal-Dokument in der Karte ab (#398)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_document',
            reason: 'fremder Beleg: Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.',
            fingerprint: {kind: 'monthly', year: 2026, month: 1, sha256: 'a'.repeat(64), pre_marker_sha256: 'b'.repeat(64)},
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'monatsbericht.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Das ist ein signiertes Portal-Dokument; bitte im Belege-Bereich hochladen, damit die Signatur zugeordnet wird.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('lädt eine signierte Monats-PDF automatisch hoch, ohne sie dem Gut zuzuordnen (#398)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_monthly',
            year: 2026,
            month: 11,
            document_name: 'Monatsbericht-2026-11.pdf',
            similar_documents: [],
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen und nicht diesem Gut zugeordnet.');
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('lädt eine signierte Monats-PDF bei ausschließlich schwachen #403-Treffern automatisch hoch und nennt die ähnliche Datei (#403)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_monthly',
            year: 2026,
            month: 11,
            document_name: 'Monatsbericht-2026-11.pdf',
            similar_documents: [{id: 5, original_name: 'Monatsbericht-2026-10.pdf', requires_choice: false}],
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen und nicht diesem Gut zugeordnet.');
        expect(feedback).toHaveTextContent('Hinweis: Die ähnliche Datei Monatsbericht-2026-10.pdf ist bereits vorhanden.');
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('weist eine signierte Monats-PDF mit auswahlpflichtigem #403-Treffer in der Karte ab und verweist in den Belege-Bereich (#403)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_monthly',
            year: 2026,
            month: 11,
            document_name: 'Monatsbericht-2026-11.pdf',
            similar_documents: [
                {id: 5, original_name: 'Monatsbericht-2026-10.pdf', requires_choice: false},
                {id: 6, original_name: 'Monatsbericht-2026-11.pdf', requires_choice: true},
            ],
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Für diese Monatsbericht-PDF gibt es einen ähnlichen Beleg; die Datei wurde nicht hochgeladen. Bitte laden Sie sie im Belege-Bereich hoch.');
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('zeigt einen #403-Duplikat-Hinweis in der Karten-Rückmeldung und lädt das Gut weiter hoch', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview',
            filename: 'beleg.pdf',
            mime: 'application/pdf',
            size: 8,
            booking_source: null,
            similar_documents: [{
                id: 5,
                original_name: 'bestehender-beleg.pdf',
                year: 2026,
                month: 4,
                receipt_no: 'R-403-5',
                size_bytes: 8,
                sha256_match: true,
                text_score: null,
                amount_cents: 14900,
                similarity: 'exact',
                reasons: ['sha256'],
                requires_choice: true,
                month_locked: false,
                linked_entry_ids: [],
                linked_entries: [],
            }],
        });
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('beleg.pdf wurde hochgeladen und diesem Gut zugeordnet');
        expect(feedback).toHaveTextContent('Hinweis: Die ähnliche Datei bestehender-beleg.pdf ist bereits vorhanden.');
        expect(classifyEaIntakeFile).toHaveBeenCalledWith(file);
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({file, asset_id: 1}));
    });

    it('weist eine Vorschau mit Marker-Fehler ab und zeigt den Grund (#398)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'rechnung.pdf', mime: 'application/pdf', size: 8,
            booking_source: null,
            reason_code: 'marker_modified',
            reason: 'Signatur verändert: Der Rechnungsmarker ist verändert oder nicht mehr gültig.',
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Signatur verändert: Der Rechnungsmarker ist verändert oder nicht mehr gültig.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('warnt bei abweichendem OCR-Betrag, meldet den Beleg aber als zugeordnet (#398)', async () => {
        setAssets(asset({id: 1, documents: [], cost_cents: 200000}));
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 12}, attached: true,
            ocr: {status: 'deviation', amount_cents: 150000, expected_amount_cents: 200000},
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('rechnung.pdf wurde hochgeladen und diesem Gut zugeordnet');
        expect(feedback).toHaveTextContent('Der erkannte Betrag weicht vom Anschaffungswert ab.');
    });

    it('warnt auch bei unklarer OCR mit abweichendem Gesamtbetrag (#398)', async () => {
        setAssets(asset({id: 1, documents: [], cost_cents: 200000}));
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 12}, attached: true,
            ocr: {status: 'unclear', amount_cents: 150000, expected_amount_cents: 200000},
        } as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('wurde hochgeladen und diesem Gut zugeordnet');
        expect(feedback).toHaveTextContent('Der erkannte Betrag weicht vom Anschaffungswert ab.');
    });

    it('sagt bei einem Gruppen-Gut, dass der Beleg dem Gut innerhalb der Gruppe zugeordnet ist (#398)', async () => {
        setAssets(asset({id: 1, documents: [], ea_asset_group_id: 7}));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        const feedback = await within(card).findByTestId('ea-asset-drop-feedback');
        expect(feedback).toHaveTextContent('wurde hochgeladen und diesem Gut zugeordnet');
        expect(feedback).toHaveTextContent('Der Beleg ist dem Gut innerhalb der Gruppe zugeordnet.');
        expect(feedback).not.toHaveTextContent('als Einnahme gebucht');
    });

    it('lehnt einen Drop auf einem ausgeschiedenen Gut ab — ohne Einstufung und Upload (#398)', async () => {
        setAssets(asset({id: 1, documents: [], status: 'disposed', disposed_on: '2026-06-30'}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.');
        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
    });

    it('sperrt den Anhänge-Picker bei einem ausgeschiedenen Gut (#398)', () => {
        setAssets(asset({id: 1, documents: [], status: 'disposed', disposed_on: '2026-06-30'}));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [receiptDocument],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        expect(within(card).getByRole('combobox', {name: 'Beleg zum Anhängen wählen'})).toBeDisabled();
        expect(within(card).getByRole('button', {name: 'Beleg anhängen'})).toBeDisabled();
        expect(within(card).getByText('Ausgeschiedene Güter erhalten keine Belege.')).toBeVisible();
    });

    it('lädt nicht hoch, wenn die Einstufung selbst fehlschlägt (Q5, sicherer Standard)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(classifyEaIntakeFile).mockRejectedValue(new Error('Netzfehler'));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Die Datei konnte nicht geprüft werden und wurde nicht hochgeladen.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('übergibt den Drop an den Fullpage-Ahnen: Overlay endet, kein zweiter Intake (R2/R4)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: true} as never);
        const rootEvents: string[] = [];
        const rootDropDefaultPrevented: boolean[] = [];
        renderPanel(
            <div
                onDragEnter={() => rootEvents.push('enter')}
                onDragOver={() => rootEvents.push('over')}
                onDragLeave={() => rootEvents.push('leave')}
                onDrop={(event) => {
                    rootEvents.push('drop');
                    rootDropDefaultPrevented.push(event.defaultPrevented);
                }}>
                <EaAssetsPanel year={2026} scope="business"/>
            </div>,
        );
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.dragEnter(card, dropTransfer([file]));
        fireEvent.dragOver(card, dropTransfer([file]));
        fireEvent.dragLeave(card);
        // R4: die Karte stoppt Enter/Over/Leave — die Wurzel zählt nichts mit.
        expect(rootEvents).toEqual([]);
        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        // R2: der Drop läuft weiter zum Ahnen, der ihn per defaultPrevented
        // als erledigt erkennt (kein zusätzlicher Intake).
        expect(rootEvents).toEqual(['drop']);
        expect(rootDropDefaultPrevented).toEqual([true]);
    });

    it('droppt innerhalb eines Dialogs in der Karte nicht hoch (R3)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, documents: [receiptDocument]}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');

        await user.click(within(card).getByTestId('ea-asset-document-preview-open'));
        const dialog = within(card).getByRole('dialog');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.dragOver(dialog, dropTransfer([file]));
        expect(within(card).queryByTestId('ea-asset-drop-hint')).not.toBeInTheDocument();
        fireEvent.drop(dialog, {dataTransfer: {files: [file]}});

        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(within(card).queryByTestId('ea-asset-drop-feedback')).not.toBeInTheDocument();
    });

    it('startet während eines laufenden Uploads keinen zweiten (R6)', async () => {
        setAssets(asset({id: 1, documents: []}));
        let resolveUpload: ((value: never) => void) | undefined;
        vi.mocked(uploadEaDocument).mockReturnValue(new Promise<never>((resolvePromise) => {
            resolveUpload = resolvePromise;
        }));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const first = new File(['%PDF-1.4'], 'eins.pdf', {type: 'application/pdf'});
        const second = new File(['%PDF-1.4'], 'zwei.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [first]}});
        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        fireEvent.drop(card, {dataTransfer: {files: [second]}});
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(classifyEaIntakeFile).toHaveBeenCalledTimes(1);

        resolveUpload?.({document: {id: 12}, attached: true} as never);
        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('eins.pdf wurde hochgeladen und diesem Gut zugeordnet');
    });

    it('weist mehr als eine Datei in der Karte ab, ohne hochzuladen (R8)', async () => {
        setAssets(asset({id: 1, documents: []}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const files = [
            new File(['%PDF-1.4'], 'eins.pdf', {type: 'application/pdf'}),
            new File(['%PDF-1.4'], 'zwei.pdf', {type: 'application/pdf'}),
        ];

        fireEvent.drop(card, {dataTransfer: {files}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Bitte legen Sie nur eine Datei ab.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('meldet attached:false ehrlich — hochgeladen, über „Beleg anhängen" zuordenbar (R7)', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 12}, attached: false} as never);
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Die Datei wurde hochgeladen, konnte aber nicht zugeordnet werden.');
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
    });

    it('weist eine Datei mit falschem Typ in der Karte ab, ohne hochzuladen', async () => {
        setAssets(asset({id: 1, documents: []}));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['hello'], 'notizen.txt', {type: 'text/plain'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
    });

    it('meldet einen fehlgeschlagenen Upload in der Karte, statt die Datei zu verschlucken', async () => {
        setAssets(asset({id: 1, documents: []}));
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('Netzfehler'));
        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);
        const card = assetCards().getByRole('article');
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        fireEvent.drop(card, {dataTransfer: {files: [file]}});

        expect(await within(card).findByTestId('ea-asset-drop-feedback'))
            .toHaveTextContent('Die Datei konnte nicht hochgeladen werden.');
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
    });

    it('benennt das Anhängen eindeutig und erklärt geteilte Belege (#215)', () => {
        setAssets(asset({documents: []}));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [receiptDocument],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        expect(within(card).getByRole('button', {name: 'Beleg anhängen'})).toBeVisible();
        expect(within(card).getByRole('option', {name: 'Beleg zum Anhängen wählen'})).toBeInTheDocument();
        expect(within(card).getByText('Ein Beleg kann mehreren Gütern derselben Rechnung zugeordnet sein.'))
            .toBeVisible();
    });

    it('kennzeichnet bereits zugeordnete Belege und lässt das Anhängen unverändert zu (#215)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            documents: [{id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'}],
        }));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [
                receiptDocument,
                {...receiptDocument, id: 8, receipt_no: 'R-8', original_name: 'frei.pdf'},
            ],
        }));
        vi.mocked(attachEaAssetDocument).mockResolvedValue({
            document: {id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'},
            already_linked: true,
        });

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const picker = assetCards().getByLabelText('Beleg zum Anhängen wählen');
        expect(within(picker).getByRole('option', {name: 'R-7 (bereits zugeordnet)'})).toBeInTheDocument();
        expect(within(picker).getByRole('option', {name: 'R-8'})).toBeInTheDocument();

        await user.selectOptions(picker, '7');
        await user.click(assetCards().getByRole('button', {name: 'Beleg anhängen'}));

        expect(attachEaAssetDocument).toHaveBeenCalledWith(1, 7);
    });

    it('löst einen verknüpften Beleg, ohne den Beleg selbst zu löschen (D-85)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            documents: [{id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'}],
        }));
        vi.mocked(detachEaAssetDocument).mockResolvedValue(undefined);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(assetCards().getByText('rechnung.pdf')).toBeVisible();
        await user.click(assetCards().getByRole('button', {name: 'Lösen'}));

        expect(detachEaAssetDocument).toHaveBeenCalledWith(1, 7);
    });

    it('öffnet den zugeordneten Beleg per Klick im selben Same-Origin-Dialog (#214)', async () => {
        const user = userEvent.setup();
        const open = vi.spyOn(window, 'open').mockImplementation(() => null);
        setAssets(asset({
            documents: [{id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'}],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        // #377/#387: Beleg-Controls stehen in der Karte unter den Aktionen.
        await user.click(assetCards().getByRole('button', {name: 'rechnung.pdf'}));

        const dialog = screen.getByRole('dialog', {name: 'Vorschau: rechnung.pdf'});
        const frame = within(dialog).getByTitle('Vorschau rechnung.pdf');
        expect(frame.tagName).toBe('IFRAME');
        expect(frame).toHaveAttribute('src', '/api/management/ea/documents/7/preview');
        expect(open).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', {name: 'Schließen'}));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        // #215: Lösen und Anhängen bleiben daneben unverändert bedienbar.
        expect(assetCards().getByRole('button', {name: 'Lösen'})).toBeVisible();
        expect(assetCards().getByRole('button', {name: 'Beleg anhängen'})).toBeVisible();
        expect(assetCards().getByText('Ein Beleg kann mehreren Gütern derselben Rechnung zugeordnet sein.'))
            .toBeVisible();
        open.mockRestore();
    });

    it('zeigt auch in der Karte einen Bildbeleg als Bild im Vorschau-Dialog (#214)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            documents: [{id: 8, receipt_no: null, original_name: 'scan.png', sha256: 'abc'}],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        await user.click(within(card).getByRole('button', {name: 'scan.png'}));

        const dialog = screen.getByRole('dialog', {name: 'Vorschau: scan.png'});
        expect(within(dialog).getByRole('img', {name: 'Belegvorschau scan.png'}))
            .toHaveAttribute('src', '/api/management/ea/documents/8/preview');
        expect(within(dialog).queryByTitle('Vorschau scan.png')).not.toBeInTheDocument();
    });

    it('verlangt eine Begründung für den einmaligen Wechsel zu linear (P5.3)', async () => {
        const user = userEvent.setup();
        setAssets(asset({method: 'degressive', degressive_rate: 3000}));
        vi.mocked(switchEaAssetToLinear).mockResolvedValue({asset: asset()});

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByRole('button', {name: 'Zu linear wechseln'}));
        const input = assetCards().getByRole('textbox', {name: 'Begründung'});
        await user.type(input, 'Wirtschaftlichkeitsprüfung 2026');
        await user.click(assetCards().getByRole('button', {name: 'Bestätigen'}));

        expect(switchEaAssetToLinear).toHaveBeenCalledWith(1, 2026, 'Wirtschaftlichkeitsprüfung 2026');
        expect(screen.getByTestId('ea-assets-panel')).toHaveTextContent(/Gebuchte Jahre bleiben unverändert/);
    });

    // #162: the reason field had only an sr-only label, and the button was
    // disabled below five characters without saying why. The visible label and
    // helper must explain the rule and stay linked to the input.
    it('erklärt die Fünf-Zeichen-Regel sichtbar und schaltet Bestätigen erst dann frei (#162)', async () => {
        const user = userEvent.setup();
        setAssets(asset({method: 'degressive', degressive_rate: 3000}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByRole('button', {name: 'Zu linear wechseln'}));

        const input = assetCards().getByRole('textbox', {name: 'Begründung'});
        const hint = assetCards().getByTestId('ea-asset-switch-reason-hint');
        const confirm = assetCards().getByRole('button', {name: 'Bestätigen'});
        expect(input).toHaveAttribute('placeholder', 'Mindestens 5 Zeichen');
        expect(input).toHaveAttribute('aria-describedby', hint.id);
        expect(hint).toHaveTextContent(/mindestens 5 Zeichen/i);
        expect(hint).toBeVisible();
        expect(confirm).toBeDisabled();

        await user.type(input, 'abcd');
        expect(confirm).toBeDisabled();
        await user.type(input, 'e');
        expect(confirm).toBeEnabled();
    });

    // #162: the API stores `degressive` (DepreciationCalculator::METHOD_DEGRESSIVE);
    // the panel compared the German literal, so the whole switch form was
    // unreachable for real responses.
    it('zeigt den Wechsel für die API-Methode „degressive" an (#162)', () => {
        setAssets(asset({
            method: 'degressive',
            degressive_rate: 3000,
            years: [plan({method: 'degressive'})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(assetCards().getByRole('button', {name: 'Zu linear wechseln'})).toBeVisible();
        expect(assetCards().getByTestId('ea-asset-method')).toHaveTextContent('degressiv');
    });

    it('zeigt die nicht blockierende Wechsel-Erinnerung (DEG-013)', () => {
        setAssets(asset({
            method: 'degressive',
            degressive_rate: 3000,
            switch_hint: {
                year: 2027,
                linear_cents: 84000,
                degressive_cents: 50400,
                advantage_cents: 33600,
            },
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(assetCards().getByText(/Wechsel zur linearen AfA ab Jahr 2027 empfohlen/)).toBeVisible();
        // #396: die Erinnerung blockiert nichts — und es gibt keinen
        // manuellen AfA-Buchungsknopf mehr, der blockiert werden könnte.
        expect(assetCards().queryByRole('button', {name: 'AfA buchen'})).not.toBeInTheDocument();
    });

    it('zeigt die DEG-Ausschlussmerkmale (DEG-006/007/008)', () => {
        setAssets(asset({
            is_used: true,
            is_immaterial: true,
            immaterial_exception: 'digitalisation',
            special_depreciation: true,
            is_electric_vehicle: true,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(assetCards().getByText('Gebraucht')).toBeVisible();
        expect(assetCards().getByText('Immateriell')).toBeVisible();
        expect(assetCards().getByText(/Ausnahme: Digitalisierung/)).toBeVisible();
        expect(assetCards().getByText('Sonder-AfA')).toBeVisible();
        expect(assetCards().getByText('Elektroauto')).toBeVisible();
    });

    it('setzt den Betriebsanteil für ausgewählte Anlagen nach Bestätigung sequenziell (Owner 2026-11-28)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        setAssets(
            asset({id: 1, name: 'Kamera A'}),
            asset({id: 2, name: 'Kamera B'}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const rowA = assetCards().getByText('Kamera A').closest('article') as HTMLElement;
        const rowB = assetCards().getByText('Kamera B').closest('article') as HTMLElement;
        await user.click(within(rowA).getByLabelText('Anlagegut auswählen'));
        await user.click(within(rowB).getByLabelText('Anlagegut auswählen'));
        expect(screen.getByTestId('ea-batch-count')).toHaveTextContent('2 ausgewählt');

        const share = screen.getByTestId('ea-batch-share');
        await user.clear(share);
        await user.type(share, '80');
        await user.click(screen.getByTestId('ea-batch-apply'));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Betriebsanteil für 2 Anlagen setzen?',
        }));
        // #394/H2: the confirm promises only the in-directory set — no
        // fictitious directory move.
        expect(confirmMock.mock.calls[0][0].message).toContain('80 %');
        expect(confirmMock.mock.calls[0][0].message).toContain('bleibt im Anlagenverzeichnis (50–100 %)');
        expect(confirmMock.mock.calls[0][0].message).not.toContain('gehören ins Anlagenverzeichnis');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(2));
        expect(updateEaAsset).toHaveBeenNthCalledWith(1, 1, expect.objectContaining({
            business_share: 80,
            is_nutzungseinlage: false,
        }));
        expect(updateEaAsset).toHaveBeenNthCalledWith(2, 2, expect.objectContaining({
            business_share: 80,
            is_nutzungseinlage: false,
        }));
        expect(screen.getByTestId('ea-assets-panel')).toHaveTextContent(/auf 80 % gesetzt/);
        // The batch writes bookings too — the month rail/year total must
        // refresh with the assets, not only after a reload.
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
    });

    // #394/H2: a cross-directory batch value is clamped out before it can be
    // applied — the apply button stays disabled and the band hint applies.
    it('klemmt den Batch auf das Verzeichnis-Band und nennt die Grenzen (#394/H2)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera A'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Kamera A').closest('article') as HTMLElement;
        await user.click(within(row).getByLabelText('Anlagegut auswählen'));

        const share = screen.getByTestId('ea-batch-share');
        expect(share).toHaveAttribute('min', '50');
        expect(share).toHaveAttribute('max', '100');
        await user.clear(share);
        await user.type(share, '40');

        expect(screen.getByTestId('ea-batch-apply')).toBeDisabled();
        expect(screen.getByTestId('ea-batch-share-hint')).toHaveTextContent('50–100 %');
        expect(share).toHaveAttribute('aria-invalid', 'true');
        expect(share).toHaveAttribute('aria-describedby', 'ea-batch-share-hint');
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    // #394/H1: exactly 50 % via batch sends the stored directory with it.
    it('sendet beim Batch auf genau 50 % den gespeicherten Verzeichniswert (#394/H1)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        setAssets(asset({id: 1, name: 'Grenz-Gut', business_share: 80, scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Grenz-Gut').closest('article') as HTMLElement;
        await user.click(within(row).getByLabelText('Anlagegut auswählen'));
        const share = screen.getByTestId('ea-batch-share');
        await user.clear(share);
        await user.type(share, '50');
        await user.click(screen.getByTestId('ea-batch-apply'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 50,
            scope: 'business',
            is_nutzungseinlage: false,
        })));
    });

    // #394/M4: at 0 % the batch says rein privat — no automatic Beleg claim.
    it('meldet beim Batch auf 0 % „rein privat – keine Buchung“ statt eines Belegs (#394/M4)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        setAssets(asset({
            id: 1, name: 'Privat-Gut', business_share: 30,
            scope: 'nutzungseinlage', is_nutzungseinlage: true,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Privat-Gut').closest('article') as HTMLElement;
        await user.click(within(row).getByLabelText('Anlagegut auswählen'));
        const share = screen.getByTestId('ea-batch-share');
        expect(share).toHaveAttribute('min', '0');
        expect(share).toHaveAttribute('max', '50');
        await user.clear(share);
        await user.type(share, '0');
        await user.click(screen.getByTestId('ea-batch-apply'));

        expect(confirmMock.mock.calls[0][0].message).toContain('Rein privat – keine Buchung');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 0,
            is_nutzungseinlage: true,
        })));
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent(/Rein privat – keine Buchung/));
        expect(screen.getByTestId('ea-assets-panel')).not.toHaveTextContent(/automatisch im Hintergrund erzeugt/);
    });

    it('setzt den Betriebsanteil nicht ohne Bestätigung (Owner 2026-11-28)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        setAssets(asset({id: 1, name: 'Kamera A'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Kamera A').closest('article') as HTMLElement;
        await user.click(within(row).getByLabelText('Anlagegut auswählen'));
        await user.click(screen.getByTestId('ea-batch-apply'));

        expect(confirmMock).toHaveBeenCalled();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('verhindert die Auswahl gebuchter Anlagen bei der Batch-Änderung (Owner 2026-11-28)', () => {
        setAssets(asset({id: 1, name: 'Gebuchtes Gut', years: [plan({ea_entry_id: 5})]}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Gebuchtes Gut').closest('article') as HTMLElement;
        expect(within(row).getByLabelText('Anlagegut auswählen')).toBeDisabled();
    });

    it('rendert eine Karte je Anlagegut mit Werten, Status und Auswahl im ein- bis zweispaltigen Raster (#154, #387)', () => {
        setAssets(
            asset({id: 1, name: 'Kamera A'}),
            asset({id: 2, name: 'Kamera B'}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        // Owner 2026-12-10 (#387): cards only — one column narrow, two when
        // wide (`xl` so 1536 px definitely gets two); no table anywhere.
        expect(screen.getByTestId('ea-assets-cards'))
            .toHaveClass('grid', 'grid-cols-1', 'xl:grid-cols-2');
        expect(screen.queryByTestId('ea-assets-table')).not.toBeInTheDocument();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();

        const cards = assetCards().getAllByRole('article');
        expect(cards).toHaveLength(2);
        const first = within(cards[0]!);
        expect(first.getByRole('heading', {name: 'Kamera A'})).toBeVisible();
        expect(first.getByText('Abschreibung')).toBeVisible();
        expect(first.getByText('linear, 10 Jahre')).toBeVisible();
        expect(first.getByText('AfA 2026')).toBeVisible();
        // AN-11: Restbuchwert nach der AfA des gewählten Jahres (Planzeile
        // book_value_cents 180000 = 1.800,00 €).
        expect(first.getByText('Restbuchwert 2026')).toBeVisible();
        expect(first.getByTestId('ea-asset-book-value')).toHaveTextContent(/1\.800,00/);
        expect(first.getByTestId('ea-asset-status')).toHaveTextContent('Offen');
        const selectCheckbox = first.getByLabelText('Anlagegut auswählen');
        expect(selectCheckbox).toBeEnabled();
        // F3: 44-px-Tap-Target per Label-Wrapper, die Box selbst bleibt klein.
        expect(selectCheckbox.parentElement?.tagName).toBe('LABEL');
        expect(selectCheckbox.parentElement).toHaveClass('inline-flex', 'size-11', '-m-3');
        expect(first.getByRole('button', {name: 'Bearbeiten'})).toBeVisible();
        expect(first.getByLabelText('Beleg zum Anhängen wählen')).toBeInTheDocument();
    });

    it('hält die Karten-Aktionen ohne nowrap umbruchfähig und die Belege in derselben Karte (#373, #377, #387)', () => {
        setAssets(asset({id: 1, name: 'Kamera A'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const actions = assetCards().getByTestId('ea-asset-actions');
        // The card action row wraps; `whitespace-nowrap` on the stack would
        // clip the labels instead of letting them wrap.
        expect(actions).toHaveClass('flex-row', 'flex-wrap');
        expect(actions).not.toHaveClass('whitespace-nowrap');

        // Die Beleg-Zuordnung steht in der Karte selbst unter den Aktionen.
        const card = assetCards().getByText('Kamera A').closest('article') as HTMLElement;
        expect(within(card).getByTestId('ea-asset-documents')).toBeInTheDocument();
        expect(within(card).getByLabelText('Beleg zum Anhängen wählen')).toBeInTheDocument();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('wählt ein Anlagegut über die Karte für die Batch-Änderung aus (#154)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera A'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        await user.click(within(card).getByLabelText('Anlagegut auswählen'));

        expect(screen.getByTestId('ea-batch-count')).toHaveTextContent('1 ausgewählt');
        expect(screen.getByTestId('ea-batch-apply')).toBeEnabled();
    });

    it('öffnet den Bearbeiten-Dialog aus der Karte (#154)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera A'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(within(assetCards().getByRole('article')).getByRole('button', {name: 'Bearbeiten'}));

        const dialog = await screen.findByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Kamera A');
    });

    it('hängt einen Beleg aus der Karte an (#154)', async () => {
        const user = userEvent.setup();
        setAssets(asset({documents: []}));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [receiptDocument],
        }));
        vi.mocked(attachEaAssetDocument).mockResolvedValue({
            document: {id: 7, receipt_no: 'R-7', original_name: 'rechnung.pdf', sha256: 'abc'},
            already_linked: false,
        });

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        await user.selectOptions(within(card).getByLabelText('Beleg zum Anhängen wählen'), '7');
        await user.click(within(card).getByRole('button', {name: 'Beleg anhängen'}));

        expect(attachEaAssetDocument).toHaveBeenCalledWith(1, 7);
    });

    it('zeigt die volle Nummer des Belegs der Nutzungseinlage in der kompakten Aktions-Schaltfläche ohne Hover-Zwang (#242, #373, UI-Review)', () => {
        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            years: [plan({
                scope: 'nutzungseinlage',
                nutzungseinlage_beleg_no: 'EB-2026-123456',
                nutzungseinlage_beleg_cents: 4273,
                nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const badge = assetCards().getByTestId('ea-asset-status-action');
        // Die ganze Nummer steht sichtbar in der Schaltfläche, nicht nur im Tooltip.
        expect(badge).toHaveTextContent(/^Beleg der Nutzungseinlage EB-2026-123456$/);
        expect(badge).toHaveAttribute('title', expect.stringContaining('Beleg der Nutzungseinlage EB-2026-123456'));
        // UI-Review: kompakte Aktions-Schaltfläche (btn-Chrom) statt Badge-Pille —
        // btn-outline btn-success btn-xs wie die Karten-Aktionen, kein badge/nowrap-Stretch.
        expect(badge.tagName).toBe('BUTTON');
        expect(badge).toHaveAttribute('type', 'button');
        expect(assetCards().getByRole('button', {name: 'Beleg der Nutzungseinlage EB-2026-123456'})).toBe(badge);
        expect(badge).toHaveClass('btn', 'btn-outline', 'btn-success', 'btn-xs');
        // NE-06: das 44-px-Tap-Target unter md ist gepinnt — fiele `min-h-11`
        // weg, muss dieser Test rot werden.
        expect(badge).toHaveClass('min-h-11', 'md:min-h-0');
        expect(badge).not.toHaveClass('badge', 'badge-success', 'whitespace-nowrap', 'w-16', 'max-w-20', 'break-words', 'truncate');
        expect(badge.querySelector('.truncate')).toBeNull();
        // Führendes Icon ist dekorativ und ändert den Namen nicht.
        expect(badge.querySelector('[aria-hidden="true"]')).not.toBeNull();
    });

    // AN-19 ersetzt die F2/F6-Einzeiligkeit: Badges dürfen auf schmalen Karten umbrechen.
    it('lässt Entnahme- und Linear-Badges umbrechen statt einzeilig zu zwingen (AN-19)', () => {
        setAssets(asset({
            id: 1,
            name: 'Betrieb-Gut',
            business_share: 60,
            switched_to_linear_at: '2026-06-01T00:00:00Z',
            years: [plan({private_use_percent: 40, private_use_cents: 8000})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const status = assetCards().getByTestId('ea-asset-status');
        const entnahme = within(status).getByText('Entnahme fehlt');
        const linear = within(status).getByText('Linear (fest)');
        for (const label of [entnahme, linear]) {
            // AN-19: keine Breiten-Kappe, kein Truncate — aber Umbruch erlaubt
            // (whitespace-normal), der Title bleibt.
            expect(label).toHaveClass('whitespace-normal', 'h-auto', 'text-left');
            expect(label).not.toHaveClass('whitespace-nowrap', 'max-w-20', 'truncate');
            expect(label.querySelector('.truncate')).toBeNull();
        }
        expect(entnahme).toHaveAttribute('title');
        expect(linear).toHaveAttribute('title');
    });

    // AN-18: lange Belegnamen brechen in der Karte um (voll sichtbar) statt
    // abgeschnitten nur im `title` zu stehen.
    it('bricht lange Belegnamen in der Karte um statt sie abzuschneiden (AN-18)', () => {
        const longName = 'rechnung-mit-sehr-langem-dateinamen-2026.pdf';
        setAssets(asset({
            documents: [{id: 7, receipt_no: 'R-7', original_name: longName, sha256: 'abc'}],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const documentName = assetCards().getByText(longName);
        expect(documentName).toHaveClass('break-all', 'whitespace-normal');
        expect(documentName).not.toHaveClass('truncate');
        expect(documentName).toHaveAttribute('title', longName);
    });

    // #113, Owner 2026-12-10: Anteil je Anlagegut — gespeichert während der
    // Eingabe (Debounce 600 ms, Blur-Flush), Zustand in der Karte, keine
    // Vorschau, keine Bestätigung, kein Knopf außerhalb der Karte.
    it('begrenzt den Anteil je Karte auf das Verzeichnis und blendet gebuchte Güter aus (#113)', () => {
        setAssets(
            asset({id: 1, name: 'Betrieb-Kamera', scope: 'business'}),
            asset({id: 2, name: 'Gebuchtes Gut', scope: 'business', years: [plan({status: 'booked'})]}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const businessCard = assetCards().getByText('Betrieb-Kamera').closest('article') as HTMLElement;
        const businessInput = within(businessCard).getByTestId('ea-asset-share-input');
        // D-131/#289: genau 50 % liegt in beiden Verzeichnissen.
        expect(businessInput).toHaveAttribute('min', '50');
        expect(businessInput).toHaveAttribute('max', '100');
        expect(businessInput).toHaveAttribute('step', '5');

        const bookedCard = assetCards().getByText('Gebuchtes Gut').closest('article') as HTMLElement;
        expect(within(bookedCard).queryByTestId('ea-asset-share-input')).not.toBeInTheDocument();
        expect(within(bookedCard).getByTestId('ea-asset-share-unavailable'))
            .toHaveAttribute('title', 'Gebuchte Jahre bleiben unverändert');
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('hält private Anteile bei 0–50 % und speichert ungültige Werte nie (#113/D-130)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Privat-Kamera', scope: 'nutzungseinlage', is_nutzungseinlage: true, business_share: 30}));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const card = assetCards().getByText('Privat-Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        expect(input).toHaveAttribute('min', '0');
        expect(input).toHaveAttribute('max', '50');

        await user.clear(input);
        await user.type(input, '55');

        expect(within(card).getByTestId('ea-asset-share-error')).toHaveTextContent('0–50 % in 5-%-Schritten');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Nicht gespeichert');

        // Auch das Verlassen des Feldes speichert einen ungültigen Wert nie.
        await user.tab();
        expect(updateEaAsset).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ea-share-simulation-run')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-share-simulation-preview')).not.toBeInTheDocument();
    });

    it('speichert einen gültigen Anteil während der Eingabe und zeigt den Zustand in der Karte (#113, Owner 2026-12-10)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');

        // AN-06: gültiger Entwurf wartet auf den Debounce — dritter Zustand
        // statt „Nicht gespeichert"; gespeichert wird erst danach.
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');
        expect(updateEaAsset).not.toHaveBeenCalled();

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            name: 'Kamera',
            supplier: 'Händler',
            purchase_date: '2026-01-15',
            cost_cents: 200000,
            useful_life_years: 10,
            business_share: 55,
            method: 'linear',
            is_nutzungseinlage: false,
        }));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
        expect(input).toHaveValue(55);

        // Kein Bestätigungsdialog, keine Vorschau, kein externer Speicherknopf.
        expect(confirmMock).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ea-share-simulation-preview')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Änderungen speichern'})).not.toBeInTheDocument();
    });

    // #394/H1: a business asset reaching exactly 50 % via the card input
    // sends its stored directory, or the backend derives Nutzungseinlage
    // and 422s the save.
    it('sendet beim Kartenwechsel auf genau 50 % den Verzeichniswert (#394/H1)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Grenz-Kamera', scope: 'business', business_share: 80})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Grenz-Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '50');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 50,
            scope: 'business',
            is_nutzungseinlage: false,
        }));
    });

    // #394/M3: a per-field share save still in flight when the switch to
    // linear lands must not reclaim the saved baseline afterwards — its
    // snapshot carries the old degressive method. Re-entering the same
    // value after the switch must save again.
    it('lässt einen veralteten Anteils-Flug nach dem Wechsel zu linear nicht den Speicherstand übernehmen (#394/M3)', async () => {
        const user = userEvent.setup();
        const {calls} = serveDeferredAssets([asset({
            id: 1, name: 'Degressiv-Gut', scope: 'business',
            method: 'degressive', degressive_rate: 3000,
        })]);
        vi.mocked(switchEaAssetToLinear).mockResolvedValue({asset: asset()});

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Degressiv-Gut').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '60');

        // Leaving the field flushes the save — the PUT is in flight (deferred).
        await user.click(within(card).getByRole('button', {name: 'Zu linear wechseln'}));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({id: 1, businessShare: 60});

        await user.type(within(card).getByRole('textbox', {name: 'Begründung'}), 'Wirtschaftlichkeitsprüfung');
        await user.click(within(card).getByRole('button', {name: 'Bestätigen'}));
        await waitFor(() => expect(switchEaAssetToLinear).toHaveBeenCalledWith(1, 2026, 'Wirtschaftlichkeitsprüfung'));

        // The stale flight settles only now, after the switch reconciled.
        calls[0]!.settle();
        await new Promise<void>((resolve) => { setTimeout(resolve, 50); });

        // Baseline is the pre-switch share again: 60 must save once more.
        await user.clear(input);
        await user.type(input, '60');
        await waitFor(() => expect(calls).toHaveLength(2), {timeout: 3000});
        expect(calls[1]).toMatchObject({id: 1, businessShare: 60});
    });

    // #388 F5: überschreibt der Bearbeiten-Dialog den Anteil, darf die Karte
    // den älteren per-field-Stand nicht weiter als „Gespeichert" behaupten —
    // und der alte Wert muss danach wieder speichern können.
    it('behält den Speicherstand nach einer Anteilsänderung über den Bearbeiten-Dialog wahrheitsgemäß (#388 F5)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        await user.clear(input);
        await user.type(input, '55');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});

        // Der Bearbeiten-Dialog schreibt den Anteil auf 70 um.
        await user.click(within(card).getByRole('button', {name: 'Bearbeiten'}));
        const dialog = await screen.findByTestId('ea-asset-edit-dialog');
        const dialogShare = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(dialogShare).toHaveValue(55);
        await user.clear(dialogShare);
        await user.type(dialogShare, '70');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(2), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenLastCalledWith(1, expect.objectContaining({business_share: 70}));
        await waitFor(() => expect(screen.queryByTestId('ea-asset-edit-dialog')).not.toBeInTheDocument());

        // Serverstand ist 70: kein falsches „Gespeichert" für den alten 55er-Stand.
        expect(state()).not.toHaveTextContent('Gespeichert');
        expect(input).toHaveValue(70);

        // 55 erneut eingeben feuert wieder einen PUT — erst danach „Gespeichert".
        await user.clear(input);
        await user.type(input, '55');
        expect(state()).toHaveTextContent('Speichern folgt …');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(3), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenLastCalledWith(1, expect.objectContaining({business_share: 55}));
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});
        expect(input).toHaveValue(55);
    });

    it('speichert eine Nutzungseinlage während der Eingabe ohne manuellen Buchungsschritt (#372, #377)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({
            id: 1, name: 'Privat-Kamera', scope: 'nutzungseinlage',
            is_nutzungseinlage: true, business_share: 30,
        })]);

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);
        const card = assetCards().getByText('Privat-Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '50');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 50,
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
        }));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
        expect(input).toHaveValue(50);
        // Kein manueller Buchungsschritt — die Automatik läuft im Hintergrund.
        expect(within(card).queryByRole('button', {name: 'Nutzungseinlage buchen'})).not.toBeInTheDocument();
    });

    // #376: der Plan einer Nutzungseinlage endet vor dem gewählten Jahr.
    // Die Zeile wird erst beim Speichern angelegt; die Eingabe muss schon
    // jetzt möglich sein und während der Eingabe speichern.
    it('ermöglicht das Speichern während der Eingabe für eine Nutzungseinlage ohne Zeile im gewählten Jahr (#376)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({
            id: 1,
            name: 'Canon 85mm inkl. Gegenlichtblende',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 0,
            purchase_date: '2021-12-08',
            cost_cents: 26670,
            useful_life_years: 5,
            years: [
                plan({year: 2021, depreciation_cents: 5334}),
                plan({year: 2022, depreciation_cents: 5334}),
                plan({year: 2023, depreciation_cents: 5334}),
                plan({year: 2024, depreciation_cents: 5334}),
                plan({year: 2025, depreciation_cents: 5334}),
            ],
        })]);

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const card = assetCards().getByText('Canon 85mm inkl. Gegenlichtblende').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        expect(input).toBeEnabled();
        expect(within(card).getByTestId('ea-asset-share-create-hint'))
            .toHaveTextContent('Für dieses Jahr wird die Nutzungseinlage beim Speichern angelegt');

        await user.clear(input);
        await user.type(input, '50');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 50,
            is_nutzungseinlage: true,
        }));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
    });

    it('speichert nur die geänderte Anlage während der Eingabe und revalidiert SWR (#113)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([
            asset({id: 1, name: 'Kamera A', scope: 'business'}),
            asset({id: 2, name: 'Kamera B', scope: 'business', business_share: 60}),
        ]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera A').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 55,
            is_nutzungseinlage: false,
        }));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
        expect(input).toHaveValue(55);
        expect(confirmMock).not.toHaveBeenCalled();
    });

    it('spült einen ausstehenden Speicher beim Verlassen des Feldes sofort und nur einmal (Owner 2026-12-10)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        // Tab before the 600 ms debounce elapses: the pending save fires now.
        await user.tab();
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({business_share: 55}));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});

        // A second blur with the already-saved value is a no-op (no double PUT).
        await user.click(input);
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);
    });

    it('zeigt den Servergrund eines abgelehnten Speicherns in der Karte und behält den Entwurf (#113)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);
        vi.mocked(updateEaAsset).mockRejectedValue(new Error(
            'Der Anschaffungsmonat (01/2026) ist abgeschlossen oder signiert. Der Anteil kann dort nicht geändert werden; signierte Monate bleiben unverändert.',
        ));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');

        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Anschaffungsmonat (01/2026)'), {timeout: 3000});
        expect(within(card).getByTestId('ea-asset-share-state')).not.toHaveTextContent('Gespeichert');
        // Der Entwurf bleibt stehen; Verlassen des Feldes versucht erneut.
        expect(input).toHaveValue(55);
        await user.tab();
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(2), {timeout: 3000});
    });

    it('feuert einen während des Flugs zurückgenommenen Wert nicht nach dessen Abschluss (#388 NEW-5)', async () => {
        const user = userEvent.setup();
        const {calls, shares} = serveDeferredAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        // A=55 in flight (deferred), via the blur flush.
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(1), {timeout: 3000});
        expect(calls[0]!.businessShare).toBe(55);
        expect(state()).toHaveTextContent('Wird gespeichert');

        // B=70 typed during the flight and flushed: queued behind A, no PUT yet.
        await user.click(input);
        await user.clear(input);
        await user.type(input, '70');
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);

        // Revert to A before A lands: the queued B is invalidated.
        await user.click(input);
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);

        calls[0]!.settle();
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});
        await new Promise((resolve) => { setTimeout(resolve, 150); });

        // Exactly one PUT total (A); no B PUT lands after the flight resolves.
        expect(updateEaAsset).toHaveBeenCalledTimes(1);
        expect(calls).toHaveLength(1);
        expect(shares.get(1)).toBe(55);
        expect(input).toHaveValue(55);
    });

    it('feuert einen während des Flugs gelöschten Wert nicht nach dessen Abschluss (#388 NEW-5)', async () => {
        const user = userEvent.setup();
        const {calls, shares} = serveDeferredAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        // A=55 in flight, B=70 queued behind it.
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(1), {timeout: 3000});
        await user.click(input);
        await user.clear(input);
        await user.type(input, '70');
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);

        // Clearing the field invalidates the queued B.
        await user.click(input);
        await user.clear(input);
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);

        calls[0]!.settle();
        await waitFor(() => expect(state()).toHaveTextContent('Nicht gespeichert'), {timeout: 3000});
        await new Promise((resolve) => { setTimeout(resolve, 150); });

        expect(updateEaAsset).toHaveBeenCalledTimes(1);
        expect(shares.get(1)).toBe(55);
        expect((input as HTMLInputElement).value).toBe('');
        expect(state()).not.toHaveTextContent('Gespeichert');
    });

    it('lässt keinen Einzel-Speicher nach dem Batch-Setzen landen (#388 NEW-5)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        const {calls, shares} = serveDeferredAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');

        // A=55 in flight, B=70 queued behind it.
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(1), {timeout: 3000});
        await user.click(input);
        await user.clear(input);
        await user.type(input, '70');
        await user.tab();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);

        // Batch 80 for the same asset: its PUT is the second call.
        await user.click(within(card).getByLabelText('Anlagegut auswählen'));
        const batchShare = screen.getByTestId('ea-batch-share');
        await user.clear(batchShare);
        await user.type(batchShare, '80');
        await user.click(screen.getByTestId('ea-batch-apply'));
        await waitFor(() => expect(calls).toHaveLength(2), {timeout: 3000});
        expect(calls[1]!.businessShare).toBe(80);

        // A lands after the batch started: no queued B PUT may follow it.
        calls[0]!.settle();
        await new Promise((resolve) => { setTimeout(resolve, 150); });
        expect(updateEaAsset).toHaveBeenCalledTimes(2);
        expect(calls).toHaveLength(2);

        // The batch PUT settles last and stays the persisted value.
        calls[1]!.settle();
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent(/auf 80 % gesetzt/), {timeout: 3000});
        await waitFor(() => expect(input).toHaveValue(80), {timeout: 3000});
        await new Promise((resolve) => { setTimeout(resolve, 150); });

        expect(updateEaAsset).toHaveBeenCalledTimes(2);
        expect(calls.map((call) => call.businessShare)).toEqual([55, 80]);
        expect(shares.get(1)).toBe(80);
    });

    it('schreibt einen früher gespeicherten Anteil nach dem Batch-Setzen erneut (#388 NEW-6)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        // Per-field save 55.
        await user.clear(input);
        await user.type(input, '55');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});

        // Batch overwrite to 70.
        await user.click(within(card).getByLabelText('Anlagegut auswählen'));
        const batchShare = screen.getByTestId('ea-batch-share');
        await user.clear(batchShare);
        await user.type(batchShare, '70');
        await user.click(screen.getByTestId('ea-batch-apply'));
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(2), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenNthCalledWith(2, 1, expect.objectContaining({business_share: 70}));
        await waitFor(() => expect(input).toHaveValue(70), {timeout: 3000});

        // Re-entering 55 must save again: after the batch it is no longer
        // the persisted baseline, and the card must not claim „Gespeichert".
        await user.clear(input);
        await user.type(input, '55');
        expect(state()).toHaveTextContent('Speichern folgt …');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(3), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenNthCalledWith(3, 1, expect.objectContaining({business_share: 55}));
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});
    });

    it('setzt role="alert" nur, solange der Fehlertext selbst angezeigt wird (#388 NEW-7)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);
        vi.mocked(updateEaAsset).mockRejectedValue(new Error(
            'Der Anschaffungsmonat (01/2026) ist abgeschlossen.',
        ));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        await user.clear(input);
        await user.type(input, '55');
        await waitFor(() => expect(state())
            .toHaveTextContent('Anschaffungsmonat (01/2026)'), {timeout: 3000});
        expect(state()).toHaveAttribute('role', 'alert');

        // Editing away from the failed value: the span shows the unsaved
        // draft state, so it must no longer announce as an alert.
        await user.clear(input);
        await user.type(input, '60');
        expect(state()).toHaveTextContent('Speichern folgt …');
        expect(state()).not.toHaveAttribute('role', 'alert');
        expect(state()).toHaveAttribute('role', 'status');
    });

    // PUT sequence asserted below: 55 (A, batch-superseded) → 80 (batch) →
    // 55 (B, replacement flight) → 60 (C, queued behind B).
    it('lässt einen abgelösten Flug mit gleichem Wert nicht in den Ersatzflug eingreifen — PUT-Folge 55→80→55→60 (#388 NEW-8)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        const {calls, shares} = serveDeferredAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const state = () => within(card).getByTestId('ea-asset-share-state');

        // Flight A=55 (deferred), started via the blur flush.
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(1), {timeout: 3000});
        expect(calls[0]!.businessShare).toBe(55);

        // The batch (80) supersedes A and completes.
        await user.click(within(card).getByLabelText('Anlagegut auswählen'));
        const batchShare = screen.getByTestId('ea-batch-share');
        await user.clear(batchShare);
        await user.type(batchShare, '80');
        await user.click(screen.getByTestId('ea-batch-apply'));
        await waitFor(() => expect(calls).toHaveLength(2), {timeout: 3000});
        expect(calls[1]!.businessShare).toBe(80);
        calls[1]!.settle();
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent(/auf 80 % gesetzt/), {timeout: 3000});
        await waitFor(() => expect(input).toHaveValue(80), {timeout: 3000});

        // Flight B re-enters A's value (55) as a new deferred flight.
        await user.clear(input);
        await user.type(input, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(3), {timeout: 3000});
        expect(calls[2]!.businessShare).toBe(55);
        expect(state()).toHaveTextContent('Wird gespeichert');

        // C=60 queued behind B via the blur-flush path.
        await user.click(input);
        await user.clear(input);
        await user.type(input, '60');
        await user.tab();
        expect(calls).toHaveLength(3);

        // A settles last-but-one: same value, different flight. It must not
        // set „Gespeichert" prematurely, delete B's marker or fire C in
        // parallel.
        calls[0]!.settle();
        await new Promise((resolve) => { setTimeout(resolve, 150); });
        expect(state()).toHaveTextContent('Wird gespeichert');
        expect(state()).not.toHaveTextContent('Gespeichert');
        expect(calls).toHaveLength(3);
        // B's marker is intact: flushing C again only re-queues it.
        await user.click(input);
        await user.tab();
        expect(calls).toHaveLength(3);

        // Settling B fires C exactly once, after B.
        calls[2]!.settle();
        await waitFor(() => expect(calls).toHaveLength(4), {timeout: 3000});
        expect(calls.map((call) => call.businessShare)).toEqual([55, 80, 55, 60]);

        calls[3]!.settle();
        await waitFor(() => expect(state()).toHaveTextContent('Gespeichert'), {timeout: 3000});
        await waitFor(() => expect(input).toHaveValue(60), {timeout: 3000});
        await new Promise((resolve) => { setTimeout(resolve, 150); });

        expect(updateEaAsset).toHaveBeenCalledTimes(4);
        expect(calls.map((call) => call.businessShare)).toEqual([55, 80, 55, 60]);
        expect(shares.get(1)).toBe(60);
    });

    it('lässt Entwurf und Queue eines nicht ausgewählten Guts beim Batch unberührt (#388 NEW-9)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        const {calls, shares} = serveDeferredAssets([
            asset({id: 1, name: 'Kamera S', scope: 'business'}),
            asset({id: 2, name: 'Kamera U', scope: 'business'}),
        ]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const cardS = assetCards().getByText('Kamera S').closest('article') as HTMLElement;
        const cardU = assetCards().getByText('Kamera U').closest('article') as HTMLElement;
        const inputS = within(cardS).getByTestId('ea-asset-share-input');
        const inputU = within(cardU).getByTestId('ea-asset-share-input');
        const stateU = () => within(cardU).getByTestId('ea-asset-share-state');

        // U: flight 55 (deferred) with 70 queued behind it.
        await user.clear(inputU);
        await user.type(inputU, '55');
        await user.tab();
        await waitFor(() => expect(calls).toHaveLength(1), {timeout: 3000});
        expect(calls[0]!.id).toBe(2);
        expect(calls[0]!.businessShare).toBe(55);
        await user.click(inputU);
        await user.clear(inputU);
        await user.type(inputU, '70');
        await user.tab();
        expect(calls).toHaveLength(1);

        // Batch 80 applies to S only and completes.
        await user.click(within(cardS).getByLabelText('Anlagegut auswählen'));
        const batchShare = screen.getByTestId('ea-batch-share');
        await user.clear(batchShare);
        await user.type(batchShare, '80');
        await user.click(screen.getByTestId('ea-batch-apply'));
        await waitFor(() => expect(calls).toHaveLength(2), {timeout: 3000});
        expect(calls[1]!.id).toBe(1);
        expect(calls[1]!.businessShare).toBe(80);
        calls[1]!.settle();
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent(/auf 80 % gesetzt/), {timeout: 3000});
        await waitFor(() => expect(inputS).toHaveValue(80), {timeout: 3000});

        // U is untouched by the batch: draft, saving state and queue stand.
        expect(inputU).toHaveValue(70);
        expect(stateU()).toHaveTextContent('Wird gespeichert');

        // U's flight settles: the queued 70 fires exactly once, after it.
        calls[0]!.settle();
        await waitFor(() => expect(calls).toHaveLength(3), {timeout: 3000});
        expect(calls.map((call) => [call.id, call.businessShare]))
            .toEqual([[2, 55], [1, 80], [2, 70]]);

        calls[2]!.settle();
        await waitFor(() => expect(stateU()).toHaveTextContent('Gespeichert'), {timeout: 3000});
        await waitFor(() => expect(inputU).toHaveValue(70), {timeout: 3000});
        await new Promise((resolve) => { setTimeout(resolve, 150); });

        expect(updateEaAsset).toHaveBeenCalledTimes(3);
        expect(calls.filter((call) => call.id === 2).map((call) => call.businessShare))
            .toEqual([55, 70]);
        expect(shares.get(1)).toBe(80);
        expect(shares.get(2)).toBe(70);
    });

    it('verwirft einen Anteilsentwurf beim Jahreswechsel, ohne zu speichern (#113)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Kamera',
            scope: 'business',
            years: [plan(), plan({year: 2027})],
        }));

        const {rerender} = renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        rerender(panelTree(<EaAssetsPanel year={2027} scope="business"/>));

        // Kein Effekt, kein Geist pinnt den Entwurf ans neue Jahr: er ist weg,
        // und sein ausstehendes Debounce darf nie feuern.
        const nextCard = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        expect(within(nextCard).getByTestId('ea-asset-share-input')).toHaveValue(100);
        expect(within(nextCard).getByTestId('ea-asset-share-state')).toHaveTextContent('');
        await new Promise((resolve) => { setTimeout(resolve, 700); });
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('speichert ein degressives Gut mit dem Draht-Wert während der Eingabe (#113)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({
            id: 1, name: 'Degressiv', scope: 'business', method: 'degressive', degressive_rate: 25,
        })]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Degressiv').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '55');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        // `degressive` ist der Draht-Wert (#162); `degressiv` wäre ein
        // unbekannter Modus und würde das Speichern verfälschen.
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            method: 'degressive',
            degressive_rate: 25,
            business_share: 55,
        }));
    });

    it('zeigt keine Sammelgrenze und keine Vorschau-Leiste mehr (#113, Owner 2026-12-10)', () => {
        setAssets(
            asset({id: 1, name: 'Gut 1', scope: 'business'}),
            asset({id: 2, name: 'Gut 2', scope: 'business'}),
            asset({id: 3, name: 'Gut 3', scope: 'business'}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        for (const input of assetCards().getAllByTestId('ea-asset-share-input')) {
            fireEvent.change(input, {target: {value: '55'}});
        }

        expect(screen.queryByTestId('ea-share-changed-count')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-share-changed-limit')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-share-simulation-run')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Änderungen speichern'})).not.toBeInTheDocument();
    });

    it('speichert den Anteil aus der Karte während der Eingabe (#113)', async () => {
        const user = userEvent.setup();
        serveStatefulAssets([asset({id: 1, name: 'Kamera', scope: 'business'})]);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByRole('article');
        const input = within(card).getByTestId('ea-asset-share-input');
        // D-131/#289: das betriebliche Band beginnt bei 50 %.
        expect(input).toHaveAttribute('min', '50');
        expect(input).toHaveAttribute('max', '100');
        expect(input).toHaveAttribute('step', '5');

        await user.clear(input);
        await user.type(input, '10');
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input).toHaveAttribute('aria-describedby', 'ea-asset-share-error-card-1');
        expect(within(card).getByTestId('ea-asset-share-error'))
            .toHaveTextContent('50–100 % in 5-%-Schritten');

        await user.clear(input);
        await user.type(input, '55');
        expect(input).toHaveAttribute('aria-invalid', 'false');
        expect(input).not.toHaveAttribute('aria-describedby');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({business_share: 55}));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
    });

    // N1 (#202): der erste Tab-Wechsel mountet das Panel, während die
    // Assets- und Reference-Abfrage noch laufen. `data === undefined` darf
    // nicht als ,,keine Güter" gedeutet werden.
    it('zeigt pending→success ohne leeren Zwischenzustand (#202)', () => {
        vi.mocked(useEaAssets).mockReturnValue(pendingSwr<ReturnType<typeof useEaAssets>>());
        vi.mocked(useEaReference).mockReturnValue(pendingSwr<ReturnType<typeof useEaReference>>());
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));

        const {rerender} = renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.getByTestId('ea-assets-loading')).toBeVisible();
        expect(screen.getByTestId('ea-assets-loading')).toHaveTextContent(/werden geladen/);
        expect(screen.queryByText(/keine Anlagen erfasst/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-assets-cards')).not.toBeInTheDocument();

        setAssets(asset({
            id: 1,
            name: 'Privat-Kamera',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
        }));
        rerender(panelTree(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>));

        expect(screen.queryByTestId('ea-assets-loading')).not.toBeInTheDocument();
        expect(screen.queryByText(/keine Anlagen erfasst/)).not.toBeInTheDocument();
        expect(assetCards().getByText('Privat-Kamera')).toBeVisible();
    });

    it('zeigt den Leerzustand erst nach abgeschlossener Abfrage ohne Güter (#202)', () => {
        setAssets();

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.queryByTestId('ea-assets-loading')).not.toBeInTheDocument();
        expect(screen.getByText(/keine Anlagen erfasst/)).toBeVisible();
    });

    // AN-05: ein Erstladefehler ist kein Dauer-Ladezustand — Fehler-Alert
    // mit Retry, der beide Schlüssel revalidiert.
    it('zeigt bei fehlgeschlagener Erstladeabfrage einen Fehler mit Retry statt „werden geladen" (AN-05)', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn(async () => undefined);
        vi.mocked(useEaAssets).mockReturnValue({
            data: undefined, error: new Error('Netzfehler'), isLoading: false, mutate,
        } as unknown as ReturnType<typeof useEaAssets>);
        vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
            assets: {gwg_limit_cents: 100000},
        }));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.queryByTestId('ea-assets-loading')).not.toBeInTheDocument();
        expect(screen.queryByText(/keine Anlagen erfasst/)).not.toBeInTheDocument();
        const alert = screen.getByTestId('ea-assets-load-error');
        expect(alert).toBeVisible();
        expect(alert).toHaveTextContent(/konnten nicht geladen werden/);
        await user.click(screen.getByTestId('ea-assets-load-retry'));
        expect(mutate).toHaveBeenCalled();
    });

    // AN-05: Beleg-Load-Fehler und GWG-Referenzfehler werden benannt statt
    // still als leere Liste bzw. Katalogwert zu gelten.
    it('kennzeichnet Beleg- und GWG-Ladefehler sichtbar statt still leer bzw. Fallback (AN-05)', () => {
        setAssets(asset({id: 1, name: 'Kamera', scope: 'business'}));
        const documentsMutate = vi.fn(async () => undefined);
        vi.mocked(useEaDocuments).mockReturnValue({
            data: undefined, error: new Error('Netzfehler'), isLoading: false, mutate: documentsMutate,
        } as unknown as ReturnType<typeof useEaDocuments>);
        vi.mocked(useEaReference).mockReturnValue({
            data: undefined, error: new Error('Netzfehler'), isLoading: false, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaReference>);

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.getByTestId('ea-gwg-limit-fallback')).toBeVisible();
        expect(screen.getByTestId('ea-gwg-limit-fallback')).toHaveTextContent(/vorläufige/);
        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        expect(within(card).getByTestId('ea-asset-documents-load-error')).toBeVisible();
        expect(within(card).getByTestId('ea-asset-documents-load-error'))
            .toHaveTextContent(/konnten nicht geladen werden/);
    });

    // AN-07: die sichtbare Anteil-Beschriftung ist ein echtes Label —
    // sein Klick fokussiert das Feld (htmlFor ↔ id).
    it('fokussiert das Anteilsfeld per Klick auf seine Beschriftung (AN-07)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera', scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        const label = within(card).getByText('Betriebsanteil (%)');
        expect(label.tagName).toBe('LABEL');
        expect(label).toHaveAttribute('for', input.id);
        expect(input.id).not.toBe('');
        await user.click(label);
        expect(document.activeElement).toBe(input);
    });

    // AN-08: die kleinen Controls (Kopf, Suche, Batch, Anteilsfeld) tragen
    // das 44-px-Tap-Target unter md.
    it('gibt Kopf-, Such-, Batch- und Anteilsfeld-Controls min-h-11 unter md (AN-08)', () => {
        setAssets(asset({id: 1, name: 'Kamera', scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.getByTestId('ea-asset-create-open')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-asset-search')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-asset-sort')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-batch-share')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-batch-apply')).toHaveClass('min-h-11', 'md:min-h-0');
        const card = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        expect(within(card).getByTestId('ea-asset-share-input')).toHaveClass('min-h-11', 'md:min-h-0');
    });

    /**
     * #217/Repro: Kauf 2022, Nutzungsdauer im Bearbeiten-Dialog von 7 auf 3
     * Jahre geändert, ausgewählt ist 2026. Der Plan endet dadurch bei 2024.
     * Die fehlende Zeile ist kein Beleg für „abgeschrieben": die Gesamtkosten
     * sind noch nicht aufgebraucht, die Jahresanzahl steuert nur die Höhe der
     * möglichen Privateinlage.
     */
    it('deutet eine fehlende AfA-Zeile nicht als offenen Beleg der Nutzungseinlage, lässt aber den Anteil eingeben (#217, #376)', () => {
        setAssets(asset({
            id: 1,
            name: 'Canon 16mm',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            purchase_date: '2022-03-09',
            useful_life_years: 3,
            business_share: 30,
            cost_cents: 149560,
            years: [
                plan({year: 2022, depreciation_cents: 40000}),
                plan({year: 2023, depreciation_cents: 40000}),
                plan({year: 2024, depreciation_cents: 40000}),
            ],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Canon 16mm').closest('article') as HTMLElement;
        expect(within(row).queryByText('Beleg der Nutzungseinlage offen')).not.toBeInTheDocument();
        expect(within(row).queryByText('nicht simulierbar')).not.toBeInTheDocument();
        const statusHint = within(row).getByTestId('ea-asset-status-hint');
        expect(statusHint).toHaveTextContent('keine AfA-Zeile für 2026');
        // F2: kein max-w-20-Cap mehr — der Hinweis bricht natürlich um.
        expect(statusHint).toHaveClass('break-words');
        expect(statusHint).not.toHaveClass('max-w-20');
        expect(within(row).getByTestId('ea-asset-remaining-cost'))
            .toHaveTextContent(/Restkosten 295,60/);
        expect(within(row).getByTestId('ea-asset-remaining-cost'))
            .toHaveTextContent(/noch nicht aufgebraucht/);
        expect(within(row).getByTestId('ea-asset-private-share-hint'))
            .toHaveTextContent(/mögliche Privateinlage 70 %/);
        // #376: die Zeile wird erst beim Übernehmen angelegt; der Anteil ist
        // schon jetzt eingebbar und der Hinweis sagt das ausdrücklich.
        expect(within(row).getByTestId('ea-asset-share-input')).toBeEnabled();
        expect(within(row).getByTestId('ea-asset-share-create-hint'))
            .toHaveTextContent('Für dieses Jahr wird die Nutzungseinlage beim Speichern angelegt');
        expect(within(row).queryByText(/abgeschrieben/)).not.toBeInTheDocument();

        // Dieselbe sachliche Einordnung in der Karte unter md.
        const card = assetCards().getByRole('article');
        expect(within(card).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('keine AfA-Zeile für 2026');
        expect(within(card).getByTestId('ea-asset-share-create-hint'))
            .toHaveTextContent('Für dieses Jahr wird die Nutzungseinlage beim Speichern angelegt');
    });

    // #377/D-136: der erste automatische NE-Beleg bucht das laufende Jahr. Eine
    // reine Anteilsänderung bleibt trotzdem möglich. #381: nur die Anteils-
    // Eingabe nutzt die lockerte Prüfung — Bearbeiten und Löschen bleiben
    // beim gebuchten Jahr deaktiviert, weil der Server Nicht-Anteilsänderungen
    // weiterhin mit 422 ablehnt.
    it('lässt eine Nutzungseinlage mit automatisch gebuchtem NE-Beleg weitere Anteilsänderungen zu (#377, D-136, #381)', async () => {
        const user = userEvent.setup();
        setAssets(
            asset({
                id: 1,
                name: 'Gebuchte NE',
                scope: 'nutzungseinlage',
                is_nutzungseinlage: true,
                business_share: 30,
                years: [plan({
                    year: 2026,
                    scope: 'nutzungseinlage',
                    status: 'booked',
                    ea_entry_id: 9,
                    nutzungseinlage_beleg_no: 'NE-2026-001',
                    nutzungseinlage_beleg_cents: 72000,
                    nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
                })],
            }),
            asset({
                id: 2,
                name: 'Gebuchtes Betriebsgut',
                scope: 'business',
                years: [plan({year: 2026, status: 'booked', ea_entry_id: 11})],
            }),
        );

        const {rerender} = renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gebuchte NE').closest('article') as HTMLElement;
        const shareInput = within(row).getByTestId('ea-asset-share-input');
        expect(shareInput).toBeEnabled();
        expect(within(row).queryByTestId('ea-asset-share-unavailable')).not.toBeInTheDocument();
        expect(within(row).queryByText('nicht simulierbar')).not.toBeInTheDocument();
        const card = assetCards().getByRole('article');
        expect(within(card).getByTestId('ea-asset-share-input')).toBeEnabled();
        // Der lesende Beleg bleibt auch nach der Buchung erreichbar.
        const badge = within(row).getByTestId('ea-asset-status-action');
        expect(badge).toHaveTextContent('Beleg der Nutzungseinlage NE-2026-001');
        expect(badge).toHaveAttribute('type', 'button');
        // #381: Bearbeiten/Löschen bleiben bei gebuchtem Jahr deaktiviert —
        // nur die Anteils-Eingabe nutzt die lockerte #377-Prüfung.
        expect(within(row).getByRole('button', {name: 'Bearbeiten'})).toBeDisabled();
        expect(within(row).getByRole('button', {name: 'Löschen'})).toBeDisabled();

        await user.clear(shareInput);
        await user.type(shareInput, '40');
        expect(within(row).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: 40,
            is_nutzungseinlage: true,
        })), {timeout: 3000});

        // Ein gebuchtes AfA-Jahr eines Betriebsguts bleibt unverändert gesperrt.
        rerender(<EaAssetsPanel year={2026} scope="business"/>);
        const bookedRow = assetCards().getByText('Gebuchtes Betriebsgut').closest('article') as HTMLElement;
        expect(within(bookedRow).queryByTestId('ea-asset-share-input')).not.toBeInTheDocument();
        expect(within(bookedRow).getByTestId('ea-asset-share-unavailable'))
            .toHaveAttribute('title', 'Gebuchte Jahre bleiben unverändert');
        expect(within(bookedRow).getByRole('button', {name: 'Bearbeiten'})).toBeDisabled();
    });

    it('zeigt „Beleg der Nutzungseinlage offen" als sachlichen Hinweis ohne manuellen Schritt (#217, #245, #377)', () => {
        setAssets(
            asset({
                id: 1, name: 'Mit Zeile', scope: 'nutzungseinlage', is_nutzungseinlage: true,
                years: [plan({scope: 'nutzungseinlage'})],
            }),
            asset({
                id: 2, name: 'Ohne Zeile', scope: 'nutzungseinlage', is_nutzungseinlage: true,
                years: [],
            }),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const withRow = assetCards().getByText('Mit Zeile').closest('article') as HTMLElement;
        const withoutRow = assetCards().getByText('Ohne Zeile').closest('article') as HTMLElement;
        const badge = within(withRow).getByTestId('ea-asset-status-badge');
        expect(badge).toHaveTextContent('Beleg der Nutzungseinlage offen');
        // NE-03: die Erklärung ist sichtbar in der Karte — nicht nur Hover-`title`.
        const openHint = within(withRow).getByTestId('ea-asset-status-open-hint');
        expect(openHint).toBeVisible();
        expect(openHint).toHaveTextContent(/automatisch/);
        expect(openHint).toHaveTextContent(/Betriebsanteil/);
        expect(badge).not.toHaveAttribute('type', 'button');
        expect(badge).toHaveAttribute('title',
            'Der Beleg der Nutzungseinlage für 2026 wird beim Ändern des Anteils automatisch erzeugt');
        expect(screen.queryByTestId('ea-nutzungseinlage-beleg-dialog')).not.toBeInTheDocument();

        expect(within(withoutRow).queryByTestId('ea-asset-status-badge')).not.toBeInTheDocument();
        expect(within(withoutRow).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('keine AfA-Zeile für 2026');

        // Der Einleitungstext und der Status widersprechen sich nicht mehr:
        // Beleg und Buchung entstehen automatisch.
        const panel = screen.getByTestId('ea-assets-panel');
        expect(panel).toHaveTextContent(/entstehen automatisch im Hintergrund/);
        expect(panel).not.toHaveTextContent('Beleg der Nutzungseinlage erzeugen');
    });

    // NE-01: der nummerlose, aber angelegte Beleg ist dieselbe Schaltfläche
    // wie der nummerierte — sein Detaildialog ist erreichbar, statt als
    // nicht-interaktives Badge zu enden (#384).
    it('öffnet bei angelegtem Beleg ohne Nummer den Detaildialog per Schaltfläche (NE-01, #384)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Ohne Nummer',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 30,
            years: [plan({
                scope: 'nutzungseinlage',
                nutzungseinlage_beleg_no: null,
                nutzungseinlage_beleg_created_at: '2026-11-28T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Ohne Nummer').closest('article') as HTMLElement;
        const badge = within(row).getByTestId('ea-asset-status-action');
        expect(badge.tagName).toBe('BUTTON');
        expect(badge).toHaveAttribute('type', 'button');
        expect(badge).toHaveTextContent('Nummer folgt mit der Abschlussvorbereitung');
        expect(badge).toHaveAttribute('title', expect.stringContaining('Nummer folgt mit der Abschlussvorbereitung'));
        // Zugänglicher Name ohne implizierte Nummer (NE-01) und gepinntes
        // 44-px-Tap-Target unter md (NE-06).
        expect(within(row).getByRole('button', {
            name: 'Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung',
        })).toBe(badge);
        expect(badge).toHaveClass('min-h-11', 'md:min-h-0');
        expect(badge).not.toHaveTextContent(/^Beleg der Nutzungseinlage$/);

        await user.click(badge);

        const detail = await screen.findByTestId('ea-nutzungseinlage-beleg-detail-dialog');
        expect(within(detail).getByRole('heading', {
            name: /Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung/,
        })).toBeVisible();
    });

    it('nennt bei Grund und Boden den sachlichen Grund statt einer offenen Aufgabe (#217)', () => {
        setAssets(asset({
            id: 1,
            name: 'Grundstück',
            scope: 'business',
            asset_kind: 'land',
            useful_life_years: null,
            years: [],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Grundstück').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('kein AfA-Plan – Grund und Boden');
        expect(within(row).getByTestId('ea-asset-share-unavailable'))
            .toHaveTextContent('kein AfA-Plan – Grund und Boden');
        expect(within(row).queryByText('Beleg der Nutzungseinlage offen')).not.toBeInTheDocument();
        expect(within(row).queryByText('nicht simulierbar')).not.toBeInTheDocument();
        expect(within(row).queryByText(/Restkosten/)).not.toBeInTheDocument();
    });

    it('übernimmt ein Legacy-Gut ohne scope über is_nutzungseinlage ins private Verzeichnis (#240)', () => {
        const legacy = {
            ...asset({id: 1, name: 'Legacy-Kamera', scope: 'nutzungseinlage', is_nutzungseinlage: true}),
            scope: undefined,
        } as unknown as EaAsset;
        setAssets(legacy);

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.getByTestId('ea-assets-title')).toHaveTextContent('Nutzungseinlagen');
        expect(assetCards().getByText('Legacy-Kamera')).toBeVisible();
    });

    it('verwirft einen Anteilsentwurf beim Cockpit-Jahreswechsel (#240)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Kamera', scope: 'business'}));

        const {rerender} = renderWithProviders(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Kamera').closest('article') as HTMLElement;
        const input = within(row).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, '60');
        expect(within(row).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');

        // Ein Entwurf gehört zum sichtbaren Jahr; im neuen Jahr wäre er eine
        // Änderung an einer nicht mehr gezeigten AfA-Zeile.
        rerender(<EaAssetsPanel year={2027} scope="business"/>);

        expect(screen.queryByTestId('ea-share-changed-count')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-share-simulation-preview')).not.toBeInTheDocument();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('nennt bei privaten Gruppenmitgliedern den Gruppenanteil statt eines offenen Belegs der Nutzungseinlage (#217)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gruppen-Gut',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            ea_asset_group_id: 5,
            effective_business_share: 30,
            years: [plan({scope: 'nutzungseinlage'})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gruppen-Gut').closest('article') as HTMLElement;
        // AN-09: mit der effektiven Prozentzahl (D-89), nicht nur dem Wortlaut.
        expect(within(row).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('Anteil folgt der Anlagegruppe (30 %)');
        expect(within(row).getByTestId('ea-asset-share-unavailable'))
            .toHaveTextContent('Anteil folgt der Anlagegruppe (30 %)');
        expect(within(row).queryByText('Beleg der Nutzungseinlage offen')).not.toBeInTheDocument();
        expect(within(row).queryByText('nicht simulierbar')).not.toBeInTheDocument();
    });

    // #394/M2: a business group member's cleared/booked member row must not
    // render Gebucht/Offen — the single booking lives on the group year.
    it('zeigt Gruppenmitgliedern den Gruppenhinweis statt eines Status aus der Member-Zeile (#394/M2)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gruppen-Gut',
            scope: 'business',
            ea_asset_group_id: 5,
            effective_business_share: 80,
            years: [plan({ea_entry_id: 9})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Gruppen-Gut').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('Anteil folgt der Anlagegruppe (80 %)');
        expect(within(row).getByTestId('ea-asset-group-booking-hint'))
            .toHaveTextContent('Gruppenjahr');
        expect(within(row).queryByTestId('ea-asset-status-badge')).not.toBeInTheDocument();
        expect(within(row).queryByTestId('ea-asset-booking-status')).not.toBeInTheDocument();
        expect(within(row).queryByText('Gebucht')).not.toBeInTheDocument();
        expect(within(row).queryByText('Offen')).not.toBeInTheDocument();
    });

    // #394/M1: the private-share hint uses the effective (group) share,
    // not the member's own share.
    it('nutzt für die mögliche Privateinlage den effektiven Gruppenanteil (#394/M1)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gruppen-Gut',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            ea_asset_group_id: 5,
            business_share: 100,
            effective_business_share: 30,
            years: [plan({scope: 'nutzungseinlage'})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gruppen-Gut').closest('article') as HTMLElement;
        expect(within(row).getByTestId('ea-asset-private-share-hint'))
            .toHaveTextContent('mögliche Privateinlage 70 %');
        expect(within(row).getByTestId('ea-asset-private-share-hint'))
            .not.toHaveTextContent('Privateinlage 0 %');
    });

    // D-131/#289: genau 50 % bietet den bewusst aufwendigen Wechselpfad.
    it('erklärt den Verzeichniswechsel und verlangt eine Begründung mit zehn Zeichen', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Grenz-Gut', business_share: 50, scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Grenz-Gut').closest('article') as HTMLElement;
        await user.click(within(row).getByTestId('ea-asset-directory-switch-open'));

        const dialog = screen.getByTestId('ea-directory-switch-dialog');
        expect(dialog).toHaveAttribute('role', 'dialog');
        // AN-02: echter modaler Dialog — die Begründung erhält sofort Fokus.
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(within(dialog).getByTestId('ea-directory-switch-reason')).toHaveFocus();
        expect(within(dialog).getByTestId('ea-directory-switch-explanation'))
            .toHaveTextContent(/dokumentiert nur und bucht selbst nichts/);
        expect(within(dialog).getByTestId('ea-directory-switch-explanation'))
            .toHaveTextContent(/Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis/);

        const reason = within(dialog).getByTestId('ea-directory-switch-reason');
        const confirm = within(dialog).getByTestId('ea-directory-switch-confirm');
        expect(reason).toHaveAttribute('required');
        expect(reason).toHaveAttribute('minLength', '10');
        expect(reason).toHaveAttribute('aria-describedby', 'ea-directory-switch-reason-hint');
        expect(confirm).toBeDisabled();

        await user.type(reason, 'zu kurz');
        expect(confirm).toBeDisabled();
        await user.type(reason, ' aber jetzt lang genug');
        expect(confirm).toBeEnabled();
        await user.click(confirm);

        await waitFor(() => expect(switchEaAssetDirectory).toHaveBeenCalledWith(1, 'zu kurz aber jetzt lang genug'));
        expect(screen.getByTestId('ea-assets-panel')).toHaveTextContent(/Verzeichniswechsel-Beleg/);
    });

    it('wechselt das Verzeichnis und aktualisiert beide Ansichten', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn();
        vi.mocked(useEaAssets).mockReturnValue({
            data: {assets: [asset({id: 1, name: 'Grenz-Gut', business_share: 50, scope: 'nutzungseinlage'})]},
            error: undefined,
            isLoading: false,
            mutate,
        } as unknown as ReturnType<typeof useEaAssets>);
        // #384: die Antwort trägt `document: null` plus den Wechsel-Datensatz;
        // Beleg und Nummer entstehen erst in der Abschlussvorbereitung.
        vi.mocked(switchEaAssetDirectory).mockResolvedValue({
            asset: asset({id: 1, name: 'Grenz-Gut', business_share: 50, scope: 'business'}),
            document: null,
            switch: {
                id: 7,
                name: 'Grenz-Gut',
                ea_asset_id: 1,
                old_scope: 'nutzungseinlage',
                new_scope: 'business',
                business_share: 50,
                reason: 'Die Nutzung wechselt zum Betrieb.',
                switched_at: '2026-12-10T10:00:00+01:00',
                ea_document_id: null,
                receipt_no: null,
            },
        });

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Grenz-Gut').closest('article') as HTMLElement;
        await user.click(within(row).getByTestId('ea-asset-directory-switch-open'));
        await user.type(screen.getByTestId('ea-directory-switch-reason'), 'Die Nutzung wechselt zum Betrieb.');
        await user.click(screen.getByTestId('ea-directory-switch-confirm'));

        await waitFor(() => expect(switchEaAssetDirectory).toHaveBeenCalledWith(1, 'Die Nutzung wechselt zum Betrieb.'));
        expect(screen.queryByTestId('ea-directory-switch-dialog')).not.toBeInTheDocument();
        expect(mutate).toHaveBeenCalled();
        expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent('Der Verzeichniswechsel-Beleg entsteht mit der Abschlussvorbereitung.');
        expect(screen.getByTestId('ea-assets-panel')).not.toHaveTextContent('WECHSEL-2026-001');
    });

    // D-131/#289: gebuchte Jahre bleiben byte-identisch, dürfen den Wechsel
    // aber nicht sperren; nur Bearbeiten/Löschen sind bei Buchung gesperrt.
    it('lässt den Wechsel auch bei gebuchten Jahren zu', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Gebuchtes Grenz-Gut',
            business_share: 50,
            scope: 'business',
            years: [plan({status: 'booked'})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Gebuchtes Grenz-Gut').closest('article') as HTMLElement;
        const switchButton = within(row).getByTestId('ea-asset-directory-switch-open');
        expect(switchButton).toBeEnabled();
        expect(within(row).getByRole('button', {name: 'Bearbeiten'})).toBeDisabled();
        expect(within(row).getByRole('button', {name: 'Löschen'})).toBeDisabled();

        await user.click(switchButton);
        expect(screen.getByTestId('ea-directory-switch-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-directory-switch-explanation'))
            .toHaveTextContent(/Bereits gebuchte Jahre bleiben unverändert/);
    });

    // AN-02: Escape schließt den Dialog; mit eingegebener Begründung nur
    // nach ausdrücklichem Verwerfen — Abbrechen des Discards hält ihn offen.
    it('schließt den Verzeichniswechsel per Escape und bewacht ihn bei Eingaben (AN-02)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        setAssets(asset({id: 1, name: 'Grenz-Gut', business_share: 50, scope: 'business'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const row = assetCards().getByText('Grenz-Gut').closest('article') as HTMLElement;
        await user.click(within(row).getByTestId('ea-asset-directory-switch-open'));
        expect(screen.getByTestId('ea-directory-switch-reason')).toHaveFocus();

        // Ohne Eingabe schließt Escape unmittelbar und ohne Rückfrage.
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByTestId('ea-directory-switch-dialog')).not.toBeInTheDocument());
        expect(confirmMock).not.toHaveBeenCalled();

        // Mit Eingabe fragt der bewachte Schließpfad nach; ein Nein hält offen.
        await user.click(within(row).getByTestId('ea-asset-directory-switch-open'));
        await user.type(screen.getByTestId('ea-directory-switch-reason'), 'Begründungstext');
        await user.keyboard('{Escape}');
        await waitFor(() => expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Begründung verwerfen?',
        })));
        expect(screen.getByTestId('ea-directory-switch-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-directory-switch-reason')).toHaveValue('Begründungstext');

        confirmMock.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByTestId('ea-directory-switch-dialog')).not.toBeInTheDocument());
    });

    it('bietet den Wechsel nur bei genau 50 % und nicht für Gruppenmitglieder', () => {
        setAssets(
            asset({id: 1, name: 'Normales Gut', business_share: 25, scope: 'nutzungseinlage'}),
            asset({id: 2, name: 'Gruppen-Gut', business_share: 50, scope: 'nutzungseinlage', ea_asset_group_id: 5}),
        );

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        expect(screen.queryByTestId('ea-asset-directory-switch-open')).not.toBeInTheDocument();
    });

    it('scheidet ein Betriebsgut über den Dialog mit deutschem Euro-Erlös aus (#348)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 1, name: 'Objektiv'}));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByTestId('ea-asset-dispose-open'));
        const dialog = await screen.findByTestId('ea-asset-dispose-dialog');
        expect(within(dialog).getByTestId('ea-dispose-booking-hint')).toHaveTextContent(/9060/);
        expect(within(dialog).getByTestId('ea-dispose-booking-hint')).toHaveTextContent(/9210/);
        await user.clear(within(dialog).getByTestId('ea-dispose-proceeds'));
        await user.type(within(dialog).getByTestId('ea-dispose-proceeds'), '2.710,00');
        await user.click(within(dialog).getByTestId('ea-dispose-confirm'));

        await waitFor(() => expect(disposeEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            disposed_on: expect.any(String),
            disposal_proceeds_cents: 271000,
        })));
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel')).toHaveTextContent(/ausgeschieden/));
    });

    it('scheidet eine Nutzungseinlage ohne Erlös-Frage aus und fragt nur Stichtag und Begründung ab (#348, #370)', async () => {
        const user = userEvent.setup();
        setAssets(asset({id: 2, name: 'Privat-Objektiv', business_share: 25, scope: 'nutzungseinlage'}));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        await user.click(assetCards().getByTestId('ea-asset-dispose-open'));
        const dialog = await screen.findByTestId('ea-asset-dispose-dialog');
        expect(within(dialog).getByRole('heading', {name: 'Nutzungseinlage ausscheiden'})).toBeVisible();
        expect(within(dialog).getByText(/Privat-Objektiv · Stichtag und Begründung/)).toBeVisible();
        expect(within(dialog).getByTestId('ea-dispose-booking-hint'))
            .toHaveTextContent('keine Buchung erzeugt');
        expect(within(dialog).getByTestId('ea-dispose-date')).toBeVisible();
        expect(within(dialog).getByTestId('ea-dispose-reason')).toBeVisible();
        // #394/M9: single close pattern — header ✕ only, no footer Abbrechen.
        expect(within(dialog).queryByRole('button', {name: 'Abbrechen'})).not.toBeInTheDocument();
        expect(within(dialog).getByRole('button', {name: 'Schließen'})).toBeVisible();
        expect(within(dialog).getByTestId('ea-dispose-confirm')).toBeVisible();
        // #370: keine AfA-Halbierung, kein Erlös-Feld, kein Erlös-Fußtext.
        expect(within(dialog).queryByText(/Jahres-AfA des Ausscheidungsjahres halbiert/)).not.toBeInTheDocument();
        expect(within(dialog).queryByTestId('ea-dispose-proceeds')).not.toBeInTheDocument();
        expect(within(dialog).queryByTestId('ea-dispose-preview')).not.toBeInTheDocument();

        vi.mocked(disposeEaAsset).mockResolvedValue(disposalResult({
            asset: asset({
                id: 2, name: 'Privat-Objektiv', business_share: 25, scope: 'nutzungseinlage',
                status: 'disposed', disposed_on: '2026-06-30', disposal_proceeds_cents: 0,
            }),
        }));
        await user.click(within(dialog).getByTestId('ea-dispose-confirm'));
        await waitFor(() => expect(disposeEaAsset).toHaveBeenCalledWith(2, expect.objectContaining({
            disposal_proceeds_cents: 0,
        })));
        await waitFor(() => expect(screen.getByTestId('ea-assets-panel'))
            .toHaveTextContent('Privat-Objektiv wurde am 30.06.2026 ausgeschieden'));
    });

    it('zeigt bei einer ausgeschiedenen Nutzungseinlage nur den Stichtag ohne Erlös (#370)', () => {
        setAssets(asset({
            id: 2,
            name: 'Ausgeschiedenes Privatgut',
            business_share: 25,
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            status: 'disposed',
            disposed_on: '2026-06-30',
            disposal_proceeds_cents: 271000,
            disposal_can_undo: true,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const badge = assetCards().getByTestId('ea-asset-disposed-badge');
        expect(badge).toHaveTextContent('ausgeschieden am 30.06.2026');
        expect(badge).not.toHaveTextContent('Erlös');
        expect(badge).toHaveAttribute('title', 'Letztes Nutzungsjahr 2026');
        // Own line at natural width — no narrow cap squeezing the date.
        expect(badge.className).not.toContain('max-w-28');
        expect(badge.parentElement?.className).toContain('basis-full');
    });

    it('allows a disposed asset share change through its disposal year and blocks following years', async () => {
        const user = userEvent.setup();
        const disposedAsset = asset({
            id: 2,
            name: 'Ausgeschiedene NE mit Zeile',
            business_share: 25,
            purchase_date: '2024-01-15',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            status: 'disposed',
            disposed_on: '2026-06-30',
            years: [
                plan({year: 2025, scope: 'nutzungseinlage', status: 'booked', ea_entry_id: 99}),
                plan({scope: 'nutzungseinlage'}),
            ],
        });
        serveStatefulAssets([disposedAsset]);

        const disposalYearView = renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const disposalYearCard = assetCards().getByRole('article');
        const input = within(disposalYearCard).getByTestId('ea-asset-share-input');
        expect(input).toHaveValue(25);
        const selection = within(disposalYearCard).getByLabelText('Anlagegut auswählen');
        expect(selection).toBeEnabled();
        await user.click(selection);
        expect(selection).toBeChecked();
        await user.click(selection);

        await user.clear(input);
        await user.type(input, '40');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(2, expect.objectContaining({
            business_share: 40,
        })), {timeout: 2000});
        await waitFor(() => expect(within(disposalYearCard).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'));
        expect(within(disposalYearCard).getByTestId('ea-asset-share-input')).toHaveValue(40);

        disposalYearView.unmount();
        renderPanel(<EaAssetsPanel year={2027} scope="nutzungseinlage"/>);

        const followingYearCard = assetCards().getByRole('article');
        expect(within(followingYearCard).queryByTestId('ea-asset-share-input')).not.toBeInTheDocument();
        const unavailable = within(followingYearCard).getByTestId('ea-asset-share-unavailable');
        expect(unavailable).toHaveTextContent(
            'Ein ausgeschiedenes Anlagegut kann nur bis zum Ausscheidungsjahr geändert werden.',
        );
        expect(unavailable).toHaveAttribute(
            'title',
            'Ein ausgeschiedenes Anlagegut kann nur bis zum Ausscheidungsjahr geändert werden.',
        );
        expect(within(followingYearCard).getByLabelText('Anlagegut auswählen')).toBeDisabled();
        expect(updateEaAsset).toHaveBeenCalledTimes(1);
    });

    it('zeigt Stichtag und Erlös als Status im bestehenden Verzeichnis (#348)', () => {
        setAssets(asset({
            id: 1,
            name: 'Ausgeschiedenes Gut',
            status: 'disposed',
            disposed_on: '2026-06-30',
            disposal_proceeds_cents: 271000,
            disposal_can_undo: true,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const badge = assetCards().getByTestId('ea-asset-disposed-badge');
        expect(badge).toHaveTextContent('ausgeschieden am 30.06.2026');
        expect(badge).toHaveTextContent('Erlös');
        expect(badge.getAttribute('title')).toContain('Letztes Nutzungsjahr 2026');
        // The Erlös variant is the longer label — it needs the own line most.
        expect(badge.className).not.toContain('max-w-28');
        expect(badge.parentElement?.className).toContain('basis-full');
        expect(assetCards().getByTestId('ea-asset-dispose-undo')).toBeVisible();
    });

    it('zeigt die 409-Meldung der Rücknahme ohne Erfolgsmeldung (#348)', async () => {
        const user = userEvent.setup();
        // #394/L3: undoing a disposal confirms first, like delete.
        confirmMock.mockResolvedValue(true);
        vi.mocked(undoEaAssetDisposal).mockRejectedValue(new Error(
            'Die Ausscheidung dieses Anlageguts ist nach dem Jahresabschluss nicht mehr zurücknehmbar. Korrekturen erfolgen über einen Korrekturbeleg.',
        ));
        setAssets(asset({
            id: 1,
            name: 'Gesperrtes Gut',
            status: 'disposed',
            disposed_on: '2026-06-30',
            disposal_can_undo: true,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        await user.click(assetCards().getByTestId('ea-asset-dispose-undo'));

        await waitFor(() => expect(undoEaAssetDisposal).toHaveBeenCalledWith(1));
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ausscheidung zurücknehmen?',
            confirmText: 'Zurücknehmen',
        }));
        const error = screen.getByTestId('ea-assets-error');
        expect(error).toHaveTextContent(/nach dem Jahresabschluss nicht mehr zurücknehmbar/);
        // Der UI-Vertrag verlangt einen Fehler, keinen Erfolgshinweis.
        expect(error).toHaveAttribute('role', 'alert');
        expect(error).toHaveClass('alert-error');
        expect(screen.queryByTestId('ea-assets-message')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-assets-panel')).not.toHaveTextContent(/wurde zurückgenommen/);
    });

    it('bietet die Rücknahme nach Abschluss nicht mehr an (#348)', () => {
        setAssets(asset({
            id: 1,
            name: 'Abgeschlossenes Gut',
            status: 'disposed',
            disposed_on: '2026-06-30',
            disposal_can_undo: false,
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        expect(screen.queryByTestId('ea-asset-dispose-undo')).not.toBeInTheDocument();
        expect(assetCards().getByTestId('ea-dispose-locked-hint')).toHaveTextContent(/nur Korrekturbeleg/);
    });

    it('zeigt den gespeicherten Buchungsstatus dauerhaft in der Karte (#385, #387)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gebuchte NE',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 30,
            years: [plan({
                scope: 'nutzungseinlage',
                ea_entry_id: 42,
                booked_at: '2026-12-31T12:00:00+01:00',
                status: 'booked',
                nutzungseinlage_beleg_no: 'NE-2026-001',
                nutzungseinlage_beleg_created_at: '2026-12-31T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gebuchte NE').closest('article') as HTMLElement;
        const card = assetCards().getByRole('article');
        for (const area of [row, card]) {
            expect(within(area).getByTestId('ea-asset-booking-status'))
                .toHaveTextContent('Buchung gespeichert · NE-2026-001');
        }
        // Der Beleg bleibt eine echte Schaltfläche mit zugänglichem Namen —
        // als kompakte btn-outline-Aktion statt Badge-Pille (UI-Review).
        const badge = within(row).getByRole('button', {name: 'Beleg der Nutzungseinlage NE-2026-001'});
        expect(badge).toHaveClass('btn', 'btn-outline', 'btn-success', 'btn-xs');
        expect(badge).not.toHaveClass('badge', 'badge-success', 'whitespace-nowrap');
    });

    it('zeigt bei 0 % keinen Beleg und keine Detailaktion, aber den Privat-Status (#383, #385)', () => {
        setAssets(asset({
            id: 1,
            name: 'Rein privat',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 0,
            years: [plan({
                scope: 'nutzungseinlage',
                usage_percent: 0,
                // Altzeile mit Nummer: #383 verbietet die Anzeige bei 0 %.
                nutzungseinlage_beleg_no: 'NE-2026-ALT',
                nutzungseinlage_beleg_cents: 0,
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Rein privat').closest('article') as HTMLElement;
        const card = assetCards().getByRole('article');
        for (const area of [row, card]) {
            expect(within(area).queryByTestId('ea-asset-status-badge')).not.toBeInTheDocument();
            expect(within(area).queryByRole('button', {name: /Beleg der Nutzungseinlage/})).not.toBeInTheDocument();
            expect(within(area).getByTestId('ea-asset-booking-status'))
                .toHaveTextContent('rein privat – keine Buchung');
        }
    });

    // NE-04: 0 % mit noch gespeicherter Buchung zeigt beide Wahrheiten —
    // die vorhandene Buchung und dass aktuell keine neue Buchung entsteht.
    it('zeigt bei 0 % mit gespeicherter Buchung beide Wahrheiten (NE-04)', () => {
        setAssets(asset({
            id: 1,
            name: 'Null mit Altbuchung',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            business_share: 0,
            years: [plan({
                scope: 'nutzungseinlage',
                usage_percent: 0,
                ea_entry_id: 42,
                booked_at: '2026-12-31T12:00:00+01:00',
                status: 'booked',
                nutzungseinlage_beleg_no: 'NE-2026-001',
                nutzungseinlage_beleg_created_at: '2026-12-31T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Null mit Altbuchung').closest('article') as HTMLElement;
        const status = within(row).getByTestId('ea-asset-booking-status');
        expect(status).toHaveTextContent(/Buchung gespeichert · NE-2026-001/);
        expect(status).toHaveTextContent(/rein privat – keine neue Buchung/);
        expect(within(row).queryByTestId('ea-afa-documentation-badge')).not.toBeInTheDocument();
    });

    it('bewertet ein Gruppenmitglied nicht über den eigenen 0-%-Anteil (#383 Review)', () => {
        setAssets(asset({
            id: 1,
            name: 'Gruppenmitglied',
            scope: 'nutzungseinlage',
            is_nutzungseinlage: true,
            ea_asset_group_id: 7,
            business_share: 0,
            years: [plan({
                scope: 'nutzungseinlage',
                usage_percent: 30,
                ea_entry_id: 43,
                booked_at: '2026-12-31T12:00:00+01:00',
                status: 'booked',
                nutzungseinlage_beleg_no: 'NE-2026-002',
                nutzungseinlage_beleg_created_at: '2026-12-31T10:00:00+01:00',
            })],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="nutzungseinlage"/>);

        const row = assetCards().getByText('Gruppenmitglied').closest('article') as HTMLElement;
        // #394/M2: der Gruppenanteil ist maßgeblich — aber den Status zeigt
        // die Gruppe (Gruppenjahr), nicht die Member-Zeile: kein Beleg-Badge
        // und kein „rein privat" aus dem eigenen 0-%-Anteil.
        expect(within(row).getByTestId('ea-asset-status-hint'))
            .toHaveTextContent('Anteil folgt der Anlagegruppe');
        expect(within(row).getByTestId('ea-asset-group-booking-hint'))
            .toHaveTextContent('Gruppenjahr');
        expect(within(row).queryByTestId('ea-asset-status-badge')).not.toBeInTheDocument();
        expect(within(row).queryByText('rein privat – keine Buchung')).not.toBeInTheDocument();
    });

    /** Eingabe → Debounce → PUT → refetch; deterministic through a stateful SWR mock. */
    async function expectSharePersisted(scope: 'business' | 'nutzungseinlage', before: number, after: number) {
        const user = userEvent.setup();
        serveStatefulAssets([asset({
            id: 1,
            name: 'Anteil-Gut',
            scope,
            is_nutzungseinlage: scope === 'nutzungseinlage',
            business_share: before,
            years: [plan({scope, private_use_percent: 100 - before})],
        })]);

        renderPanel(<EaAssetsPanel year={2026} scope={scope}/>);
        const card = assetCards().getByText('Anteil-Gut').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        await user.clear(input);
        await user.type(input, String(after));

        // Intermediate keystrokes on the way to `after` (e.g. '4' towards
        // '40') are invalid or superseded: exactly one PUT, for the final
        // valid value, after the debounce. AN-06: the final valid draft
        // reads „Speichern folgt …" while the debounce runs.
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Speichern folgt …');
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1), {timeout: 3000});
        expect(updateEaAsset).toHaveBeenCalledWith(1, expect.objectContaining({
            business_share: after,
            is_nutzungseinlage: after <= 50,
        }));
        await waitFor(() => expect(within(card).getByTestId('ea-asset-share-state'))
            .toHaveTextContent('Gespeichert'), {timeout: 3000});
        expect(revalidateEa).toHaveBeenCalledOnce();
        expect(input).toHaveValue(after);
        expect(confirmMock).not.toHaveBeenCalled();
    }

    it('speichert 40 % im Nutzungsverzeichnis während der Eingabe (#385, Owner 2026-12-10)', async () => {
        await expectSharePersisted('nutzungseinlage', 0, 40);
    });

    it('speichert eine Anteilsänderung im Anlagenverzeichnis während der Eingabe (#385, Owner 2026-12-10)', async () => {
        await expectSharePersisted('business', 60, 70);
    });

    it('blockt 40 % im Anlagenverzeichnis nach D-131/#289 ohne Speicherung während der Eingabe (#385, Owner 2026-12-10)', async () => {
        const user = userEvent.setup();
        setAssets(asset({
            id: 1,
            name: 'Betriebs-Gut',
            scope: 'business',
            business_share: 60,
            years: [plan({private_use_percent: 40})],
        }));

        renderPanel(<EaAssetsPanel year={2026} scope="business"/>);

        const card = assetCards().getByText('Betriebs-Gut').closest('article') as HTMLElement;
        const input = within(card).getByTestId('ea-asset-share-input');
        expect(input).toHaveAttribute('min', '50');
        await user.clear(input);
        await user.type(input, '40');

        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(within(card).getByTestId('ea-asset-share-error')).toHaveTextContent('50–100 % in 5-%-Schritten');
        expect(within(card).getByTestId('ea-asset-share-state')).toHaveTextContent('Nicht gespeichert');
        // Weder Debounce noch Verlassen des Feldes speichern den ungültigen Wert.
        await user.tab();
        expect(updateEaAsset).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ea-share-simulation-run')).not.toBeInTheDocument();
    });
});

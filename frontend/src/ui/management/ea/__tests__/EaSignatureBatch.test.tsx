import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    useEaDocuments,
    useEaMonth,
    useEaSignatures,
    createEaSignature,
    type EaDocument,
    type EaMonthLine,
    type EaSignature,
} from '../../../../logic/useEa';
import { signAllEaSignatures, useEaSignatureBatchPreview } from '../../../../logic/eaSignatureBatchApi';
import { renderWithProviders } from '../../../../test-setup';
import EaSignaturePanel from '../EaSignaturePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaSignatures: vi.fn(),
        useEaDocuments: vi.fn(),
        useEaMonth: vi.fn(),
        createEaSignature: vi.fn(),
    };
});

vi.mock('../../../../logic/eaSignatureBatchApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/eaSignatureBatchApi')>();
    return {
        ...actual,
        signAllEaSignatures: vi.fn(),
        useEaSignatureBatchPreview: vi.fn(),
    };
});

function swrResult<R>(data: unknown, mutate: () => void = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

const signature = (overrides: Partial<EaSignature> = {}): EaSignature => ({
    id: 7,
    year: 2026,
    month: 5,
    ea_document_id: null,
    provider: 'signaturdienst',
    status: 'signed',
    signed_at: '2026-05-31T10:00:00+02:00',
    note: null,
    ...overrides,
});

function renderPanel(mutate: () => void = vi.fn(), onOpenReceipts?: () => void) {
    vi.mocked(useEaSignatureBatchPreview).mockReturnValue(swrResult<ReturnType<typeof useEaSignatureBatchPreview>>({
        year: 2026,
        months: [
            {month: 1, action: 'create', reason: null},
            {month: 2, action: 'create', reason: null},
            {month: 3, action: 'skip', reason: 'missing_receipts', missing_receipts: ['R-3'], count: 1},
            {month: 4, action: 'skip', reason: 'already_signed'},
        ],
        count: 2,
    }));
    vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>(
        {signatures: [signature()]},
        mutate,
    ));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>({lines: []}));
    return renderWithProviders(
        <EaSignaturePanel year={2026} month={5} onOpenReceipts={onOpenReceipts}/>,
    );
}

/** Minimal month line; the completeness pre-check only reads `receipt_no`. */
const monthLine = (overrides: Partial<EaMonthLine> = {}): EaMonthLine => ({
    type: 'A',
    day: 3,
    description: 'Kamera',
    amount_cents: 10000,
    business_amount_cents: 10000,
    vat_kind: null,
    receipt_no: 'R-1',
    warnings: [],
    hints: [],
    ...overrides,
});

describe('EaSignaturePanel — Sammelsignatur', () => {
    beforeEach(() => {
        vi.mocked(signAllEaSignatures).mockReset();
        vi.mocked(signAllEaSignatures).mockResolvedValue({
            created: [],
            skipped: [],
            count: 0,
        });
    });

    it('öffnet den Sammel-Dialog neben „Signatur erfassen“ und schließt ihn mit Abbrechen sowie Escape', async () => {
        const user = userEvent.setup();
        renderPanel();

        const open = screen.getByTestId('ea-signature-batch-open');
        expect(open).toHaveTextContent('Alle offenen Monate signieren');
        expect(screen.getByTestId('ea-signature-open')).toBeVisible();

        await user.click(open);
        expect(screen.getByTestId('ea-signature-batch-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-signature-batch-dialog')).toHaveTextContent(
            /nur vollständige Monate bis einschließlich des aktuellen Monats im Jahr 2026/,
        );
        expect(screen.getByTestId('ea-signature-batch-dialog')).toHaveTextContent(
            'Bereits signierte Monate bleiben unverändert.',
        );

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));
        expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument();

        await user.click(open);
        expect(screen.getByTestId('ea-signature-batch-dialog')).toBeVisible();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument());
    });

    it('listet die betroffenen Monate mit Status, bevor bestätigt wird (#251)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));

        const preview = screen.getByTestId('ea-signature-batch-preview');
        expect(preview).toHaveTextContent('Betroffene Monate');
        expect(screen.getByTestId('ea-signature-batch-month-1')).toHaveTextContent('offen – wird signiert');
        expect(screen.getByTestId('ea-signature-batch-month-3')).toHaveTextContent('unvollständig – 1 Beleg(e) fehlen');
        expect(screen.getByTestId('ea-signature-batch-month-4')).toHaveTextContent('bereits signiert – bleibt unverändert');
        expect(screen.getByTestId('ea-signature-batch-preview-count')).toHaveTextContent('2 Monate werden signiert.');
        // The preview is read-only: only the confirmation posts.
        expect(signAllEaSignatures).not.toHaveBeenCalled();
    });

    it('unterscheidet die manuelle Erfassung vom Abschluss über die signierte Monats-PDF (#276)', async () => {
        const user = userEvent.setup();
        const onOpenReceipts = vi.fn();
        renderPanel(vi.fn(), onOpenReceipts);

        expect(screen.getByText(/Die manuelle Erfassung dokumentiert nur; der Abschluss erfordert den Upload der signierten Monats-PDF über „Monat signieren" in der Monatsübersicht\./))
            .toBeVisible();

        await user.click(screen.getByTestId('ea-signature-open-receipts'));
        expect(onOpenReceipts).toHaveBeenCalledTimes(1);
    });

    it('bietet im Sammel-Dialog genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        const dialog = screen.getByTestId('ea-signature-batch-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        // Die Fußzeile behält ihren beschrifteten Ausweg.
        expect(within(dialog).getByRole('button', {name: 'Abbrechen'})).toBeVisible();

        await user.click(dismissals[0]);
        expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument();
    });

    it('meldet nach dem Erfolg die Anzahl erfasster Signaturen, die übersprungenen Monate und lädt die Liste neu', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn();
        vi.mocked(signAllEaSignatures).mockResolvedValue({
            created: [
                {year: 2026, month: 1},
                {year: 2026, month: 2},
            ],
            skipped: [{month: 6, reason: 'Monat ist unvollständig: 2 Belege fehlen.'}],
            count: 2,
        });
        renderPanel(mutate);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.type(screen.getByLabelText(/Notiz/), 'Sammel-Erfassung');
        await user.click(screen.getByTestId('ea-signature-batch-confirm'));

        await waitFor(() => expect(signAllEaSignatures).toHaveBeenCalledWith({
            year: 2026,
            provider: 'signaturdienst',
            status: 'signed',
            note: 'Sammel-Erfassung',
        }));
        expect(mutate).toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument());

        const result = screen.getByTestId('ea-signature-batch-result');
        expect(result).toBeVisible();
        expect(result).toHaveTextContent('2 Signaturen erfasst.');
        expect(result).toHaveTextContent('Bereits signierte Monate blieben unverändert.');
        expect(result).toHaveTextContent('Übersprungene Monate:');
        expect(result).toHaveTextContent('Juni: Monat ist unvollständig: 2 Belege fehlen.');
    });

    it('zeigt bei einem Fehler eine deutsche Meldung, lässt den Dialog offen und lädt die Liste nicht neu', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn();
        vi.mocked(signAllEaSignatures).mockRejectedValue(new Error('Sammelsignatur abgelehnt.'));
        renderPanel(mutate);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-batch-confirm'));

        await waitFor(() => expect(screen.getByTestId('ea-signature-batch-error')).toBeVisible());
        expect(screen.getByTestId('ea-signature-batch-error')).toHaveTextContent('Sammelsignatur abgelehnt.');
        expect(screen.getByTestId('ea-signature-batch-dialog')).toBeVisible();
        expect(screen.queryByTestId('ea-signature-batch-result')).not.toBeInTheDocument();
        expect(mutate).not.toHaveBeenCalled();
    });

    it('aktiviert die Sammelsignatur erst bei gültigem Formular (#123)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        const confirm = screen.getByTestId('ea-signature-batch-confirm');
        expect(confirm).toBeDisabled();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');

        expect(confirm).toBeEnabled();
    });
});

describe('EaSignaturePanel — Vollständigkeits-Vorprüfung (#123)', () => {
    const document = (overrides: Partial<EaDocument> = {}): EaDocument => ({
        id: 42,
        year: 2026,
        month: 5,
        receipt_no: 'R-1',
        original_name: 'beleg-42.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
        status: 'uploaded',
        sha256: 'hash',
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
        ...overrides,
    });

    function preparePanel(lines: EaMonthLine[], documents: EaDocument[] = []) {
        vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>(
            {signatures: [signature()]},
            vi.fn(),
        ));
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents}));
        vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>({lines}));
        return renderWithProviders(<EaSignaturePanel year={2026} month={5}/>);
    }

    beforeEach(() => {
        vi.mocked(createEaSignature).mockReset();
    });

    it('sperrt die Signatur, wenn eine Buchung des Monats keinen Beleg hat, und nennt die Nummer', async () => {
        const user = userEvent.setup();
        preparePanel([monthLine()]);

        await user.click(screen.getByTestId('ea-signature-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Der Monat 05/2026 ist unvollständig: 1 Beleg(e) fehlen');
        expect(alert).toHaveTextContent(/Fehlende Belege: R-1/);
        expect(createEaSignature).not.toHaveBeenCalled();
    });

    it('lässt eine vollständige Beleglage signieren', async () => {
        const user = userEvent.setup();
        preparePanel([monthLine()], [document()]);
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature(), is_test: false});

        await user.click(screen.getByTestId('ea-signature-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(createEaSignature).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 5,
            provider: 'signaturdienst',
        })));
    });
});

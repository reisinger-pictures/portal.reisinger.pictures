import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    useEaDocuments,
    useEaMonth,
    useEaSignatures,
    createEaSignature,
    prepareEaClosing,
    type EaClosingPreparationResponse,
    type EaDocument,
    type EaMonthLine,
    type EaSignature,
} from '../../../../logic/useEa';
import { signAllEaSignatures, useEaSignatureBatchPreview } from '../../../../logic/eaSignatureBatchApi';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import type { ConfirmOptions } from '../../../components/UIContext';
import EaSignaturePanel from '../EaSignaturePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaSignatures: vi.fn(),
        useEaDocuments: vi.fn(),
        useEaMonth: vi.fn(),
        createEaSignature: vi.fn(),
        // #392-F3: die Jahresvorbereitung läuft vor dem Sammellauf.
        prepareEaClosing: vi.fn(),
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

function renderPanel(
    mutate: () => void = vi.fn(),
    onOpenReceipts?: () => void,
    previewOverride?: ReturnType<typeof useEaSignatureBatchPreview>,
    confirm?: (options: ConfirmOptions) => Promise<boolean>,
) {
    vi.mocked(useEaSignatureBatchPreview).mockReturnValue(previewOverride ?? swrResult<ReturnType<typeof useEaSignatureBatchPreview>>({
        year: 2026,
        months: [
            {month: 1, action: 'create', reason: null},
            {month: 2, action: 'create', reason: null},
            {month: 3, action: 'skip', reason: 'missing_receipts', missing_receipts: ['R-3'], count: 1},
            {month: 4, action: 'skip', reason: 'already_signed'},
            {month: 5, action: 'skip', reason: 'pending_afa'},
        ],
        count: 2,
    }));
    vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>(
        {signatures: [signature()]},
        mutate,
    ));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>({lines: []}));
    const panel = <EaSignaturePanel year={2026} month={5} onOpenReceipts={onOpenReceipts}/>;
    return renderWithProviders(
        confirm === undefined ? panel : (
            <ModalConfirmContext.Provider value={{confirm}}>{panel}</ModalConfirmContext.Provider>
        ),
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
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue({
            prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
            year: 2026,
            month: null,
        } satisfies EaClosingPreparationResponse);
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
        // MS-01: ehrlich als Erfassung labeln, nicht als rechtsverbindliches Signieren.
        expect(open).toHaveTextContent('Alle offenen Monate als signiert erfassen');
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
        expect(screen.getByTestId('ea-signature-batch-month-1')).toHaveTextContent('offen – wird als signiert erfasst');
        expect(screen.getByTestId('ea-signature-batch-month-3')).toHaveTextContent('unvollständig – 1 Beleg(e) fehlen');
        expect(screen.getByTestId('ea-signature-batch-month-4')).toHaveTextContent('bereits signiert – bleibt unverändert');
        // MS-03: `pending_afa` wird nach der Vorbereitung im Lauf erfasst —
        // kein Skip in der Zählung, die Anzeige sagt es ausdrücklich.
        expect(screen.getByTestId('ea-signature-batch-month-5')).toHaveTextContent(
            'Abschlussvorbereitung ausstehend – wird vorbereitet und dann erfasst',
        );
        expect(screen.getByTestId('ea-signature-batch-preview-count')).toHaveTextContent('3 Monate werden als signiert erfasst.');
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

    it('bietet im Sammel-Dialog genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        const dialog = screen.getByTestId('ea-signature-batch-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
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
            // MS-02: die API liefert englische Reason-Codes, keine deutschen Sätze.
            skipped: [
                {month: 6, reason: 'missing_receipts', missing_receipts: ['R-6a', 'R-6b'], count: 2},
                {month: 7, reason: 'pending_afa'},
                {month: 8, reason: 'already_signed'},
                {month: 9, reason: 'unbekannter_code'},
            ],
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
        // #392-F3: die Jahresvorbereitung läuft vor dem Sammellauf.
        expect(prepareEaClosing).toHaveBeenCalledWith(2026);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(signAllEaSignatures).mock.invocationCallOrder[0]);
        expect(mutate).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument());

        const result = screen.getByTestId('ea-signature-batch-result');
        expect(result).toBeVisible();
        expect(result).toHaveTextContent('2 Signaturen erfasst.');
        expect(result).toHaveTextContent('Bereits signierte Monate blieben unverändert.');
        expect(result).toHaveTextContent('Übersprungene Monate:');
        expect(result).toHaveTextContent('Juni: unvollständig – 2 Beleg(e) fehlen');
        expect(result).toHaveTextContent('Juli: Abschlussvorbereitung ausstehend');
        expect(result).toHaveTextContent('August: bereits signiert');
        // Nur der Fallback für einen unbekannten Code darf den Code zeigen.
        expect(result).toHaveTextContent('September: Unbekannter Grund (unbekannter_code)');
        expect(result).not.toHaveTextContent('missing_receipts');
        expect(result).not.toHaveTextContent('pending_afa');
        expect(result).not.toHaveTextContent('already_signed');
    });

    // MS-15: das Erfolgsbanner gehört zu seinem Jahr — nach einem
    // Jahreswechsel darf es nicht für den falschen Kontext weiterlaufen.
    it('verwirft das Erfolgsbanner beim Jahreswechsel (MS-15)', async () => {
        const user = userEvent.setup();
        vi.mocked(signAllEaSignatures).mockResolvedValue({
            created: [{year: 2026, month: 1}],
            skipped: [],
            count: 1,
        });
        const {rerender} = renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-batch-confirm'));
        expect(await screen.findByTestId('ea-signature-batch-result')).toBeVisible();

        rerender(<EaSignaturePanel year={2027} month={5}/>);
        expect(screen.queryByTestId('ea-signature-batch-result')).not.toBeInTheDocument();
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

    // #402/Item 4: scheitert die Jahresvorbereitung vor dem Sammellauf
    // (#392-F3 — sonst bliebe der Dezember mit offener AfA stehen), wird
    // gar nichts erfasst: kein `signAll`, keine Listen-Neuladung, der
    // Dialog bleibt mit der deutschen Servermeldung offen.
    it('erfasst nichts, wenn die Jahresvorbereitung vor dem Sammellauf scheitert (#402)', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn();
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Jahr nicht buchbar.'),
            {
                status: 422,
                info: {message: 'Das Jahr 2026 ist nicht als Buchungsjahr verfügbar.'},
            },
        ));
        renderPanel(mutate);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-batch-confirm'));

        await waitFor(() => expect(prepareEaClosing).toHaveBeenCalledWith(2026));
        expect(await screen.findByTestId('ea-signature-batch-error')).toHaveTextContent(
            'Das Jahr 2026 ist nicht als Buchungsjahr verfügbar.',
        );
        expect(signAllEaSignatures).not.toHaveBeenCalled();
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

    // MS-01: der Dialog selbst sagt vor dem Bestätigen, was der Batch nicht tut.
    it('erklärt im Dialog sichtbar, dass keine PDF hochgeladen und kein Monat abgeschlossen wird', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));

        const explanation = screen.getByTestId('ea-signature-batch-explanation');
        expect(explanation).toBeVisible();
        expect(explanation).toHaveTextContent('Es wird nur die bereits erfolgte Signatur erfasst');
        expect(explanation).toHaveTextContent('Es wird keine PDF hochgeladen und kein Monat abgeschlossen.');
        expect(explanation).toHaveTextContent('signierte Monats-PDF laden Sie anschließend je Monat');
        // MS-16: aria-labelledby zeigt auf die sichtbare Überschrift.
        // MS-01: Öffner, Titel und Confirm nennen die Erfassung, nicht das Signieren selbst.
        const dialog = screen.getByTestId('ea-signature-batch-dialog');
        const heading = within(dialog).getByRole('heading', {name: 'Alle offenen Monate als signiert erfassen'});
        expect(dialog).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByTestId('ea-signature-batch-open')).toHaveTextContent('Alle offenen Monate als signiert erfassen');
        expect(screen.getByTestId('ea-signature-batch-confirm')).toHaveTextContent('Alle offenen Monate als signiert erfassen');
    });

    // MS-16: Feldfehler im Batch-Dialog per aria-describedby zugeordnet.
    it('ordnet den Anbieter-Feldfehler per aria-describedby zu', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        const provider = screen.getByLabelText(/Anbieter/);
        await user.click(provider);
        await user.tab();

        const error = await screen.findByText('Bitte einen Anbieter wählen');
        expect(provider).toHaveAttribute('aria-describedby', error.id);
        expect(provider).toHaveAttribute('aria-invalid', 'true');
    });

    // MS-03: Bestätigen ist gesperrt, solange die Vorschau lädt.
    it('sperrt den Confirm, solange die Vorschau lädt, und zeigt den Hinweis', async () => {
        const user = userEvent.setup();
        const loadingPreview = {
            data: undefined,
            error: undefined,
            isLoading: true,
            mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaSignatureBatchPreview>;
        renderPanel(vi.fn(), undefined, loadingPreview);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');

        expect(screen.getByTestId('ea-signature-batch-confirm')).toBeDisabled();
        expect(screen.getByTestId('ea-signature-batch-preview-hint')).toHaveTextContent(
            'Die Monatsliste wird geladen. Bestätigen ist erst nach dem Laden möglich.',
        );
        expect(signAllEaSignatures).not.toHaveBeenCalled();
    });

    // MS-03: Bestätigen bleibt nach fehlgeschlagener Vorschau gesperrt.
    it('sperrt den Confirm nach fehlgeschlagener Vorschau und zeigt den Hinweis', async () => {
        const user = userEvent.setup();
        const failedPreview = {
            data: undefined,
            error: new Error('Vorschau nicht verfügbar'),
            isLoading: false,
            mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaSignatureBatchPreview>;
        renderPanel(vi.fn(), undefined, failedPreview);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');

        expect(screen.getByTestId('ea-signature-batch-preview')).toHaveTextContent(
            'Die Monatsliste konnte nicht geladen werden.',
        );
        expect(screen.getByTestId('ea-signature-batch-confirm')).toBeDisabled();
        expect(screen.getByTestId('ea-signature-batch-preview-hint')).toHaveTextContent(
            'Bestätigen ist erst nach erfolgreichem Laden möglich.',
        );
        expect(signAllEaSignatures).not.toHaveBeenCalled();
    });

    // MS-04: Escape schließt während der laufenden Sammelsignatur nicht.
    it('schließt bei Escape während der Speicherung nicht', async () => {
        const user = userEvent.setup();
        let resolvePrepare: (value: EaClosingPreparationResponse) => void = () => undefined;
        vi.mocked(prepareEaClosing).mockImplementationOnce(() => new Promise<EaClosingPreparationResponse>((resolve) => {
            resolvePrepare = resolve;
        }));
        renderPanel();

        expect(screen.getByTestId('ea-signature-batch-open')).toHaveClass('min-h-11', 'md:min-h-0');
        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-batch-confirm'));

        await waitFor(() => expect(prepareEaClosing).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', {name: 'Schließen'})).toBeDisabled();
        // MS-06/MS-07/MS-12: Arbeitszustand am Confirm, begrenzte Dialogbox.
        const confirmButton = screen.getByTestId('ea-signature-batch-confirm');
        expect(confirmButton).toHaveAttribute('aria-busy', 'true');
        expect(confirmButton).toHaveTextContent(/Signaturen werden erfasst/);
        expect(confirmButton).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-signature-batch-dialog')).toHaveClass('max-h-90dvh', 'overflow-y-auto');
        expect(confirmButton.closest('.form-actions')).toHaveClass('sticky', 'bottom-0');
        await user.keyboard('{Escape}');
        expect(screen.getByTestId('ea-signature-batch-dialog')).toBeVisible();
        expect(signAllEaSignatures).not.toHaveBeenCalled();

        resolvePrepare({
            prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
            year: 2026,
            month: null,
        });

        await waitFor(() => expect(signAllEaSignatures).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument());
    });

    // MS-11: getippte Notiz im Batch-Dialog nicht still verwerfen.
    it('fragt vor dem Verwerfen einer getippten Notiz im Sammel-Dialog nach', async () => {
        const user = userEvent.setup();
        const confirm = vi.fn().mockResolvedValue(false);
        renderPanel(vi.fn(), undefined, undefined, confirm);

        await user.click(screen.getByTestId('ea-signature-batch-open'));
        await user.type(screen.getByLabelText(/Notiz/), 'Sammel-Notiz');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(screen.getByTestId('ea-signature-batch-dialog')).toBeVisible();
        expect(screen.getByLabelText(/Notiz/)).toHaveValue('Sammel-Notiz');

        confirm.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByTestId('ea-signature-batch-dialog')).not.toBeInTheDocument());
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
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue({
            prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
            year: 2026,
            month: null,
        } satisfies EaClosingPreparationResponse);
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

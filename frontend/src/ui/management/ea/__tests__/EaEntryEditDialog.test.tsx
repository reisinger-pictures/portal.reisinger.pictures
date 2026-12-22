import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    deleteEaDocument,
    revalidateEa,
    updateEaEntry,
    uploadEaDocument,
    useEaDocuments,
    useEaReference,
    type EaDocument,
    type EaDocumentOcrResponse,
    type EaEntry,
    type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import {EA_DOCUMENT_ACCEPT} from '../../../../logic/eaUpload';
import { UIContext, type UIContextType } from '../../../components/UIContext';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import EaEntryEditDialog from '../EaEntryEditDialog';
import {stubPreviewUrls} from './previewUrlStub';

stubPreviewUrls();

const {confirmMock, showToastMock} = vi.hoisted(() => ({confirmMock: vi.fn(), showToastMock: vi.fn()}));

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaReference: vi.fn(),
        useEaDocuments: vi.fn(),
        updateEaEntry: vi.fn(),
        uploadEaDocument: vi.fn(),
        deleteEaDocument: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const reference: EaReference = {
    business_year: 2026,
    units: {money: 'EUR', time: 'Minuten', share: '%', rate: '%'},
    expense_kinds: [
        {type: 'Software', e1a: '9190 - Provisionen', share_percent: 100},
        {type: 'Wareneinkäufe', e1a: '9100 - Waren', share_percent: 100},
        {type: 'Ohne Vorgabe', e1a: null, share_percent: null},
    ],
    income_kinds: [
        {type: 'Honorar', e1a: '9040 - Honorare', share_percent: 100},
        {type: 'Vermietung Einnahmen', e1a: 'E1B 9460 - Mieteinnahmen', share_percent: 100},
    ],
    vat_kinds: [],
    vehicle_types: [],
    payment_methods: [],
    projects: [],
    travel: {countries: [], domestic: {day_cents: 3000, night_cents: 1700}},
    holidays: [],
    income_tax: {
        stages: [],
        tax_free_threshold_cents: 0,
        basic_allowance: {limit_cents: 0, rate_per_10000: 0, maximum_cents: 0},
    },
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
};

const baseEntry: EaEntry = {
    id: 5, year: 2026, month: 5, day: 12, direction: 'expense', kind_type: 'Software',
    e1a_code: '9190', business_share: 100, amount_cents: 10000, business_amount_cents: 10000,
    vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-7',
    category: 'Software', description: 'Abo Software', note: null, checks: [],
};

const receiptDocument = (overrides: Partial<EaDocument> = {}): EaDocument => ({
    id: 42, year: 2026, month: 5, receipt_no: 'R-7', original_name: 'alter-beleg.pdf',
    mime_type: 'application/pdf', size_bytes: 1024, status: 'unsigned', sha256: 'hash',
    signed_at: null, signed_sha256: null, signed_storage_path: null, signed_size_bytes: null,
    linked_entry_ids: [5], total_cents: null, allocated_cents: 0, remaining_cents: null,
    positions: [], ocr: null,
    ...overrides,
});

function renderDocuments(documents: EaDocument[]) {
    vi.mocked(useEaDocuments).mockReturnValue(
        swrResult<ReturnType<typeof useEaDocuments>>({documents}),
    );
}

function uiContext(): UIContextType {
    return {
        confirm: confirmMock,
        showToast: showToastMock,
        hasUnsavedChanges: false,
        setUnsavedChanges: vi.fn(),
    };
}

function renderEdit(entry: EaEntry = baseEntry, referenceData: EaReference = reference) {
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(referenceData));
    const ui = uiContext();
    renderWithProviders(
        <UIContext.Provider value={ui}>
            <EaEntryEditDialog entry={entry} onClose={() => {}}/>
        </UIContext.Provider>,
    );
    return screen.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
}

beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockReset();
    confirmMock.mockResolvedValue(true);
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
    vi.mocked(updateEaEntry).mockResolvedValue({entry: baseEntry});
    vi.mocked(deleteEaDocument).mockResolvedValue(undefined);
    const uploadResponse: EaDocumentOcrResponse = {
        document: receiptDocument({id: 99, original_name: 'neuer-beleg.pdf'}),
        ocr: {
            status: 'ok', reason_code: null, reason: null, text: '',
            external_receipt_no: null, date: null, amount_cents: null,
            expected_amount_cents: null, expected_date: null,
            candidates: [], checked_at: null,
        },
    };
    vi.mocked(uploadEaDocument).mockResolvedValue(uploadResponse);
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
    vi.mocked(useEaDocuments).mockReturnValue(
        swrResult<ReturnType<typeof useEaDocuments>>({documents: []}),
    );
});

describe('EaEntryEditDialog · Kategorie und Anteil (D-107/D-110)', () => {
    // #170: der Kategoriewechsel setzte den Anteil still auf den Vorgabewert
    // der neuen Art und überschrieb damit einen gespeicherten Wert (real:
    // N-2026-001/002, business_amount_cents hätte sich verdoppelt).
    it('behält den gespeicherten Betriebsanteil beim Kategoriewechsel (#170)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, business_share: 20, business_amount_cents: 2000});
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveValue(20);

        // „Software" hat 100 % Katalogvorgabe, „Ohne Vorgabe" gar keine.
        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Ohne Vorgabe');
        expect(share).toHaveValue(20);
        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Software');
        expect(share).toHaveValue(20);

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            business_share: 20,
        }));
    });

    it('übernimmt beim Wählen den Vorgabewert aus der Katalogzeile, überschreibt ihn aber nicht (D-110)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ 9190 · Provisionen');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveValue(100);

        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Ohne Vorgabe');
        expect(share).toHaveValue(100);
        await user.clear(share);
        await user.type(share, '60');
        expect(share).toHaveValue(60);

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            kind_type: 'Ohne Vorgabe',
            category: 'Ohne Vorgabe',
            business_share: 60,
            e1a_code: null,
        }));
    });

    // #105: die Reparatur von amountCentsOrNull darf negative Cent nicht ablehnen.
    it('akzeptiert einen negativen Betrag als Korrektur (#105)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const amount = within(dialog).getByLabelText('Betrag (€)');
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        await user.clear(amount);
        await user.type(amount, '-70,00');
        expect(save).toBeEnabled();
        expect(within(dialog).queryByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).not.toBeInTheDocument();

        await user.click(save);
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({amount_cents: -7000}));
    });

    // #240: gleiche Grenze wie im Anlegen-Dialog (sichere ganze Cent).
    // BE-01: die Vorbelegung nutzt denselben Tausenderpunkt wie die Liste —
    // `1.234,56` bleibt ohne Editierung speicherbar und wird zu 123456 Cent.
    it('belegt Beträge ab 1.000 € mit Tausenderpunkt vor und speichert sie unverändert (BE-01)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, amount_cents: 123456, business_amount_cents: 123456});
        const amount = within(dialog).getByLabelText('Betrag (€)');
        expect(amount).toHaveValue('1.234,56');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({amount_cents: 123456}));
    });

    // #402/Item 11: auch zweistellige Tausendergruppen werden mit Punkt
    // vorbelegt (`1234567` ct → „12.345,67“) und überstehen das Speichern
    // ohne Editierung als ganze Cent.
    it('belegt Beträge ab 10.000 € mit zwei Tausenderpunkten vor und speichert sie unverändert (#402)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, amount_cents: 1234567, business_amount_cents: 1234567});
        const amount = within(dialog).getByLabelText('Betrag (€)');
        expect(amount).toHaveValue('12.345,67');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({amount_cents: 1234567}));
    });

    it('liest einen manuell getippten Betrag mit Tausenderpunkt als ganze Cent (BE-01)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const amount = within(dialog).getByLabelText('Betrag (€)');

        await user.clear(amount);
        await user.type(amount, '1.234,56');
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({amount_cents: 123456}));
    });

    it('lehnt einen Betrag mit drei Nachkommastellen mit deutscher Meldung ab (BE-01)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const amount = within(dialog).getByLabelText('Betrag (€)');

        await user.clear(amount);
        await user.type(amount, '1.234,567');
        await user.tab();

        expect(within(dialog).getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('lehnt einen Betrag außerhalb sicherer ganzer Cent ab (#240)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const amount = within(dialog).getByLabelText('Betrag (€)');

        await user.clear(amount);
        await user.type(amount, '10000000000000000');
        await user.tab();

        expect(within(dialog).getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('blockiert den Save bei leerer Kategorie und bei leerer Belegnummer', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const category = within(dialog).getByLabelText('Kategorie');
        const receipt = within(dialog).getByLabelText('Belegnummer');
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        await user.selectOptions(category, '');
        expect(within(dialog).getByText('Bitte eine Kategorie auswählen')).toBeVisible();
        expect(save).toBeDisabled();

        await user.selectOptions(category, 'Software');
        expect(save).toBeEnabled();

        await user.clear(receipt);
        expect(save).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('zeigt eine abweichende Altkategorie und übernimmt sie nur auf ausdrücklichen Klick (D-107)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, category: 'Büro'});
        const hint = within(dialog).getByTestId('ea-entry-category-mismatch');
        expect(hint).toHaveTextContent('Büro');

        await user.click(within(hint).getByRole('button', {name: 'Kategorie aus der Art übernehmen'}));
        expect(within(dialog).queryByTestId('ea-entry-category-mismatch')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({category: 'Software'}));
    });
});

describe('EaEntryEditDialog · Kennzahl (D-117/EUE-034)', () => {
    // D-117: 9100 speichert direkt; der offene WEB-Posten ist ein Monats-Check.
    it('speichert KZ 9100 ohne Bestätigungsdialog (D-117)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({
            ...baseEntry, kind_type: 'Wareneinkäufe', e1a_code: '9100', category: 'Wareneinkäufe',
        });
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ 9100 · Waren');
        expect(within(dialog).queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();
        // `isValid` wird von React Hook Form erst nach der ersten Validierung
        // gesetzt; der Speichern-Knopf folgt asynchron.
        await waitFor(() => expect(save).toBeEnabled());

        await user.click(save);
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            kind_type: 'Wareneinkäufe',
            category: 'Wareneinkäufe',
            e1a_code: '9100',
        }));
    });

    // Regression: sobald ein Brand seine Artenliste gespeichert hat, normalisiert
    // EaKindService::canonicalKz `e1a` auf den bare Code; `catalogName()` liefert
    // dann keinen Namen. Die Zeile darf keinen hängenden Trenner "→ 9190 · " zeigen.
    it('zeigt bei gespeicherter Artenliste ohne Namen nur die KZ, ohne hängenden Trenner', async () => {
        const user = userEvent.setup();
        const bareKzReference: EaReference = {
            ...reference,
            expense_kinds: [{type: 'Software', e1a: '9190', share_percent: 100}],
        };
        const dialog = renderEdit(baseEntry, bareKzReference);

        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Software');

        const details = within(dialog).getByTestId('ea-kind-details');
        expect(details).toHaveTextContent('→ 9190');
        // `toHaveTextContent` normalisiert Whitespace: die exakte Form schließt "· " aus.
        expect(details).toHaveTextContent(/^→ 9190$/);
    });

    // #239: Escape und ✕ verwerfen eine geänderte Buchung nicht still.
    it('fragt vor Escape, wenn die Buchung geändert wurde (#239)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        confirmMock.mockResolvedValue(false);
        vi.mocked(useEaReference).mockReturnValue(
            swrResult<ReturnType<typeof useEaReference>>(reference),
        );
        renderWithProviders(
            <UIContext.Provider value={uiContext()}>
                <ModalConfirmContext.Provider value={{confirm: confirmMock}}>
                    <EaEntryEditDialog entry={baseEntry} onClose={onClose}/>
                </ModalConfirmContext.Provider>
            </UIContext.Provider>,
        );

        const dialog = screen.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
        await user.type(within(dialog).getByLabelText('Beschreibung'), ' geändert');
        await user.keyboard('{Escape}');

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(within(dialog).getByLabelText('Beschreibung')).toHaveValue('Abo Software geändert');

        confirmMock.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await expect.poll(() => onClose.mock.calls.length).toBe(1);
    });

    it('sendet bei Vermietung E1B 9460 statt 9040 (EUE-034)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <UIContext.Provider value={uiContext()}>
                <EaEntryEditDialog
                    entry={{
                        ...baseEntry, direction: 'income', kind_type: 'Vermietung Einnahmen',
                        e1a_code: 'E1B 9460', category: 'Vermietung Einnahmen',
                    }}
                    onClose={() => {}}
                />
            </UIContext.Provider>,
        );
        const dialog = screen.getByRole('dialog', {name: 'Einnahme bearbeiten'});

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ E1B 9460 · Mieteinnahmen');
        expect(within(dialog).queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            e1a_code: 'E1B 9460',
            category: 'Vermietung Einnahmen',
        }));
    });
});

describe('EaEntryEditDialog · Dialog-Rahmen (#157/#234)', () => {
    // #234/#468: Das verwaiste „✕" in einer eigenen Zeile war nicht als Schließen
    // erkennbar. Der Button bleibt in der Kopfzeile, zeigt das Icon-only-✕ mit
    // aria-label „Schließen" (#468 ersetzt das sichtbare Label aus #234) und
    // ist die einzige Verwerfen-Aktion („Abbrechen" hatte dieselbe Wirkung).
    it('bietet genau eine Icon-only-Schließen-Aktion oben rechts (#234, #468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(
            <UIContext.Provider value={uiContext()}>
                <EaEntryEditDialog entry={baseEntry} onClose={onClose}/>
            </UIContext.Provider>,
        );

        const dialog = screen.getByTestId('ea-entry-edit-dialog');
        expect(within(dialog).getByTestId('ea-entry-edit-header')).not.toHaveClass('flex-wrap');
        expect(within(dialog).queryByRole('button', {name: 'Abbrechen'})).not.toBeInTheDocument();

        const close = within(dialog).getByRole('button', {name: 'Schließen'});
        expect(within(dialog).getAllByRole('button', {name: 'Schließen'})).toHaveLength(1);
        expect(close).toHaveAttribute('aria-label', 'Schließen');
        expect(within(close).queryByText('Schließen')).not.toBeInTheDocument();
        expect(close.textContent?.trim() ?? '').toBe('');
        expect(close.querySelector('svg')).toBeInTheDocument();
        expect(close).toHaveClass('shrink-0');

        await user.click(close);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

/** #237: vier fachliche Abschnitte statt eines einzigen flachen Rasters. */
describe('EaEntryEditDialog · Feldgruppierung (#237)', () => {
    const sections: Array<[string, string, string[]]> = [
        ['Buchungsdaten', 'ea-entry-edit-section-buchungsdaten', ['Datum', 'Kategorie']],
        ['Beschreibung und Betrag', 'ea-entry-edit-section-beschreibung-betrag', ['Beschreibung', 'Betrag (€)']],
        ['Anteil und Beleg', 'ea-entry-edit-section-anteil-beleg',
            ['Betriebsanteil (%)', 'Belegnummer', 'Eigene Belegnummer']],
        ['Zuordnung und Steuer', 'ea-entry-edit-section-zuordnung-steuer',
            ['Zahlungsart', 'EA-Projekt', 'USt-Behandlung', 'Notiz']],
    ];

    it('gruppiert alle Felder in semantischen Abschnitten mit 1-/2-Spalten-Raster', () => {
        const dialog = renderEdit();

        for (const [legend, testId, labels] of sections) {
            const section = within(dialog).getByTestId(testId);
            expect(section).toHaveTextContent(legend);
            expect(within(dialog).getByRole('group', {name: legend})).toBe(section);
            expect(section.querySelector('.grid')).toHaveClass('grid-cols-1', 'md:grid-cols-2');
            for (const label of labels) {
                expect(within(section).getByLabelText(label)).toBeInTheDocument();
            }
        }

        // Reihenfolge der Abschnitte entspricht der fachlichen Leserichtung.
        const legends = within(dialog).getAllByRole('group')
            .map((group) => group.querySelector('legend')?.textContent);
        expect(legends).toEqual(sections.map(([legend]) => legend));

        // Die Notiz und die Belegvorschau nutzen die volle Breite ihres Rasters.
        expect(within(dialog).getByLabelText('Notiz').closest('label')).toHaveClass('md:col-span-2');
        expect(within(dialog).getByTestId('ea-entry-receipt-section')).toHaveClass('md:col-span-2');
    });
});

/** #233: Belegvorschau, Ersetzen und Entfernen gehören zum einen Speichern. */
describe('EaEntryEditDialog · Beleg im Dialog (#233)', () => {
    const newPdf = () => new File(['%PDF-1.4 neu'], 'neuer-beleg.pdf', {type: 'application/pdf'});

    it('zeigt den verknüpften Beleg als Same-Origin-Vorschau an', () => {
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        const section = within(dialog).getByTestId('ea-entry-receipt-section');
        const frame = within(section).getByTitle('Vorschau alter-beleg.pdf');
        expect(frame.tagName).toBe('IFRAME');
        expect(frame).toHaveAttribute('src', '/api/management/ea/documents/42/preview');
        expect(within(section).getByLabelText('Beleg auswählen'))
            .toHaveAttribute('accept', EA_DOCUMENT_ACCEPT.join(','));
        expect(within(section).getByText('Beleg auswählen').closest('label'))
            .toHaveClass('min-h-11');
        expect(within(section).getByText('Beleg auswählen')).toBeVisible();
        expect(within(section).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'})).not.toBeChecked();
    });

    // #457: ein verknüpfter signierter Beleg kann im Dialog nicht zum Löschen
    // angeboten werden — Checkbox gesperrt mit deutschem Grund; beim Ersetzen
    // wird er nach dem Speichern auch nicht mehr zu löschen versucht.
    it('bietet das Löschen eines signierten Belegs nicht an und versucht es nach dem Speichern nicht (#457)', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument({status: 'signed', signed_storage_path: 'ea/rp/signed/42/x.pdf'})]);
        const dialog = renderEdit();

        const section = within(dialog).getByTestId('ea-entry-receipt-section');
        const remove = within(section).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'});
        expect(remove).toBeDisabled();
        expect(within(section).getByTestId('ea-entry-signed-document-remove-reason'))
            .toHaveTextContent('Ein Beleg mit signierter Fassung kann nicht gelöscht werden.');
        await user.click(remove);
        expect(remove).not.toBeChecked();

        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(updateEaEntry).toHaveBeenCalledTimes(1));
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });

    it('zeigt eine neu gewählte Ersatzdatei zusätzlich zum aktuellen Beleg als Vorschau (#298)', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();
        const section = within(dialog).getByTestId('ea-entry-receipt-section');

        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());

        expect(within(section).getByTestId('ea-entry-edit-receipt-preview').querySelector('iframe'))
            .toHaveAttribute('src', 'blob:ea-preview');
        // Der gespeicherte Beleg bleibt weiterhin sichtbar.
        expect(within(section).getByTitle('Vorschau alter-beleg.pdf'))
            .toHaveAttribute('src', '/api/management/ea/documents/42/preview');
        expect(within(section).getByText('neuer-beleg.pdf')).toBeInTheDocument();
        expect(within(section).getByRole('button', {name: 'Auswahl entfernen'})).toBeInTheDocument();
        expect(uploadEaDocument).not.toHaveBeenCalled();

        await user.click(within(section).getByRole('button', {name: 'Auswahl entfernen'}));
        expect(within(section).queryByTestId('ea-entry-edit-receipt-preview')).not.toBeInTheDocument();
    });

    it('zeigt Bildbelege als Bild statt als iframe', () => {
        renderDocuments([receiptDocument({
            id: 7, original_name: 'scan.png', mime_type: 'image/png',
        })]);
        const dialog = renderEdit();

        const section = within(dialog).getByTestId('ea-entry-receipt-section');
        expect(within(section).getByRole('img', {name: 'Belegvorschau scan.png'}))
            .toHaveAttribute('src', '/api/management/ea/documents/7/preview');
        expect(within(section).queryByTitle('Vorschau scan.png')).not.toBeInTheDocument();
    });

    it('lädt eine ausgewählte PDF beim Speichern hoch und entfernt den alten Beleg in einem Schritt', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        const remove = within(dialog).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'});
        await user.click(remove);
        expect(remove).toBeChecked();
        // Die Auswahl ersetzt eine zuvor markierte Entfernung.
        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());
        expect(remove).not.toBeChecked();
        expect(within(dialog).getByTestId('ea-entry-receipt-section')).toHaveTextContent('neuer-beleg.pdf');
        const description = within(dialog).getByLabelText('Beschreibung');
        await user.clear(description);
        await user.type(description, 'Neuer Beleg');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        // Der Austausch ist die bewusste Speicheraktion — keine zweite Frage (#231).
        expect(confirmMock).not.toHaveBeenCalled();
        expect(deleteEaDocument).toHaveBeenCalledWith(42);
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            file: expect.any(File), year: 2026, month: 5, receipt_no: 'R-7',
        }));
        // Der bestehende Payload-Vertrag bleibt unverändert vollständig.
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            year: 2026, month: 5, day: 12, direction: 'expense', kind_type: 'Software',
            description: 'Neuer Beleg', amount_cents: 10000, business_share: 100,
            receipt_no: 'R-7', own_receipt_no: null, payment_method: null,
            ea_project_id: null, vat_kind: null, note: null,
        }));
    });

    it('verwendet beim Austausch die geänderte Belegnummer und den geänderten Monat', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());
        const receiptNo = within(dialog).getByLabelText('Belegnummer');
        await user.clear(receiptNo);
        await user.type(receiptNo, 'R-8');
        fireEvent.change(within(dialog).getByLabelText('Datum'), {target: {value: '2026-06-08'}});

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026, month: 6, receipt_no: 'R-8',
        }));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            month: 6, day: 8, receipt_no: 'R-8',
        }));
    });

    it('entfernt den Beleg nur beim Speichern und lädt dann keine Datei hoch', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        await user.click(within(dialog).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'}));
        expect(within(dialog).getByTestId('ea-entry-receipt-section'))
            .toHaveTextContent('Der aktuelle Beleg wird beim Speichern gelöscht.');
        expect(uploadEaDocument).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(deleteEaDocument).toHaveBeenCalledWith(42);
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(updateEaEntry).toHaveBeenCalledTimes(1);
    });

    it('behält die Belegnummer-Validierung auch mit ausgewählter Datei', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();

        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());
        await user.clear(within(dialog).getByLabelText('Belegnummer'));
        expect(within(dialog).getByText('Bitte eine Belegnummer angeben')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('meldet einen fehlgeschlagenen Beleg-Upload, ohne die Buchung zu schreiben', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockRejectedValue({info: {error: 'Die Datei ist ungültig.'}});
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        await user.upload(within(dialog).getByLabelText('Beleg auswählen'), newPdf());
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Die Datei ist ungültig.');
        expect(updateEaEntry).not.toHaveBeenCalled();
    });
});

/** #231/#230: „Beleg löschen“ löscht eine Datei und braucht eine Bestätigung. */
describe('EaEntryEditDialog · Beleg löschen bestätigen (#231)', () => {
    async function markForRemoval() {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();
        await user.click(within(dialog).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'}));
        return {user, dialog};
    }

    it('nennt den Beleg und führt den Lösch- und Speicherschritt erst nach Bestätigung aus', async () => {
        const {user, dialog} = await markForRemoval();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Beleg löschen?',
            message: expect.stringContaining('alter-beleg.pdf'),
            confirmText: 'Beleg löschen',
            confirmColor: 'error',
        }));
        await waitFor(() => expect(deleteEaDocument).toHaveBeenCalledWith(42));
        expect(updateEaEntry).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('bricht das Speichern beim Abbrechen der Bestätigung vollständig ab', async () => {
        confirmMock.mockResolvedValue(false);
        const {user, dialog} = await markForRemoval();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(confirmMock).toHaveBeenCalledTimes(1);
        expect(deleteEaDocument).not.toHaveBeenCalled();
        expect(updateEaEntry).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'})).toBeChecked();
    });
});

/** #172: the own receipt number is a separate, optional field. */
describe('EaEntryEditDialog · eigene Belegnummer (#172)', () => {
    it('zeigt die gespeicherte eigene Nummer und speichert sie getrennt von der Belegnummer', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, own_receipt_no: 'PAP-77'});

        const own = within(dialog).getByLabelText('Eigene Belegnummer');
        expect(own).toHaveValue('PAP-77');
        expect(within(dialog).getByLabelText('Belegnummer')).toHaveValue('R-7');

        await user.clear(own);
        await user.type(own, 'PAP-88');
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            receipt_no: 'R-7',
            own_receipt_no: 'PAP-88',
        }));
    });

    it('schickt ein leeres Feld als null und lässt die Belegnummer unverändert', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, own_receipt_no: 'PAP-77'});

        await user.clear(within(dialog).getByLabelText('Eigene Belegnummer'));
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            receipt_no: 'R-7',
            own_receipt_no: null,
        }));
    });
});

// #393-HIGH1: eine Buchung ohne gespeicherte Nummer bleibt ohne erfundene
// Nummer bearbeitbar; ihr Beleg wird über `linked_entry_ids` gefunden.
// BE-04 ersetzt #393-MEDIUM3: scheitert die Buchung nach dem Upload des
// neuen Belegs, bleibt der bisherige Beleg erhalten (kein Löschen vor dem
// Save) und die Meldung nennt die Dokument-ID des neuen Belegs.
describe('EaEntryEditDialog · Buchung ohne Belegnummer (#393)', () => {
    it('speichert eine Buchung ohne gespeicherte Nummer leer als null', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, receipt_no: null});

        const receiptNo = within(dialog).getByLabelText('Belegnummer');
        expect(receiptNo).toHaveValue('');
        expect(receiptNo).not.toBeRequired();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({receipt_no: null}));
    });

    // BE-17: ein leerer String aus Altbeständen gilt wie null als nummerlos.
    it('behandelt einen leeren Belegnummer-String aus Altbeständen wie null (BE-17)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, receipt_no: ''});

        const receiptNo = within(dialog).getByLabelText('Belegnummer');
        expect(receiptNo).toHaveValue('');
        expect(receiptNo).not.toBeRequired();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({receipt_no: null}));
    });

    it('findet den Beleg einer nummerlosen Buchung über linked_entry_ids', () => {
        renderDocuments([receiptDocument({
            id: 43,
            receipt_no: null,
            original_name: 'Eigenbeleg-05-2026.pdf',
            linked_entry_ids: [5],
        })]);
        const dialog = renderEdit({...baseEntry, receipt_no: null});

        const section = within(dialog).getByTestId('ea-entry-receipt-section');
        expect(section).toHaveTextContent('Eigenbeleg-05-2026.pdf');
        expect(section).not.toHaveTextContent('Für diese Buchung ist kein Beleg hinterlegt.');
    });

    // BE-04: scheitert das Buchungs-Update nach dem Upload, darf der alte
    // Beleg nicht gelöscht worden sein — die Meldung nennt die ID des neuen
    // Belegs und sagt, dass das Original erhalten bleibt.
    it('behält den alten Beleg, wenn die Buchung nach dem Upload scheitert (BE-04)', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockRejectedValueOnce({info: {error: 'Der Server lehnt ab.'}});
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        await user.upload(
            within(dialog).getByLabelText('Beleg auswählen'),
            new File(['%PDF-1.4 neu'], 'neuer-beleg.pdf', {type: 'application/pdf'}),
        );
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        const alert = await within(dialog).findByRole('alert');
        expect(alert).toHaveTextContent('Der neue Beleg (Dokument 99) wurde bereits hochgeladen');
        expect(alert).toHaveTextContent('der bisherige Beleg bleibt erhalten');
        expect(alert).not.toHaveTextContent('Der Beleg wurde ersetzt');
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file: expect.any(File),
            year: 2026,
            month: 5,
            receipt_no: 'R-7',
        });
        expect(updateEaEntry).toHaveBeenCalledTimes(1);
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });
});

// BE-04: Beleg ersetzen ist erst nach erfolgreichem Buchungs-Save wirksam —
// Reihenfolge Upload → Update → Löschen des alten Belegs; scheitert das
// Löschen danach, meldet ein Hinweis beide Dokument-IDs.
describe('EaEntryEditDialog · Beleg ersetzen ohne Datenverlust (BE-04)', () => {
    it('lädt hoch, speichert dann die Buchung und löscht erst danach den alten Beleg', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument()]);
        const dialog = renderEdit();

        await user.upload(
            within(dialog).getByLabelText('Beleg auswählen'),
            new File(['%PDF-1.4 neu'], 'neuer-beleg.pdf', {type: 'application/pdf'}),
        );
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(deleteEaDocument).toHaveBeenCalledWith(42));
        const uploadOrder = vi.mocked(uploadEaDocument).mock.invocationCallOrder[0];
        const updateOrder = vi.mocked(updateEaEntry).mock.invocationCallOrder[0];
        const deleteOrder = vi.mocked(deleteEaDocument).mock.invocationCallOrder[0];
        expect(uploadOrder).toBeLessThan(updateOrder);
        expect(updateOrder).toBeLessThan(deleteOrder);
    });

    it('warnt mit der neuen Dokument-ID, wenn der alte Beleg nach dem Save nicht gelöscht wird', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        vi.mocked(deleteEaDocument).mockRejectedValueOnce(new Error('Löschen fehlgeschlagen'));
        renderDocuments([receiptDocument()]);
        vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
        renderWithProviders(
            <UIContext.Provider value={uiContext()}>
                <EaEntryEditDialog entry={baseEntry} onClose={onClose}/>
            </UIContext.Provider>,
        );
        const dialog = screen.getByRole('dialog', {name: 'Ausgabe bearbeiten'});

        await user.upload(
            within(dialog).getByLabelText('Beleg auswählen'),
            new File(['%PDF-1.4 neu'], 'neuer-beleg.pdf', {type: 'application/pdf'}),
        );
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith(
            'error',
            expect.stringContaining('Dokument-ID 99'),
        ));
        expect(showToastMock).toHaveBeenCalledWith(
            'error',
            expect.stringContaining('Dokument 42'),
        );
        expect(updateEaEntry).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

// BE-02: der erfolgreiche Save meldet sich mit Betrag und Buchungsmonat,
// statt den Dialog kommentarlos zu schließen.
describe('EaEntryEditDialog · Speichererfolg sichtbar (BE-02)', () => {
    it('zeigt einen Erfolgs-Toast mit Betrag und Monat', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('100,00 €'),
        ));
        expect(showToastMock).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('Mai 2026'),
        );
    });
});

// BE-05: ein Beleg, der an mehreren Buchungen hängt, wird nicht ohne
// ausdrückliche Warnung vor der Zahl betroffener Buchungen gelöscht/ersetzt.
describe('EaEntryEditDialog · geteilter Beleg (BE-05)', () => {
    it('warnt beim Löschen eines Belegs, der an mehreren Buchungen hängt', async () => {
        const user = userEvent.setup();
        renderDocuments([receiptDocument({linked_entry_ids: [5, 9]})]);
        const dialog = renderEdit();

        await user.click(within(dialog).getByRole('checkbox', {name: 'Aktuellen Beleg löschen'}));
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Beleg löschen?',
            message: expect.stringContaining('hängt an 2 Buchungen'),
            confirmText: 'Beleg löschen',
            confirmColor: 'error',
        }));
        expect(confirmMock.mock.calls[0][0].message).toContain('R-7');
        await waitFor(() => expect(deleteEaDocument).toHaveBeenCalledWith(42));
        expect(updateEaEntry).toHaveBeenCalledTimes(1);
    });

    it('verlangt beim Ersetzen eines gemeinsamen Belegs eine ausdrückliche Bestätigung', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        renderDocuments([receiptDocument({linked_entry_ids: [5, 9]})]);
        const dialog = renderEdit();

        await user.upload(
            within(dialog).getByLabelText('Beleg auswählen'),
            new File(['%PDF-1.4 neu'], 'neuer-beleg.pdf', {type: 'application/pdf'}),
        );
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Gemeinsamen Beleg ersetzen?',
            message: expect.stringContaining('hängt an 2 Buchungen'),
            confirmText: 'Beleg ersetzen',
            confirmColor: 'warning',
        }));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(updateEaEntry).not.toHaveBeenCalled();
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });
});

// #404: Datumsfeld mit `max`=heute (bei Bestand in der Zukunft deren Datum);
// die deutsche 422-Feldmeldung wird unverändert gezeigt.
describe('EaEntryEditDialog · Zukunftsdatum (#404)', () => {
    const localTodayIso = (): string => {
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        return `${now.getFullYear()}-${month}-${day}`;
    };

    it('setzt max auf das lokale Heute', () => {
        const dialog = renderEdit();

        expect(within(dialog).getByLabelText('Datum')).toHaveAttribute('max', localTodayIso());
    });

    it('behält ein künftiges Bestandsdatum als max, damit es korrigierbar bleibt', () => {
        const dialog = renderEdit({...baseEntry, year: 2999, month: 1, day: 2});

        expect(within(dialog).getByLabelText('Datum')).toHaveAttribute('max', '2999-01-02');
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {day: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        const dialog = renderEdit();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
    });

    // #453: ein geändertes Zukunftsdatum ist im Formular ungültig (Spiegel
    // der API-422), das unveränderte Zukunftsdatum einer Altbuchung bleibt
    // dagegen speicherbar.
    it('lehnt ein geändertes Zukunftsdatum im Formular ab', async () => {
        const dialog = renderEdit({...baseEntry, year: 2999, month: 1, day: 2});

        fireEvent.change(within(dialog).getByLabelText('Datum'), {target: {value: '2999-01-03'}});

        expect(await within(dialog).findByText('Das Datum darf nicht in der Zukunft liegen.')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('behält das unveränderte künftige Bestandsdatum als speicherbar', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, year: 2999, month: 1, day: 2});
        const description = within(dialog).getByLabelText('Beschreibung');
        await user.clear(description);
        await user.type(description, 'Korrigiert');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(updateEaEntry).toHaveBeenCalledTimes(1));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({year: 2999, month: 1, day: 2}));
    });
});

// #459: Spiegel von `EaReceiptNumberGuard` (#211) — im Bearbeiten-Dialog ist
// eine geänderte/neue ANG-Nummer ungültig, die unveränderte gespeicherte
// ANG-Nummer einer automatischen Entnahme bleibt dagegen speicherbar.
describe('EaEntryEditDialog · reserviertes ANG-Präfix (#459)', () => {
    const ANG_MESSAGE = 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.';

    it('behält die unveränderte gespeicherte ANG-Nummer als speicherbar', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, receipt_no: 'ANG-2026-001'});
        const description = within(dialog).getByLabelText('Beschreibung');
        await user.clear(description);
        await user.type(description, 'Korrigiert');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(updateEaEntry).toHaveBeenCalledTimes(1));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({receipt_no: 'ANG-2026-001'}));
    });

    it('lehnt eine Änderung auf eine andere ANG-Nummer im Formular ab', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, receipt_no: 'ANG-2026-001'});
        const receiptNo = within(dialog).getByLabelText('Belegnummer');
        await user.clear(receiptNo);
        await user.type(receiptNo, 'ANG-2026-002');

        expect(await within(dialog).findByText(ANG_MESSAGE)).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('lehnt eine neue ANG-Nummer auf einer Buchung ohne gespeicherte Nummer ab', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, receipt_no: null});
        const receiptNo = within(dialog).getByLabelText('Belegnummer');
        await user.type(receiptNo, 'ang-2026-009');

        expect(await within(dialog).findByText(ANG_MESSAGE)).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });
});

// BE-09/BE-14: Feldfehler sind programmatisch mit ihrem Feld verknüpft und der
// Dialog öffnet mit Fokus auf dem ersten Feld statt auf dem Schließen-Knopf.
describe('EaEntryEditDialog · Fehlerverknüpfung und Anfangsfokus (BE-09/BE-14)', () => {
    it('fokussiert beim Öffnen das Datum statt den Schließen-Knopf (BE-14)', () => {
        const dialog = renderEdit();

        expect(document.activeElement).toBe(within(dialog).getByLabelText('Datum'));
    });

    it('verknüpft den Beschreibung-Fehler per aria-describedby mit dem Feld (BE-09)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const description = within(dialog).getByLabelText('Beschreibung');

        await user.clear(description);
        expect(await within(dialog).findByText('Bitte eine Beschreibung angeben')).toBeVisible();

        expect(description).toHaveAttribute('aria-invalid', 'true');
        const describedBy = description.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy as string))
            .toHaveTextContent('Bitte eine Beschreibung angeben');
    });
});

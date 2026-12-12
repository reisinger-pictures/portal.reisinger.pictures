import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    assignEaDocumentsToGroup,
    createEaDocumentPositions,
    deleteEaDocumentPosition,
    setEaDocumentGroup,
    uploadEaDocument,
    useEaAssetGroups,
    useEaAssets,
    useEaDocuments,
    type EaAsset,
    type EaAssetGroup,
    type EaDocument,
    type EaDocumentPosition,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaDocumentsPanel from '../EaDocumentsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaDocuments: vi.fn(),
        useEaAssetGroups: vi.fn(),
        useEaAssets: vi.fn(),
        assignEaDocumentsToGroup: vi.fn(),
        createEaDocumentPositions: vi.fn(),
        deleteEaDocumentPosition: vi.fn(),
        setEaDocumentGroup: vi.fn(),
        uploadEaDocument: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const document = (overrides: Partial<EaDocument> = {}): EaDocument => ({
    id: 42,
    year: 2026,
    month: 1,
    receipt_no: 'R-42',
    original_name: 'rechnung-42.pdf',
    mime_type: 'application/pdf',
    size_bytes: 2048,
    status: 'unsigned',
    sha256: 'hash',
    signed_at: null,
    signed_sha256: null,
    signed_storage_path: null,
    signed_size_bytes: null,
    linked_entry_ids: [],
    total_cents: 50000,
    allocated_cents: 30000,
    remaining_cents: 20000,
    positions: [],
    ocr: null,
    ...overrides,
});

const position = (overrides: Partial<EaDocumentPosition> = {}): EaDocumentPosition => ({
    id: 11,
    asset_id: 7,
    asset_name: 'Kamera',
    label: 'KameraBody',
    amount_cents: 20000,
    ordinal: 1,
    ...overrides,
});

const group = (overrides: Partial<EaAssetGroup> = {}): EaAssetGroup => ({
    id: 1,
    name: 'Kamera-Set',
    business_share: 100,
    scope: 'business',
    asset_ids: [7],
    assets: [{id: 7, name: 'Kamera', invoice_no: 'R-1', cost_cents: 200000}],
    years: [],
    ...overrides,
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 7,
    name: 'Kamera',
    invoice_no: null,
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 500000,
    useful_life_years: 10,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    years: [],
    ...overrides,
});

function setData(documents: EaDocument[], groups: EaAssetGroup[] = [], assets: EaAsset[] = []) {
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents}));
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups}));
    vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets}));
}

function documentRow() {
    return screen.getByTestId('ea-document-row-42');
}

function positionsDialog() {
    return screen.queryByRole('dialog', {name: 'Auf Anlagegüter aufteilen: rechnung-42.pdf'});
}

/** #102: the split editor lives behind the row action, not in the overview. */
async function openPositions() {
    const user = userEvent.setup();
    await user.click(within(documentRow()).getByRole('button', {name: /^(Auf Anlagegüter aufteilen|Positionen)$/}));
    const dialog = positionsDialog();
    if (dialog === null) throw new Error('Der Aufteilungsdialog ist nicht geöffnet.');
    return {user, dialog};
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('EaDocumentsPanel Positionen (#59/#102)', () => {
    it('zeigt in der Zeile nur den kompakten Aufteilungszustand, nicht das Formular', () => {
        setData([document({positions: [
            position(),
            position({id: 12, asset_id: 8, asset_name: 'Objektiv', label: null, amount_cents: 10000, ordinal: 2}),
        ]})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const target = documentRow();

        // Compact state only: amount, allocated, remaining.
        expect(within(target).getByText(/Beleg 500,00.*verteilt 300,00.*offen 200,00/)).toBeVisible();
        expect(within(target).getByRole('button', {name: 'Positionen'})).toBeVisible();
        // The split form is not part of the row.
        expect(within(target).queryByRole('button', {name: 'Auf Anlagegüter aufteilen'})).not.toBeInTheDocument();
        expect(within(target).queryByTestId('ea-document-position-list-42')).not.toBeInTheDocument();
        expect(positionsDialog()).not.toBeInTheDocument();
    });

    it('listet die Positionen erst im geöffneten Dialog und schließt ihn wieder', async () => {
        setData([document({positions: [
            position(),
            position({id: 12, asset_id: 8, asset_name: 'Objektiv', label: null, amount_cents: 10000, ordinal: 2}),
        ]})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        const list = within(dialog).getByTestId('ea-document-position-list-42');
        expect(within(list).getByText('KameraBody')).toBeVisible();
        expect(within(list).getByText('Objektiv')).toBeVisible();
        expect(within(list).getByText(/200,00/)).toBeVisible();
        expect(within(dialog).getByText(/Belegbetrag:.*verteilt:.*offen:/)).toBeVisible();

        // #176/#293: dieselbe Ecke wie in den übrigen Dialogen — ein benanntes
        // Icon mit sichtbarer Beschriftung.
        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        await user.click(dismissals[0]);

        expect(positionsDialog()).not.toBeInTheDocument();
        expect(within(documentRow()).queryByRole('button', {name: 'Auf Anlagegüter aufteilen'})).not.toBeInTheDocument();
    });

    it('öffnet das Formular für einen noch nicht aufgeteilten Beleg über „Auf Anlagegüter aufteilen“', async () => {
        setData([document({positions: []})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        expect(within(documentRow()).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeVisible();

        const {dialog} = await openPositions();
        // #261: name and hint say that every position becomes its own asset.
        expect(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeDisabled();
        expect(within(dialog).getByTestId('ea-document-asset-split-hint'))
            .toHaveTextContent('Neue Positionen werden eigene Anlagegüter mit eigener Nutzungsdauer.');
        expect(within(dialog).getByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'})).toBeRequired();
        expect(within(dialog).getByText('Noch keine Positionen erfasst.')).toBeVisible();
    });

    it('sperrt die Aufteilung eines gebuchten Belegs und nennt den Grund (#261)', async () => {
        setData([document({positions: [], linked_entry_ids: [7]})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const action = within(documentRow()).getByRole('button', {name: 'Auf Anlagegüter aufteilen'});
        const reason = 'Dieser Beleg ist bereits einer Buchung zugeordnet und kann nicht auf Anlagegüter aufgeteilt werden.';

        expect(action).toBeDisabled();
        expect(action).toHaveAttribute('aria-describedby', 'ea-document-split-reason-42');
        expect(within(documentRow()).getByTestId('ea-document-split-reason-42')).toHaveTextContent(reason);

        await userEvent.click(action);
        expect(positionsDialog()).not.toBeInTheDocument();
        expect(createEaDocumentPositions).not.toHaveBeenCalled();
    });

    it('lässt einen Beleg ohne Buchungszuordnung weiterhin aufteilen (#261)', async () => {
        setData([document({positions: [], linked_entry_ids: []})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const action = within(documentRow()).getByRole('button', {name: 'Auf Anlagegüter aufteilen'});
        expect(action).toBeEnabled();
        expect(within(documentRow()).queryByTestId('ea-document-split-reason-42')).not.toBeInTheDocument();

        await userEvent.click(action);
        expect(positionsDialog()).toBeVisible();
    });

    it('splittet einen Beleg in zwei Positionen', async () => {
        setData([document({positions: []})]);
        vi.mocked(createEaDocumentPositions).mockResolvedValue({
            document: {
                id: 42,
                receipt_no: 'R-42',
                original_name: 'rechnung-42.pdf',
                total_cents: 30000,
                allocated_cents: 30000,
                remaining_cents: 0,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.click(within(dialog).getByRole('button', {name: 'Position hinzufügen'}));
        const names = within(dialog).getAllByRole('textbox', {name: 'Name'});
        await user.type(names[0], 'Kamera');
        await user.type(names[1], 'Objektiv');
        const amounts = within(dialog).getAllByRole('textbox', {name: 'Betrag (€)'});
        await user.type(amounts[0], '200,00');
        await user.type(amounts[1], '100,00');
        const shares = within(dialog).getAllByRole('combobox', {name: 'Betriebsanteil'});
        await user.selectOptions(shares[0], '100');
        await user.selectOptions(shares[1], '75');
        const years = within(dialog).getAllByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'});
        await user.type(years[0], '10');
        await user.type(years[1], '5');
        const labels = within(dialog).getAllByRole('textbox', {name: 'Bezeichnung'});
        await user.type(labels[0], 'Body');
        await user.type(labels[1], 'Optik');
        await user.type(within(dialog).getByRole('textbox', {name: 'Belegbetrag (€)'}), '300,00');
        expect(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeEnabled();
        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(createEaDocumentPositions).toHaveBeenCalledWith(42, {
            total_cents: 30000,
            positions: [
                {name: 'Kamera', amount_cents: 20000, business_share: 100, useful_life_years: 10, label: 'Body', method: 'linear'},
                {name: 'Objektiv', amount_cents: 10000, business_share: 75, useful_life_years: 5, label: 'Optik', method: 'linear'},
            ],
        });
        expect(within(dialog).getByRole('status')).toHaveTextContent(/2 Positionen/);
        // The confirmation is announced and the dialog stays open for the result.
        expect(positionsDialog()).toBeVisible();
    });

    it('liest deutsche Euro-Texte als ganze Cent und bietet keine Cent-Eingabe an (#59/D-90)', async () => {
        setData([document({positions: [], total_cents: 149560})]);
        vi.mocked(createEaDocumentPositions).mockResolvedValue({
            document: {
                id: 42,
                receipt_no: 'R-42',
                original_name: 'rechnung-42.pdf',
                total_cents: 149560,
                allocated_cents: 149560,
                remaining_cents: 0,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        expect(within(dialog).queryByText(/in Cent/)).not.toBeInTheDocument();
        await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), 'Kamera');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '1.495,60');
        await user.type(within(dialog).getByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'}), '10');
        await user.type(within(dialog).getByRole('textbox', {name: 'Belegbetrag (€)'}), '1.495,60');

        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(createEaDocumentPositions).toHaveBeenCalledWith(42, {
            total_cents: 149560,
            positions: [{
                name: 'Kamera', amount_cents: 149560, business_share: 100,
                useful_life_years: 10, label: null, method: 'linear',
            }],
        });
    });

    it('blockiert eine Überallokation live, bevor gespeichert wird (#123)', async () => {
        setData([document({positions: [], total_cents: 50000})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), 'Kamera');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '600,00');
        await user.type(within(dialog).getByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'}), '10');

        expect(within(dialog).getByTestId('ea-document-positions-overallocation'))
            .toHaveTextContent('Die Positionen überschreiten den Belegbetrag');
        const submit = within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'});
        expect(submit).toBeDisabled();

        // The stored receipt total (500,00 €) is the cap while no total is typed.
        await user.clear(within(dialog).getByRole('textbox', {name: /^Betrag \(€\)/}));
        await user.type(within(dialog).getByRole('textbox', {name: /^Betrag \(€\)/}), '500,00');
        // `onTouched` revalidates the whole form when the field is left; the
        // live sum message above already disappeared while typing.
        await user.tab();

        expect(within(dialog).queryByTestId('ea-document-positions-overallocation')).not.toBeInTheDocument();
        expect(submit).toBeEnabled();
        expect(createEaDocumentPositions).not.toHaveBeenCalled();
    });

    it('wertet einen eingetippten Belegbetrag als Obergrenze (#123)', async () => {
        setData([document({positions: [], total_cents: null})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), 'Kamera');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '300,00');
        await user.type(within(dialog).getByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'}), '10');
        await user.type(within(dialog).getByRole('textbox', {name: 'Belegbetrag (€)'}), '200,00');

        expect(within(dialog).getByTestId('ea-document-positions-overallocation'))
            .toHaveTextContent('Die Positionen überschreiten den Belegbetrag');
        expect(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeDisabled();
    });

    it('zeigt eine serverseitige Überbuchung als Fehler im Status an (D-90 Rückfall)', async () => {
        // Without a stored or typed total the browser cannot know the cap, so
        // the 422 remains the fallback and still has to be displayed.
        setData([document({positions: [], total_cents: null})]);
        vi.mocked(createEaDocumentPositions).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {error: 'Die Positionen übersteigen den Belegbetrag.'},
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), 'Kamera');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '600,00');
        await user.type(within(dialog).getByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'}), '10');
        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(await within(dialog).findByRole('status'))
            .toHaveTextContent('Die Positionen übersteigen den Belegbetrag.');
    });

    // BV-05: no one-click removal — a confirmation names the position and
    // states that the generated asset itself remains.
    it('entfernt eine Position erst nach Rückfrage und meldet, dass das Anlagegut bleibt', async () => {
        setData([document({positions: [position()]})]);
        vi.mocked(deleteEaDocumentPosition).mockResolvedValue(undefined);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.click(within(dialog).getByRole('button', {name: 'Position entfernen'}));

        const confirmation = within(dialog).getByTestId('ea-document-position-remove-confirmation');
        expect(confirmation).toHaveTextContent('Position „KameraBody“ vom Beleg entfernen?');
        expect(confirmation).toHaveTextContent('Das Anlagegut „Kamera“ bleibt bestehen');
        expect(deleteEaDocumentPosition).not.toHaveBeenCalled();

        await user.click(within(confirmation).getByRole('button', {name: 'Abbrechen'}));
        expect(within(dialog).queryByTestId('ea-document-position-remove-confirmation')).not.toBeInTheDocument();
        expect(deleteEaDocumentPosition).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', {name: 'Position entfernen'}));
        await user.click(within(dialog).getByRole('button', {name: 'Endgültig entfernen'}));

        expect(deleteEaDocumentPosition).toHaveBeenCalledWith(11);
        const status = within(dialog).getByRole('status');
        expect(status).toHaveTextContent('Die Position Kamera wurde vom Beleg entfernt.');
        expect(status).toHaveTextContent('Das Anlagegut Kamera bleibt bestehen.');
    });

    it('ordnet einen Beleg einer Gruppe zu und löst ihn wieder', async () => {
        setData([document()], [group()]);
        vi.mocked(setEaDocumentGroup).mockResolvedValue({group: group()});

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.selectOptions(within(dialog).getByRole('combobox', {name: 'Beleg einer Gruppe zuordnen'}), '1');
        await user.click(within(dialog).getByRole('button', {name: 'Zuordnen'}));

        expect(setEaDocumentGroup).toHaveBeenCalledWith(42, 1);
        expect(within(dialog).getByRole('status')).toHaveTextContent(/zugeordnet/);

        await user.click(within(dialog).getByRole('button', {name: 'Gruppe lösen'}));

        expect(setEaDocumentGroup).toHaveBeenLastCalledWith(42, null);
    });

    it('deaktiviert die Aufteilung bei bereits vorhandenen Positionen', async () => {
        setData([document({positions: [position()]})]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {dialog} = await openPositions();

        expect(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeDisabled();
    });

    // #397: Teilbetrag auf ein bestehendes Gut — Kosten bleiben unverändert,
    // der offene Rest des Belegs wird vor dem Speichern sichtbar gezeigt.
    it('bucht einen Teilbetrag auf ein bestehendes Anlagegut und zeigt den Rest', async () => {
        setData([document({positions: [], total_cents: 30000})], [], [asset()]);
        vi.mocked(createEaDocumentPositions).mockResolvedValue({
            document: {
                id: 42, receipt_no: 'R-42', original_name: 'rechnung-42.pdf',
                total_cents: 30000, allocated_cents: 12000, remaining_cents: 18000,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.selectOptions(within(dialog).getByRole('combobox', {name: 'Bestehendes Anlagegut'}), '7');
        expect(within(dialog).getByTestId('ea-document-position-0-existing-hint'))
            .toHaveTextContent('Anschaffungswert des bestehenden Guts bleibt unverändert');
        // No new-asset fields are asked for an existing asset.
        expect(within(dialog).queryByRole('textbox', {name: 'Name'})).not.toBeInTheDocument();
        expect(within(dialog).queryByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'})).not.toBeInTheDocument();

        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '120,00');
        expect(within(dialog).getByTestId('ea-document-positions-remainder'))
            .toHaveTextContent('Offen: 180,00');
        expect(within(dialog).getByTestId('ea-document-positions-remainder'))
            .toHaveTextContent('Teilbetrag');

        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(createEaDocumentPositions).toHaveBeenCalledWith(42, {
            total_cents: null,
            positions: [{asset_id: 7, amount_cents: 12000, label: null}],
        });
    });

    // #397: a zero partial amount is never silently stored.
    it('blockiert einen Betrag von null Euro auch auf einem bestehenden Gut', async () => {
        setData([document({positions: [], total_cents: 30000})], [], [asset()]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.selectOptions(within(dialog).getByRole('combobox', {name: 'Bestehendes Anlagegut'}), '7');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '0,00');

        expect(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeDisabled();
        expect(createEaDocumentPositions).not.toHaveBeenCalled();
    });

    // #402/Item 11: ein Tausenderbetrag wird als ganze Cent gesendet.
    it('sendet einen Betrag mit Tausenderpunkt als ganze Cent (#402)', async () => {
        setData([document({positions: [], total_cents: 200000})], [], [asset()]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.selectOptions(within(dialog).getByRole('combobox', {name: 'Bestehendes Anlagegut'}), '7');
        await user.type(within(dialog).getByRole('textbox', {name: 'Betrag (€)'}), '1.234,56');
        expect(within(dialog).getByTestId('ea-document-positions-remainder'))
            .toHaveTextContent('Offen: 765,44');

        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(createEaDocumentPositions).toHaveBeenCalledWith(42, {
            total_cents: null,
            positions: [{asset_id: 7, amount_cents: 123456, label: null}],
        });
    });

    // #397: split + new group in one save; the group name comes prefilled as
    // an editable suggestion from the printed receipt and period.
    it('legt alle Positionen als neue Gruppe mit editierbarem Namensvorschlag an', async () => {
        setData([document({positions: [], total_cents: 30000})]);
        vi.mocked(createEaDocumentPositions).mockResolvedValue({
            document: {
                id: 42, receipt_no: 'R-42', original_name: 'rechnung-42.pdf',
                total_cents: 30000, allocated_cents: 30000, remaining_cents: 0,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const {user, dialog} = await openPositions();

        await user.click(within(dialog).getByRole('button', {name: 'Position hinzufügen'}));
        const names = within(dialog).getAllByRole('textbox', {name: 'Name'});
        await user.type(names[0], 'Kamera');
        await user.type(names[1], 'Objektiv');
        const amounts = within(dialog).getAllByRole('textbox', {name: 'Betrag (€)'});
        await user.type(amounts[0], '200,00');
        await user.type(amounts[1], '100,00');
        const years = within(dialog).getAllByRole('spinbutton', {name: 'Nutzungsdauer in Jahren'});
        await user.type(years[0], '3');
        await user.type(years[1], '3');

        await user.click(within(dialog).getByRole('checkbox', {name: /Diese Güter als neue Gruppe/}));
        const groupName = within(dialog).getByRole('textbox', {name: 'Gruppenname'});
        expect(groupName).toHaveValue('R-42 2026-01');
        await user.clear(groupName);
        await user.type(groupName, 'Mein Set');
        await user.selectOptions(within(dialog).getByRole('combobox', {name: 'Betriebsanteil der Gruppe'}), '60');

        expect(within(dialog).getByTestId('ea-document-positions-remainder'))
            .toHaveTextContent('vollständig aufgeteilt');

        await user.click(within(dialog).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));

        expect(createEaDocumentPositions).toHaveBeenCalledWith(42, expect.objectContaining({
            group_name: 'Mein Set',
            group_business_share: 60,
        }));
        expect(within(dialog).getByRole('status'))
            .toHaveTextContent(/als Gruppe „Mein Set“ angelegt/);
    });

    // #397 (n→n): several receipts into one new group through the batch bar.
    it('fasst mehrere Belege über die Auswahlzeile zu einer neuen Gruppe zusammen', async () => {
        setData([
            document({positions: []}),
            document({id: 43, receipt_no: 'R-43', original_name: 'rechnung-43.pdf', positions: []}),
        ]);
        vi.mocked(assignEaDocumentsToGroup).mockResolvedValue({group: group({name: 'Neu-Set'})});

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const user = userEvent.setup();

        await user.click(screen.getByTestId('ea-document-group-batch-42'));
        await user.click(screen.getByTestId('ea-document-group-batch-43'));
        expect(screen.getByTestId('ea-documents-group-batch-count')).toHaveTextContent('2 Belege ausgewählt');

        await user.selectOptions(screen.getByTestId('ea-documents-group-batch-select'), '__new__');
        await user.type(screen.getByTestId('ea-documents-group-batch-name'), 'Neu-Set');
        await user.click(screen.getByTestId('ea-documents-group-batch-submit'));

        expect(assignEaDocumentsToGroup).toHaveBeenCalledWith({
            document_ids: [42, 43],
            group_name: 'Neu-Set',
            group_business_share: 100,
        });
        expect(screen.getByTestId('ea-documents-group-batch-status'))
            .toHaveTextContent(/als neue Gruppe „Neu-Set“ zusammengefasst/);
    });
});

describe('EaDocumentsPanel Beleg-Upload (#130)', () => {
    it('verlangt Datei, Monat und Belegnummer und sendet beide Pflichtfelder', async () => {
        setData([]);
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: document({id: 77, month: 3, receipt_no: 'R-2026-7'}),
            ocr: {
                status: 'unclear',
                reason_code: null,
                reason: 'Kein Entwurf zum Vergleich hinterlegt.',
                text: null,
                external_receipt_no: null,
                date: null,
                amount_cents: null,
                expected_amount_cents: null,
                expected_date: null,
                candidates: [],
                checked_at: null,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
        const user = userEvent.setup();

        const submit = screen.getByTestId('ea-document-upload-submit');
        expect(submit).toBeDisabled();
        const month = screen.getByRole('combobox', {name: 'Monat'});
        expect(month).toBeRequired();
        expect(month).toHaveValue('3');

        const file = new File(['beleg'], 'beleg-2026.pdf', {type: 'application/pdf'});
        await user.upload(screen.getByLabelText('Datei auswählen'), file);
        expect(submit).toBeDisabled();

        await user.type(screen.getByRole('textbox', {name: 'Belegnummer'}), 'R-2026-7');
        expect(submit).toBeEnabled();

        await user.click(submit);

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledWith({
            file,
            year: 2026,
            month: 3,
            receipt_no: 'R-2026-7',
        }));
    });

    it('zeigt eine deutsche Pflichtmeldung, sobald das Feld verlassen wird', async () => {
        setData([]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
        const user = userEvent.setup();

        await user.click(screen.getByRole('textbox', {name: 'Belegnummer'}));
        await user.tab();

        expect(await screen.findByText('Bitte eine Belegnummer angeben')).toBeVisible();
        expect(screen.getByTestId('ea-document-upload-submit')).toBeDisabled();
    });
});

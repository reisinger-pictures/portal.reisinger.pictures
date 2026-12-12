import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiDownload } from '../../../../api';
import {
    createEaInterneAusgabe,
    eaInterneAusgabePdfUrl,
    prepareEaClosing,
    type EaClosingPreparationResponse,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import EaInterneAusgabeDialog from '../EaInterneAusgabeDialog';

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaInterneAusgabe: vi.fn(), prepareEaClosing: vi.fn()};
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 0, ne: 0, ne_group: 0, ia: 1, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
    year: 2026,
    month: 11,
};

const onClose = vi.fn();
const onCreated = vi.fn();

function renderDialog() {
    return renderWithProviders(
        <EaInterneAusgabeDialog year={2026} month={11} onClose={onClose} onCreated={onCreated}/>,
    );
}

const saveButton = () => screen.getByRole('button', {name: 'Interne Ausgabe speichern'});

describe('EaInterneAusgabeDialog · Schließen-Konvention (#176)', () => {
    // #176/#293: der Ausweg saß als beschrifteter „Schließen"-Knopf in der
    // Fußzeile. Jetzt sitzt er wie in allen EA-Dialogen als Icon-only-✕ (#468)
    // in der Kopfzeile — genau einmal.
    it('bietet genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('EaInterneAusgabeDialog · interaktive Validierung (#175)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaInterneAusgabe).mockResolvedValue({
            entry: {id: 1},
            document: {id: 2},
        } as unknown as Awaited<ReturnType<typeof createEaInterneAusgabe>>);
    });

    // #175: `disabled={isSaving}` ließ den Knopf auch bei leeren Pflichtfeldern
    // aktiv; erst der Server hat mit 422 abgewiesen. Jetzt spiegelt der Knopf
    // dieselben Regeln schon im Dialog.
    it('deaktiviert das Speichern, solange Betrag oder Beschreibung fehlen (#175)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');
        const description = within(dialog).getByLabelText('Beschreibung');

        expect(saveButton()).toBeDisabled();

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        expect(saveButton()).toBeDisabled();

        // Die Meldung entsteht beim Tippen und verschwindet mit der Korrektur,
        // nicht erst beim Verlassen des Feldes.
        await user.type(description, 'x');
        await user.clear(description);
        expect(within(dialog).getByText('Bitte eine Beschreibung angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();

        await user.type(description, 'Parkgebühr Messe');
        expect(within(dialog).queryByText('Bitte eine Beschreibung angeben')).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
        expect(createEaInterneAusgabe).not.toHaveBeenCalled();
    });

    it('deaktiviert das Speichern bei ungültigem Betrag und ungültigem Tag (#175)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.type(within(dialog).getByLabelText('Betrag (€)'), '0');
        expect(within(dialog).getByText('Bitte einen Betrag wie 1.234,56 angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();

        await user.clear(within(dialog).getByLabelText('Betrag (€)'));
        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.clear(within(dialog).getByLabelText('Tag'));
        await user.type(within(dialog).getByLabelText('Tag'), '32');
        expect(within(dialog).getByText('Tag zwischen 1 und 31 angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
    });

    it('speichert eine vollständige interne Ausgabe und meldet das Ergebnis (#175)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        expect(createEaInterneAusgabe).toHaveBeenCalledWith({
            year: 2026,
            month: 11,
            // SB-04: nur im laufenden Monat der heutige Tag, sonst der 1.
            day: (() => {
                const now = new Date();
                return now.getFullYear() === 2026 && now.getMonth() + 1 === 11 ? now.getDate() : 1;
            })(),
            description: 'Parkgebühr Messe',
            amount_cents: 4250,
            business_share: 100,
        });
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(within(dialog).getByRole('button', {name: 'PDF der internen Ausgabe herunterladen'})).toBeVisible();
    });

    it('zeigt die Servermeldung als Rolle alert, wenn der Server ablehnt (#175)', async () => {
        const user = userEvent.setup();
        // #393-LOW3: die deutsche Servermeldung aus der Antwort wird gezeigt,
        // nicht der allgemeine Fallback-Text.
        vi.mocked(createEaInterneAusgabe).mockRejectedValueOnce(Object.assign(
            new Error('Request failed'),
            {info: {error: 'Der Monat ist bereits abgeschlossen.'}},
        ));
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Der Monat ist bereits abgeschlossen.');
        expect(onCreated).not.toHaveBeenCalled();
        expect(saveButton()).toBeEnabled();
    });

    // #393-MEDIUM2: nach dem Erfolg bleibt der Dialog offen (PDF-Knopf), darf
    // aber keine zweite, stille Doppelbuchung mehr auslösen.
    it('deaktiviert das Speichern nach dem Erstellen und bucht nicht doppelt (#393-MEDIUM2)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        await waitFor(() => expect(createEaInterneAusgabe).toHaveBeenCalledTimes(1));
        expect(saveButton()).toBeDisabled();
        expect(within(dialog).getByRole('button', {name: 'PDF der internen Ausgabe herunterladen'})).toBeVisible();

        await user.click(saveButton());
        expect(createEaInterneAusgabe).toHaveBeenCalledTimes(1);
    });
});

// #384/SB-01: die IA-Nummer steht erst nach der Abschlussvorbereitung in der
// PDF. Es gibt genau einen Weg zur Datei: ein echter Knopf (kein `href` auf
// den Endpunkt — Mittelklick/Kontextmenü würden die Vorbereitung umgehen),
// der erst nach prepareEaClosing(year, month) die PDF per apiDownload holt.
// Schlägt die Vorbereitung fehl, wird die PDF gar nicht angefordert und die
// deutsche Meldung erscheint als Alert im Dialog (Signaturdialog-Muster).
describe('EaInterneAusgabeDialog · Vorbereitung vor dem PDF-Download (#384/SB-01)', () => {
    const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('URL', Object.assign(URL, {
            createObjectURL: vi.fn(() => 'blob:interne-ausgabe'),
            revokeObjectURL: vi.fn(),
        }));
        vi.mocked(createEaInterneAusgabe).mockResolvedValue({
            entry: {id: 1},
            document: {id: 2},
        } as unknown as Awaited<ReturnType<typeof createEaInterneAusgabe>>);
        vi.mocked(prepareEaClosing).mockResolvedValue(preparationResponse);
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: null});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    async function createEntryAndGetDownloadButton(user: ReturnType<typeof userEvent.setup>) {
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');
        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());
        const button = await within(dialog).findByRole('button', {name: 'PDF der internen Ausgabe herunterladen'});
        return {dialog, button};
    }

    it('ist ein Knopf ohne href und bereitet vor dem PDF-Abruf vor (#384/SB-01)', async () => {
        const user = userEvent.setup();
        const order: string[] = [];
        vi.mocked(prepareEaClosing).mockImplementation(async () => {
            order.push('prepare');
            return preparationResponse;
        });
        vi.mocked(apiDownload).mockImplementation(async () => {
            order.push('download');
            return {blob, filename: null};
        });
        const {dialog, button} = await createEntryAndGetDownloadButton(user);

        // SB-01: genau ein Weg zur Datei — ein echter Knopf, kein Link mit
        // Direkt-`href` auf den Endpunkt (Mittelklick/Kontextmenü-Sicherheit).
        expect(button.tagName).toBe('BUTTON');
        expect(button).toHaveAttribute('type', 'button');
        expect(button).not.toHaveAttribute('href');
        expect(button).toHaveClass('min-h-11');
        expect(within(dialog).queryByRole('link', {name: 'PDF der internen Ausgabe herunterladen'})).toBeNull();

        // The blob-saving anchor inside saveDownloadedFile records the final save.
        const anchorClicks: HTMLAnchorElement[] = [];
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click')
            .mockImplementation(function (this: HTMLAnchorElement) {
                anchorClicks.push(this);
                order.push('save');
            });

        await user.click(button);

        await waitFor(() => expect(order).toEqual(['prepare', 'download', 'save']));
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 11);
        expect(apiDownload).toHaveBeenCalledOnce();
        expect(apiDownload).toHaveBeenCalledWith(
            eaInterneAusgabePdfUrl(2026, 11, 'Parkgebühr Messe', 4250),
        );
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]!);
        expect(anchorClicks).toHaveLength(1);
        expect(vi.mocked(apiDownload).mock.invocationCallOrder[0])
            .toBeLessThan(anchorClick.mock.invocationCallOrder[0]!);
        // Gespeichert wird der Blob aus apiDownload, nie die Endpunkt-URL.
        expect(anchorClicks[0]?.href).toContain('blob:interne-ausgabe');
        expect(anchorClicks[0]?.href).not.toContain('/pdf/interne-ausgabe');
        expect(anchorClicks[0]?.download).toBe('Eigenbeleg-2026-11.pdf');
        expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
    });

    it('fordert bei abgelehnter Vorbereitung die PDF nicht an und zeigt die deutsche Meldung (#384/SB-01)', async () => {
        const user = userEvent.setup();
        vi.mocked(prepareEaClosing).mockRejectedValue(new Error(
            'Der Monat ist abgeschlossen; die Vorbereitung ist nicht möglich.',
        ));
        const {dialog, button} = await createEntryAndGetDownloadButton(user);

        const anchorClicks: HTMLAnchorElement[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            anchorClicks.push(this);
        });

        await user.click(button);

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Der Monat ist abgeschlossen; die Vorbereitung ist nicht möglich.');
        expect(apiDownload).not.toHaveBeenCalled();
        expect(anchorClicks).toHaveLength(0);
        expect(button).toBeVisible();
        expect(button).toBeEnabled();
        expect(button).not.toHaveAttribute('href');
    });
});

// #404: kein Datum in der Zukunft — `max` am Tagfeld und die deutsche
// Feldmeldung des Servers (422) unverändert im Alert.
describe('EaInterneAusgabeDialog · Zukunftsdatum (#404)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaInterneAusgabe).mockResolvedValue({
            entry: {id: 1},
            document: {id: 2},
        } as unknown as Awaited<ReturnType<typeof createEaInterneAusgabe>>);
    });

    it('begrenzt den Tag im laufenden Monat auf heute', () => {
        const now = new Date();
        renderWithProviders(
            <EaInterneAusgabeDialog
                year={now.getFullYear()} month={now.getMonth() + 1}
                onClose={onClose} onCreated={onCreated}/>,
        );
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        expect(within(dialog).getByLabelText('Tag')).toHaveAttribute('max', String(now.getDate()));
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert und bucht nichts', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaInterneAusgabe).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {day: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
        expect(onCreated).not.toHaveBeenCalled();
    });
});

describe('EaInterneAusgabeDialog · Sonderbuchungen-Reste (SB-02/03/04/05/24)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaInterneAusgabe).mockResolvedValue({
            entry: {id: 1},
            document: {id: 2},
        } as unknown as Awaited<ReturnType<typeof createEaInterneAusgabe>>);
    });

    // SB-05: Tausenderpunkt wird als deutsche Euro-Eingabe gelesen, mehr als
    // zwei Nachkommastellen sind ein Fehler statt stiller Rundung.
    it('liest 1.250,00 als ganze Cent und lehnt 12,345 ab (SB-05)', async () => {
        const user = userEvent.setup();
        const {container} = renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');
        void container;

        const amount = within(dialog).getByLabelText('Betrag (€)');
        await user.type(amount, '12,345');
        expect(within(dialog).getByText('Bitte einen Betrag wie 1.234,56 angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();

        await user.clear(amount);
        await user.type(amount, '1.250,00');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        expect(saveButton()).toBeEnabled();

        await user.click(saveButton());
        await waitFor(() => expect(createEaInterneAusgabe).toHaveBeenCalledWith(
            expect.objectContaining({amount_cents: 125000}),
        ));
    });

    // SB-04: außerhalb des laufenden Monats startet der Tag beim 1.
    it('schlägt außerhalb des laufenden Monats den Tag 1 vor (SB-04)', () => {
        const now = new Date();
        const otherMonth = now.getMonth() + 1 === 2 ? 3 : 2;
        renderWithProviders(
            <EaInterneAusgabeDialog
                year={now.getFullYear()} month={otherMonth}
                onClose={onClose} onCreated={onCreated}/>,
        );
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        expect(within(dialog).getByLabelText('Tag')).toHaveValue(1);
    });

    // SB-02: nach dem Speichern sind die Felder gesperrt und der Erfolg steht
    // sichtbar im Dialog — der Beleg zeigt den gespeicherten Schnappschuss.
    it('sperrt die Felder nach dem Speichern und zeigt den Erfolg (SB-02)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        expect(await within(dialog).findByTestId('ea-interne-ausgabe-created')).toBeVisible();
        expect(within(dialog).getByLabelText('Beschreibung')).toBeDisabled();
        expect(within(dialog).getByLabelText('Betrag (€)')).toBeDisabled();
    });

    // SB-03: getippte Eingaben gehen per Schließen-Knopf nicht kommentarlos verloren.
    it('fragt beim Schließen mit Eingaben nach und schließt erst nach Bestätigung (SB-03)', async () => {
        const user = userEvent.setup();
        const confirm = vi.fn()
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaInterneAusgabeDialog year={2026} month={11} onClose={onClose} onCreated={onCreated}/>
            </ModalConfirmContext.Provider>,
        );
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr');
        const closeButton = within(dialog).getByRole('button', {name: 'Schließen'});

        await user.click(closeButton);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();

        await user.click(closeButton);
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    // SB-24: ein ungültiger Betriebsanteil zeigt keinen falschen Privatanteil.
    it('zeigt bei ungültigem Betriebsanteil einen Gedankenstrich statt einer Zahl (SB-24)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');

        await user.clear(share);
        expect(within(dialog).getByText('Privatanteil: —')).toBeVisible();

        await user.type(share, '7');
        expect(within(dialog).getByText('Privatanteil: —')).toBeVisible();
        expect(within(dialog).getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
    });
});

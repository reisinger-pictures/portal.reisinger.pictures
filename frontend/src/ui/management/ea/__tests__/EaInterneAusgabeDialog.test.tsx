import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaInterneAusgabe,
    prepareEaClosing,
    type EaClosingPreparationResponse,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaInterneAusgabeDialog from '../EaInterneAusgabeDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaInterneAusgabe: vi.fn(), prepareEaClosing: vi.fn()};
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 0, ne: 0, ne_group: 0, ia: 1, wechsel: 0, nea: 0, r: 0, afa: 0},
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
    // Fußzeile. Jetzt sitzt er wie in allen EA-Dialogen als beschriftetes Icon
    // in der Kopfzeile — genau einmal.
    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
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
        expect(within(dialog).getByText('Bitte einen gültigen Betrag angeben')).toBeVisible();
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
            day: new Date().getDate(),
            description: 'Parkgebühr Messe',
            amount_cents: 4250,
            business_share: 100,
        });
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(within(dialog).getByRole('link', {name: 'PDF der internen Ausgabe herunterladen'})).toBeVisible();
    });

    it('zeigt die Servermeldung als Rolle alert, wenn der Server ablehnt (#175)', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaInterneAusgabe).mockRejectedValueOnce(new Error('422'));
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');

        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Die interne Ausgabe konnte nicht erstellt werden.');
        expect(onCreated).not.toHaveBeenCalled();
        expect(saveButton()).toBeEnabled();
    });
});

// #384: die IA-Nummer steht erst nach der Abschlussvorbereitung in der PDF.
// Der Download darf daher erst nach prepareEaClosing(year, month) auslösen;
// schlägt die Vorbereitung fehl, bleibt der Download aus und die deutsche
// Meldung erscheint als Alert im Dialog (Signaturdialog-Muster).
describe('EaInterneAusgabeDialog · Vorbereitung vor dem PDF-Download (#384)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaInterneAusgabe).mockResolvedValue({
            entry: {id: 1},
            document: {id: 2},
        } as unknown as Awaited<ReturnType<typeof createEaInterneAusgabe>>);
        vi.mocked(prepareEaClosing).mockResolvedValue(preparationResponse);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function createEntryAndGetLink(user: ReturnType<typeof userEvent.setup>) {
        renderDialog();
        const dialog = screen.getByTestId('ea-month-interne-ausgabe-dialog');
        await user.type(within(dialog).getByLabelText('Betrag (€)'), '42,50');
        await user.type(within(dialog).getByLabelText('Beschreibung'), 'Parkgebühr Messe');
        await user.click(saveButton());
        const link = await within(dialog).findByRole('link', {name: 'PDF der internen Ausgabe herunterladen'});
        return {dialog, link};
    }

    it('bereitet vor dem Download vor und löst ihn erst danach aus (#384)', async () => {
        const user = userEvent.setup();
        const order: string[] = [];
        vi.mocked(prepareEaClosing).mockImplementation(async () => {
            order.push('prepare');
            return preparationResponse;
        });
        const {link} = await createEntryAndGetLink(user);

        // The programmatic download anchor (not the visible link) records the trigger.
        const anchorClicks: HTMLAnchorElement[] = [];
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click')
            .mockImplementation(function (this: HTMLAnchorElement) {
                anchorClicks.push(this);
                order.push('download');
            });

        await user.click(link);

        await waitFor(() => expect(order).toEqual(['prepare', 'download']));
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 11);
        const downloadCallIndex = anchorClicks.findIndex((anchor) => anchor !== link);
        expect(downloadCallIndex).toBeGreaterThanOrEqual(0);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(anchorClick.mock.invocationCallOrder[downloadCallIndex]!);
        expect(anchorClicks[downloadCallIndex]?.href).toBe((link as HTMLAnchorElement).href);
    });

    it('lädt bei abgelehnter Vorbereitung nicht herunter und zeigt die deutsche Meldung (#384)', async () => {
        const user = userEvent.setup();
        vi.mocked(prepareEaClosing).mockRejectedValue(new Error(
            'Der Monat ist abgeschlossen; die Vorbereitung ist nicht möglich.',
        ));
        const {dialog, link} = await createEntryAndGetLink(user);

        const anchorClicks: HTMLAnchorElement[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            anchorClicks.push(this);
        });

        await user.click(link);

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Der Monat ist abgeschlossen; die Vorbereitung ist nicht möglich.');
        expect(anchorClicks.filter((anchor) => anchor !== link)).toHaveLength(0);
        expect(link).toBeVisible();
    });
});

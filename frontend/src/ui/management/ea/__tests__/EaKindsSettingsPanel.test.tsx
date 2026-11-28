import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { saveEaKinds, useEaKinds, useEaReference, type EaKindLists } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaKindsSettingsPanel from '../EaKindsSettingsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaKinds: vi.fn(), useEaReference: vi.fn(), saveEaKinds: vi.fn()};
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const kzCatalogue = {
    expense_codes: [
        {code: '9230', label: 'Bürobedarf'},
        {code: '9160', label: 'Reisen, Fahrten und Diäten'},
    ],
    income_codes: [{code: '9040', label: 'Honorare'}],
    e1b_codes: [{code: '9135', label: 'Vermietung (E1B)'}],
};

const lists: EaKindLists = {
    expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
    income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
};

function renderPanel(
    data: EaKindLists = lists,
    onKindsSaved?: () => void,
    catalogue: unknown = kzCatalogue,
) {
    vi.mocked(useEaKinds).mockReturnValue(swrResult<ReturnType<typeof useEaKinds>>(data));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({kz_catalogue: catalogue}));
    return renderWithProviders(<EaKindsSettingsPanel onKindsSaved={onKindsSaved}/>);
}

describe('EaKindsSettingsPanel (#81, D-110/D-111)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(saveEaKinds).mockResolvedValue(lists);
    });

    it('zeigt Name, KZ-Auswahl und Vorgabe-Anteil getrennt und speichert unverändert', async () => {
        const user = userEvent.setup();
        renderPanel();

        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toHaveValue('Bürobedarf');
        expect(screen.getByLabelText('E1a-Kennzahl 1 (Ausgaben)')).toHaveValue('9230');
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveValue(100);
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveAttribute('required');
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveAttribute('step', '5');
        expect(screen.getByText('Entfernte Kategorien bleiben in bestehenden Buchungen als Namens-Snapshot erhalten.')).toBeVisible();

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await user.click(save);

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
        });
        expect(screen.getByRole('status')).toHaveTextContent('Die Arten wurden gespeichert.');
    });

    it('bietet Kennzahlen aus dem Katalog als Select mit Code und Bezeichnung statt Freitext', async () => {
        const user = userEvent.setup();
        renderPanel();

        const select = screen.getByLabelText('E1a-Kennzahl 1 (Ausgaben)');
        expect(select.tagName).toBe('SELECT');
        expect(screen.queryByRole('textbox', {name: 'E1a-Kennzahl 1 (Ausgaben)'})).toBeNull();
        expect(select).toHaveTextContent('9160 - Reisen, Fahrten und Diäten');
        expect(select).toHaveTextContent('9135 - Vermietung (E1B)');
        expect(screen.getByLabelText('E1a-Kennzahl 1 (Einnahmen)')).toHaveTextContent('9040 - Honorare');

        await user.selectOptions(select, '');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: null, share_percent: 100}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
        });
    });

    it('zeigt auch einen Katalog aus Kennzahl-zu-Bezeichnung-Zuordnungen mit Label an', () => {
        renderPanel(lists, undefined, {'9160': 'Reisen, Fahrten und Diäten'});

        expect(screen.getByLabelText('E1a-Kennzahl 1 (Ausgaben)')).toHaveTextContent('9160 - Reisen, Fahrten und Diäten');
    });

    it('behält eine alte KZ-Label-Zuordnung ohne stille Änderung bei', async () => {
        const user = userEvent.setup();
        renderPanel({
            expense: [{type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100}],
            income: [],
        });

        const select = screen.getByLabelText('E1a-Kennzahl 1 (Ausgaben)');
        expect(select).toHaveValue('9230 - Bürobedarf');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100}],
            income: [],
        });
    });

    it('legt eine eigene Kategorie mit KZ-Auswahl an', async () => {
        const user = userEvent.setup();
        renderPanel();

        const add = screen.getByRole('button', {name: 'Ausgaben-Art hinzufügen'});
        expect(add).toHaveTextContent('Kategorie hinzufügen');
        await user.click(add);
        await user.type(screen.getByLabelText('Art 2 (Ausgaben)'), 'Reisekosten');
        await user.selectOptions(screen.getByLabelText('E1a-Kennzahl 2 (Ausgaben)'), '9160');

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [
                {type: 'Bürobedarf', e1a: '9230', share_percent: 100},
                {type: 'Reisekosten', e1a: '9160', share_percent: 100},
            ],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
        });
    });

    it('entfernt eine eigene Kategorie erst nach Benutzeraktion und ohne Buchungen anzutasten', async () => {
        const user = userEvent.setup();
        renderPanel();

        const remove = screen.getByRole('button', {name: 'Art 1 (Einnahmen) entfernen'});
        expect(remove).toHaveTextContent('Kategorie entfernen');
        await user.click(remove);

        expect(screen.queryByLabelText('Art 1 (Einnahmen)')).toBeNull();
        expect(saveEaKinds).not.toHaveBeenCalled();
        expect(screen.getByText('Entfernte Kategorien bleiben in bestehenden Buchungen als Namens-Snapshot erhalten.')).toBeVisible();

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        // Nur die Brand-Liste wird geschrieben; bestehende Buchungen sind nicht
        // Gegenstand dieses Formulars (D-111: Namens-Snapshot bleibt erhalten).
        expect(saveEaKinds).toHaveBeenCalledTimes(1);
        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
            income: [],
        });
    });

    it('erkennt einen alten Anteilssuffix im Namen als Hinweis ohne Daten zu ändern', async () => {
        const user = userEvent.setup();
        const legacy: EaKindLists = {
            expense: [{type: 'Laptop 40 % privat', e1a: '9130', share_percent: 60}],
            income: [],
        };
        renderPanel(legacy, undefined, {
            ...kzCatalogue,
            expense_codes: [...kzCatalogue.expense_codes, {code: '9130', label: 'Arbeitsmittel'}],
        });

        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toHaveValue('Laptop 40 % privat');
        expect(screen.getByText('Anteil bitte im eigenen Feld pflegen')).toBeVisible();

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Laptop 40 % privat', e1a: '9130', share_percent: 60}],
            income: [],
        });
    });

    it('validiert den Vorgabe-Anteil in 5-%-Schritten und zeigt Fehler beim Tippen', async () => {
        const user = userEvent.setup();
        renderPanel();

        const share = screen.getByLabelText('Betriebsanteil 1 (Ausgaben)');
        await user.clear(share);
        await user.type(share, '7');
        expect(screen.getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeDisabled();
        expect(saveEaKinds).not.toHaveBeenCalled();

        await user.clear(share);
        await user.type(share, '105');
        expect(screen.getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();

        await user.clear(share);
        await user.type(share, '5');
        expect(screen.queryByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeNull();
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 5}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
        });
    });

    it('lässt Einnahmen-Anteile von 0 und 100 unverändert', async () => {
        const user = userEvent.setup();
        renderPanel({
            expense: [],
            income: [{type: 'Privater Verkauf', e1a: null, share_percent: 0}],
        });

        expect(screen.getByLabelText('Betriebsanteil 1 (Einnahmen)')).toHaveValue(0);
        expect(screen.getByLabelText('E1a-Kennzahl 1 (Einnahmen)')).toHaveValue('');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [],
            income: [{type: 'Privater Verkauf', e1a: null, share_percent: 0}],
        });
    });

    it('blockiert doppelte Arten je Richtung und zeigt einen deutschen Fehler', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByRole('button', {name: 'Ausgaben-Art hinzufügen'}));
        await user.type(screen.getByLabelText('Art 2 (Ausgaben)'), 'bürobedarf');

        expect(screen.getByText('Doppelte Arten sind nicht erlaubt. Bitte fassen Sie die Einträge je Richtung zusammen.')).toBeVisible();
        const save = screen.getByRole('button', {name: 'Arten speichern'});
        expect(save).toBeDisabled();
        expect(saveEaKinds).not.toHaveBeenCalled();
    });

    it('räumt den Fehler einer leeren Zeile beim Tippen ab, nicht erst beim Verlassen', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByRole('button', {name: 'Ausgaben-Art hinzufügen'}));
        expect(screen.getByText('Bitte eine Art angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeDisabled();

        await user.type(screen.getByLabelText('Art 2 (Ausgaben)'), 'Reisekosten');
        expect(screen.queryByText('Bitte eine Art angeben')).toBeNull();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeEnabled();
    });

    it('lädt nach dem Speichern die Referenz neu und bei einem Fehler nicht (#81)', async () => {
        const user = userEvent.setup();
        const onKindsSaved = vi.fn();
        renderPanel(lists, onKindsSaved);

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await user.click(save);
        expect(onKindsSaved).toHaveBeenCalledTimes(1);

        vi.mocked(saveEaKinds).mockRejectedValueOnce(new Error('kaputt'));
        await user.click(save);
        expect(screen.getByRole('alert')).toHaveTextContent('Die Arten konnten nicht gespeichert werden.');
        expect(onKindsSaved).toHaveBeenCalledTimes(1);
    });
});

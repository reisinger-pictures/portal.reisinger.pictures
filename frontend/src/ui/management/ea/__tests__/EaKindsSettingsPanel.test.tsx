import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { saveEaKinds, useEaKinds, useEaReference, type EaKindLists } from '../../../../logic/useEa';
import { usePermissions, type Permissions } from '../../../../logic/usePermissions';
import { renderWithProviders } from '../../../../test-setup';
import EaKindsSettingsPanel from '../EaKindsSettingsPanel';

// #168: das Formular liest die Rolle; standardmäßig ist der Test ein Super-Admin.
vi.mock('../../../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

function permissions(isSuperAdmin: boolean): Permissions {
    return {
        isStaff: true,
        isSuperAdmin,
        isAdmin: isSuperAdmin,
        isPhotographer: false,
        isOrgAdmin: false,
        canEditMetadata: false,
        isPowerUser: false,
        canAccessB2BFeatures: true,
        canAccessProjectsBoard: isSuperAdmin,
        canAccessProductionBoard: isSuperAdmin,
        showOrgsSection: true,
        showCRM: true,
        showInvoicing: true,
        showPayouts: isSuperAdmin,
    };
}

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
    expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100, default_life_years: null}],
    income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
};

function renderPanel(
    data: EaKindLists = lists,
    onKindsSaved?: () => void,
    catalogue: unknown = kzCatalogue,
    isSuperAdmin = true,
) {
    vi.mocked(useEaKinds).mockReturnValue(swrResult<ReturnType<typeof useEaKinds>>(data));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({kz_catalogue: catalogue}));
    vi.mocked(usePermissions).mockReturnValue(permissions(isSuperAdmin));
    return renderWithProviders(<EaKindsSettingsPanel onKindsSaved={onKindsSaved} lastPinnedYear={2026}/>);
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
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)')).toHaveValue('9230');
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveValue(100);
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).not.toBeRequired();
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveAttribute('step', '5');
        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByText('Entfernte Kategorien bleiben in bestehenden Buchungen als Namens-Snapshot erhalten.')).toBeVisible();

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await user.click(save);

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100, default_life_years: null}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
        });
        expect(screen.getByRole('status')).toHaveTextContent('Die Arten wurden gespeichert.');
    });

    it('bietet Kennzahlen aus dem Katalog als Select mit Code und Bezeichnung statt Freitext', async () => {
        const user = userEvent.setup();
        renderPanel();

        const select = screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)');
        expect(select.tagName).toBe('SELECT');
        expect(screen.queryByRole('textbox', {name: 'E1A/E1B-Kennzahl 1 (Ausgaben)'})).toBeNull();
        expect(select).toHaveTextContent('9160 - Reisen, Fahrten und Diäten');
        expect(select).toHaveTextContent('9135 - Vermietung (E1B)');
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Einnahmen)')).toHaveTextContent('9040 - Honorare');

        await user.selectOptions(select, '');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: null, share_percent: 100, default_life_years: null}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
        });
    });

    it('zeigt auch einen Katalog aus Kennzahl-zu-Bezeichnung-Zuordnungen mit Label an', () => {
        renderPanel(lists, undefined, {'9160': 'Reisen, Fahrten und Diäten'});

        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)')).toHaveTextContent('9160 - Reisen, Fahrten und Diäten');
    });

    it('behält eine alte KZ-Label-Zuordnung ohne stille Änderung bei', async () => {
        const user = userEvent.setup();
        renderPanel({
            expense: [{type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100, default_life_years: null}],
            income: [],
        });

        const select = screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)');
        expect(select).toHaveValue('9230 - Bürobedarf');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100, default_life_years: null}],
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
        await user.selectOptions(screen.getByLabelText('E1A/E1B-Kennzahl 2 (Ausgaben)'), '9160');

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [
                {type: 'Bürobedarf', e1a: '9230', share_percent: 100, default_life_years: null},
                {type: 'Reisekosten', e1a: '9160', share_percent: 100, default_life_years: null},
            ],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
        });
    });

    it('entfernt eine eigene Kategorie erst nach Benutzeraktion und ohne Buchungen anzutasten', async () => {
        const user = userEvent.setup();
        renderPanel();

        const remove = screen.getByRole('button', {name: 'Art 1 (Einnahmen) entfernen'});
        expect(remove).toHaveTextContent('Kategorie entfernen');
        // #165: `text-error` is #ff627d (2.82:1 on white); the destructive label
        // uses the dark error variant (6.14:1) instead.
        expect(remove).toHaveClass('text-error-strong');
        expect(remove).not.toHaveClass('text-error');
        await user.click(remove);

        expect(screen.queryByLabelText('Art 1 (Einnahmen)')).toBeNull();
        expect(saveEaKinds).not.toHaveBeenCalled();
        expect(screen.getByText('Entfernte Kategorien bleiben in bestehenden Buchungen als Namens-Snapshot erhalten.')).toBeVisible();

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        // Nur die Brand-Liste wird geschrieben; bestehende Buchungen sind nicht
        // Gegenstand dieses Formulars (D-111: Namens-Snapshot bleibt erhalten).
        expect(saveEaKinds).toHaveBeenCalledTimes(1);
        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100, default_life_years: null}],
            income: [],
        });
    });

    it('erkennt einen alten Anteilssuffix im Namen als Hinweis ohne Daten zu ändern', async () => {
        const user = userEvent.setup();
        const legacy: EaKindLists = {
            expense: [{type: 'Laptop 40 % privat', e1a: '9130', share_percent: 60, default_life_years: null}],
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
            expense: [{type: 'Laptop 40 % privat', e1a: '9130', share_percent: 60, default_life_years: null}],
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
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 5, default_life_years: null}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
        });
    });

    it('lässt Einnahmen-Anteile von 0 und 100 unverändert', async () => {
        const user = userEvent.setup();
        renderPanel({
            expense: [],
            income: [{type: 'Privater Verkauf', e1a: null, share_percent: 0, default_life_years: null}],
        });

        expect(screen.getByLabelText('Betriebsanteil 1 (Einnahmen)')).toHaveValue(0);
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Einnahmen)')).toHaveValue('');
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [],
            income: [{type: 'Privater Verkauf', e1a: null, share_percent: 0, default_life_years: null}],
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

    // #200: der globale „serverseitig gepinnt"-Hinweis sagt nicht, ab wann eine
    // Änderung gilt; die echte Regel steht direkt an den editierbaren Feldern.
    it('erklärt Super-Admins: Änderungen gelten für neue Buchungen (#200)', () => {
        renderPanel();

        expect(screen.getByTestId('ea-kinds-validity'))
            .toHaveTextContent('Änderungen gelten für neue Buchungen; bestehende Buchungen behalten ihre gespeicherten Werte. 2026 ist die gepinnte Regelbasis für die Buchungsjahre.');
        expect(screen.queryByTestId('ea-kinds-readonly')).not.toBeInTheDocument();
    });

    // #168: `PUT /ea/kinds` ist super_admin-exklusiv. Ohne Gate bediente jede
    // EA-Rolle das Formular und erhielt erst beim Speichern eine 403.
    it('rendert die Arten für Nicht-Super-Admins nur lesbar (#168)', async () => {
        const user = userEvent.setup();
        renderPanel(lists, undefined, kzCatalogue, false);

        expect(screen.getByTestId('ea-kinds-readonly')).toHaveTextContent('Nur Super-Admins können die Arten ändern');
        expect(screen.queryByTestId('ea-kinds-validity')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toBeDisabled();
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)')).toBeDisabled();
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Ausgaben-Art hinzufügen'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Art 1 (Ausgaben) entfernen'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeDisabled();

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));
        expect(saveEaKinds).not.toHaveBeenCalled();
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

    it('bietet die Vorgabe-Nutzungsdauer nur für AfA-Kennzahlen an und speichert sie', async () => {
        const user = userEvent.setup();
        renderPanel(
            {
                expense: [
                    // 9135 ist eine AfA-Kennzahl in E1B-Schreibweise; das Präfix zählt nicht.
                    {type: 'Laptop', e1a: 'E1B 9135', share_percent: 100, default_life_years: 3},
                    {type: 'Bürobedarf', e1a: '9230', share_percent: 100, default_life_years: null},
                ],
                income: [],
            },
            undefined,
            {
                ...kzCatalogue,
                expense_codes: [...kzCatalogue.expense_codes, {code: '9130', label: 'Arbeitsmittel'}],
            },
        );

        const life = screen.getByLabelText('Nutzungsdauer 1 (Ausgaben)');
        expect(life).toHaveValue(3);
        // Leer bleiben ist erlaubt, deshalb kein Pflichtfeld.
        expect(life).not.toBeRequired();
        // Nicht-AfA: kein Feld für die Nutzungsdauer.
        expect(screen.queryByLabelText('Nutzungsdauer 2 (Ausgaben)')).toBeNull();

        await user.selectOptions(screen.getByLabelText('E1A/E1B-Kennzahl 2 (Ausgaben)'), '9130');
        await user.type(screen.getByLabelText('Nutzungsdauer 2 (Ausgaben)'), '5');

        // Der Wechsel weg von der AfA-Kennzahl leert den Wert statt ihn zu behalten.
        await user.selectOptions(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)'), '9230');
        expect(screen.queryByLabelText('Nutzungsdauer 1 (Ausgaben)')).toBeNull();

        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [
                {type: 'Laptop', e1a: '9230', share_percent: 100, default_life_years: null},
                {type: 'Bürobedarf', e1a: '9130', share_percent: 100, default_life_years: 5},
            ],
            income: [],
        });
    });

    it('verlangt eine Vorgabe-Nutzungsdauer zwischen 2 und 99 Jahren', async () => {
        const user = userEvent.setup();
        renderPanel(
            {
                expense: [{type: 'Laptop', e1a: '9130', share_percent: 100, default_life_years: null}],
                income: [],
            },
            undefined,
            {
                ...kzCatalogue,
                expense_codes: [...kzCatalogue.expense_codes, {code: '9130', label: 'Arbeitsmittel'}],
            },
        );

        const life = screen.getByLabelText('Nutzungsdauer 1 (Ausgaben)');
        expect(life).toHaveValue(null);

        await user.type(life, '1');
        expect(screen.getByText('Nutzungsdauer zwischen 2 und 99 Jahren angeben oder leer lassen')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeDisabled();

        await user.clear(life);
        expect(screen.queryByText('Nutzungsdauer zwischen 2 und 99 Jahren angeben oder leer lassen')).toBeNull();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeEnabled();
    });

    // #244: die Pflichtmarkierung folgt dem Zod-Schema. Nur der Name ist
    // `min(1)`; `shareIsValid('')` ist ausdrücklich erlaubt und wird zu null.
    it('markiert nur den Namen als Pflicht und speichert einen leeren Anteil als null', async () => {
        const user = userEvent.setup();
        renderPanel();

        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toBeRequired();
        expect(screen.getByLabelText('E1A/E1B-Kennzahl 1 (Ausgaben)')).not.toBeRequired();
        const share = screen.getByLabelText('Betriebsanteil 1 (Ausgaben)');
        expect(share).not.toBeRequired();
        expect(screen.getAllByText(/Leere Kennzahl, Anteil oder Nutzungsdauer bleiben ungesetzt\./))
            .toHaveLength(2);

        await user.clear(share);
        expect(screen.queryByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeNull();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeEnabled();
        await user.click(screen.getByRole('button', {name: 'Arten speichern'}));

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: null, default_life_years: null}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100, default_life_years: null}],
        });
    });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { saveEaKinds, useEaKinds, type EaKindLists } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaKindsSettingsPanel from '../EaKindsSettingsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaKinds: vi.fn(), saveEaKinds: vi.fn()};
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const lists: EaKindLists = {
    expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
    income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
};

function renderPanel(data: EaKindLists = lists, onKindsSaved?: () => void) {
    vi.mocked(useEaKinds).mockReturnValue(swrResult<ReturnType<typeof useEaKinds>>(data));
    return renderWithProviders(<EaKindsSettingsPanel onKindsSaved={onKindsSaved}/>);
}

describe('EaKindsSettingsPanel (#81)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(saveEaKinds).mockResolvedValue(lists);
    });

    it('zeigt beide Richtungen und speichert die Listen unverändert', async () => {
        const user = userEvent.setup();
        renderPanel();

        expect(screen.getByLabelText('Art 1 (Ausgaben)')).toHaveValue('Bürobedarf');
        expect(screen.getByLabelText('E1a-Kennzahl 1 (Ausgaben)')).toHaveValue('9230');
        expect(screen.getByLabelText('Betriebsanteil 1 (Ausgaben)')).toHaveValue(100);
        expect(screen.getByLabelText('Art 1 (Einnahmen)')).toHaveValue('Honorar');

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
        });
        expect(screen.getByRole('status')).toHaveTextContent('Die Arten wurden gespeichert.');
    });

    it('fügt eine Zeile hinzu und sendet leere Kennzahl als null', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByRole('button', {name: 'Ausgaben-Art hinzufügen'}));
        await user.type(screen.getByLabelText('Art 2 (Ausgaben)'), 'Reisekosten');

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [
                {type: 'Bürobedarf', e1a: '9230', share_percent: 100},
                {type: 'Reisekosten', e1a: null, share_percent: 100},
            ],
            income: [{type: 'Honorar', e1a: '9040', share_percent: 100}],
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
        // Eine leere Zeile ist ein Fehlerfall: der Speichern-Knopf bleibt zu,
        // und der Grund steht direkt an der Zeile.
        expect(screen.getByText('Bitte eine Art angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeDisabled();

        // Der Fehler muss beim Tippen verschwinden. Bliebe er bis zum Blur
        // stehen, verschöbe seine Meldung den Speichern-Knopf um eine Zeile
        // und der Klick des Nutzers ginge ins Leere (E2E: ea-booking-kinds).
        await user.type(screen.getByLabelText('Art 2 (Ausgaben)'), 'Reisekosten');
        expect(screen.queryByText('Bitte eine Art angeben')).toBeNull();
        expect(screen.getByRole('button', {name: 'Arten speichern'})).toBeEnabled();
    });

    it('lädt nach dem Speichern die Referenz neu und bei einem Fehler nicht (#81)', async () => {
        const user = userEvent.setup();
        const onKindsSaved = vi.fn();
        renderPanel(lists, onKindsSaved);

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);
        await waitFor(() => expect(onKindsSaved).toHaveBeenCalledTimes(1));

        vi.mocked(saveEaKinds).mockRejectedValueOnce(new Error('kaputt'));
        await user.click(save);
        expect(await screen.findByRole('alert')).toHaveTextContent('Die Arten konnten nicht gespeichert werden.');
        expect(onKindsSaved).toHaveBeenCalledTimes(1);
    });

    it('entfernt eine Zeile vor dem Speichern', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.click(screen.getByRole('button', {name: 'Art 1 (Einnahmen) entfernen'}));
        expect(screen.queryByLabelText('Art 1 (Einnahmen)')).toBeNull();

        const save = screen.getByRole('button', {name: 'Arten speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(saveEaKinds).toHaveBeenCalledWith({
            expense: [{type: 'Bürobedarf', e1a: '9230', share_percent: 100}],
            income: [],
        });
    });
});

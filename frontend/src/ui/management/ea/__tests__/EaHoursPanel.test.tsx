import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaHour,
    useEaHours,
    useEaReference,
    type EaHour,
    type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaHoursPanel from '../EaHoursPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        createEaHour: vi.fn(),
        useEaHours: vi.fn(),
        useEaReference: vi.fn(),
    };
});

function swrResult<R>(data: unknown, mutate: () => Promise<unknown> = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

// #145: the project select is fed from `reference.ea_projects` only.
const reference = {
    business_year: 2026,
    ea_projects: [
        {id: 1, name: 'Website'},
        {id: 2, name: 'Studio'},
    ],
} as unknown as EaReference;

function renderPanel(
    entries: EaHour[] = [],
    mutate: () => Promise<unknown> = vi.fn(),
) {
    vi.mocked(useEaHours).mockReturnValue(swrResult<ReturnType<typeof useEaHours>>({
        hours: entries,
        total_minutes: entries.reduce((sum, entry) => sum + entry.minutes, 0),
    }, mutate));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
    return renderWithProviders(<EaHoursPanel year={2026} month={3}/>);
}

const today = new Date().getDate();

describe('EaHoursPanel (#119, #145, D-104)', () => {
    beforeEach(() => {
        vi.mocked(createEaHour).mockReset();
        vi.mocked(createEaHour).mockResolvedValue(undefined);
        vi.mocked(useEaHours).mockReset();
        vi.mocked(useEaReference).mockReset();
    });

    it('schlägt den heutigen Tag vor und verlangt ihn als Pflichtfeld', () => {
        renderPanel();

        const day = screen.getByLabelText('Tag');
        expect(day).toHaveValue(today);
        expect(day).toBeRequired();
        expect(day).toHaveAttribute('min', '1');
        expect(day).toHaveAttribute('max', '31');
        // Without hours the save button stays disabled.
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
    });

    it('speichert Tag und Dauer ohne 422 und leert anschließend das Formular', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn().mockResolvedValue(undefined);
        renderPanel([], mutate);

        await user.type(screen.getByLabelText('Stunden'), '1,5');
        await user.selectOptions(screen.getByLabelText('Projekt'), 'Website');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(createEaHour).toHaveBeenCalledWith({
            year: 2026,
            month: 3,
            day: today,
            minutes: 90,
            project: 'Website',
            description: null,
        });
        expect(mutate).toHaveBeenCalled();
        expect(screen.getByLabelText('Stunden')).toHaveValue('');
        expect(screen.getByLabelText('Tag')).toHaveValue(today);
    });

    it('wählt das Projekt aus dem Katalog und erlaubt es leer (#145)', async () => {
        const user = userEvent.setup();
        renderPanel();

        const project = screen.getByLabelText('Projekt');
        expect(project.tagName).toBe('SELECT');
        expect(within(project).getAllByRole('option').map((option) => option.textContent))
            .toEqual(['Kein Projekt', 'Website', 'Studio']);
        expect(project).toHaveValue('');

        await user.type(screen.getByLabelText('Stunden'), '2');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(createEaHour).toHaveBeenCalledWith(expect.objectContaining({project: null}));
    });

    it('blockiert den Tag außerhalb von 1 bis 31 mit Inline-Meldung', async () => {
        const user = userEvent.setup();
        renderPanel();

        const day = screen.getByLabelText('Tag');
        await user.clear(day);
        await user.type(day, '32');

        expect(await screen.findByText('Tag zwischen 1 und 31 angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
        expect(createEaHour).not.toHaveBeenCalled();
    });

    it('verlangt einen Tag und meldet ein leeres Feld', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '2');
        await user.clear(screen.getByLabelText('Tag'));

        expect(await screen.findByText('Tag zwischen 1 und 31 angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
    });

    it('verlangt eine positive Stundenzahl vor dem Speichern', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '0');

        expect(await screen.findByText('Geben Sie eine positive Stundenzahl an')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
        expect(createEaHour).not.toHaveBeenCalled();
    });
});

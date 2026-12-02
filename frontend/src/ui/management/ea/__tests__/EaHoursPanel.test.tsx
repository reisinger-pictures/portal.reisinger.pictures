import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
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

const hour = (overrides: Partial<EaHour> = {}): EaHour => ({
    id: 1,
    date: '2026-03-12',
    time: '09:30',
    year: 2026,
    month: 3,
    day: 12,
    minutes: 90,
    project: 'Website',
    description: null,
    ...overrides,
});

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

describe('EaHoursPanel (#119/D-116, #145, D-104)', () => {
    beforeEach(() => {
        vi.mocked(createEaHour).mockReset();
        vi.mocked(createEaHour).mockResolvedValue(undefined);
        vi.mocked(useEaHours).mockReset();
        vi.mocked(useEaReference).mockReset();
    });

    it('erfasst Datum und Uhrzeit und schlägt einen Tag im gewählten Monat vor', () => {
        renderPanel();

        const date = screen.getByLabelText('Datum');
        expect(date).toHaveAttribute('type', 'date');
        expect((date as HTMLInputElement).value).toMatch(/^2026-03-\d{2}$/);
        expect(date).toBeRequired();

        const time = screen.getByLabelText('Uhrzeit');
        expect(time).toHaveAttribute('type', 'time');
        expect((time as HTMLInputElement).value).toMatch(/^\d{2}:\d{2}$/);
        expect(time).toBeRequired();

        // Without hours the save button stays disabled.
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
    });

    it('speichert Datum, Uhrzeit und Dauer ohne Monat oder Tag im Payload', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn().mockResolvedValue(undefined);
        renderPanel([], mutate);

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-03-12'}});
        fireEvent.change(screen.getByLabelText('Uhrzeit'), {target: {value: '09:30'}});
        await user.type(screen.getByLabelText('Stunden'), '1,5');
        await user.selectOptions(screen.getByLabelText('Projekt'), 'Website');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(createEaHour).toHaveBeenCalledWith({
            date: '2026-03-12',
            time: '09:30',
            minutes: 90,
            project: 'Website',
            description: null,
        });
        expect(mutate).toHaveBeenCalled();
        expect(screen.getByLabelText('Stunden')).toHaveValue('');
        expect((screen.getByLabelText('Datum') as HTMLInputElement).value).toMatch(/^2026-03-\d{2}$/);
    });

    it('zeigt Datum, Uhrzeit und Dauer der gespeicherten Zeilen', () => {
        renderPanel([hour(), hour({id: 2, date: '2026-03-14', time: '18:00', minutes: 45, project: null})]);

        const rows = screen.getAllByRole('row').slice(1);
        expect(within(rows[0]).getByText('12.03.2026')).toBeVisible();
        expect(within(rows[0]).getByText('09:30')).toBeVisible();
        expect(within(rows[0]).getByText('1 h 30 min')).toBeVisible();
        expect(within(rows[1]).getByText('14.03.2026')).toBeVisible();
        expect(within(rows[1]).getByText('18:00')).toBeVisible();
    });

    it('wählt das Projekt aus dem Katalog und erlaubt es leer (#145)', async () => {
        const user = userEvent.setup();
        renderPanel();

        const project = screen.getByLabelText('Projekt');
        expect(project.tagName).toBe('SELECT');
        // #235: project options are sorted alphabetically; the empty option stays first.
        expect(within(project).getAllByRole('option').map((option) => option.textContent))
            .toEqual(['Kein Projekt', 'Studio', 'Website']);
        expect(project).toHaveValue('');

        await user.type(screen.getByLabelText('Stunden'), '2');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(createEaHour).toHaveBeenCalledWith(expect.objectContaining({project: null}));
    });

    it('blockiert ein unmögliches Datum mit Inline-Meldung', async () => {
        renderPanel();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-02-30'}});

        expect(await screen.findByText('Bitte ein gültiges Datum angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Stunden speichern'})).toBeDisabled();
        expect(createEaHour).not.toHaveBeenCalled();
    });

    it('verlangt Datum und Uhrzeit und meldet ein leeres Feld', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '2');
        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: ''}});

        expect(await screen.findByText('Bitte ein gültiges Datum angeben')).toBeVisible();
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

    it('setzt das Datum beim Monatswechsel in der Seite auf den neuen Monat (#257)', () => {
        // Fixer Zeitpunkt im Juli: März, September und Dezember sind dann
        // keine laufenden Monate, `initialValues` nimmt immer den 1.
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 6, 15, 10, 0));
        try {
            const {rerender} = renderPanel();
            const dateValue = () => (screen.getByLabelText('Datum') as HTMLInputElement).value;

            expect(dateValue()).toBe('2026-03-01');

            rerender(<EaHoursPanel year={2026} month={9}/>);
            expect(dateValue()).toBe('2026-09-01');

            rerender(<EaHoursPanel year={2026} month={12}/>);
            expect(dateValue()).toBe('2026-12-01');
        } finally {
            vi.useRealTimers();
        }
    });
});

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
        expect(mutate).toHaveBeenCalledTimes(1);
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

    // #404: Datumsfeld mit `max`=heute; die deutsche 422-Feldmeldung wird
    // unverändert gezeigt statt des allgemeinen Fallbacks.
    it('begrenzt das Datum auf heute (#404)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 6, 15, 10, 0));
        try {
            renderPanel();

            expect(screen.getByLabelText('Datum')).toHaveAttribute('max', '2026-07-15');
        } finally {
            vi.useRealTimers();
        }
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert (#404)', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaHour).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {date: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        renderPanel();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-03-12'}});
        await user.type(screen.getByLabelText('Stunden'), '1,5');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
    });

    // SB-15 (option a): a date outside the displayed month switches the
    // visible list to that month with a persistent notice, instead of the
    // row silently vanishing from the shown month.
    it('warnt vor dem Speichern und wechselt nach dem Speichern in den Zielmonat (SB-15)', async () => {
        const user = userEvent.setup();
        const mayHour = hour({id: 99, date: '2026-05-12', month: 5, day: 12});
        vi.mocked(useEaHours).mockImplementation((_year, month) => swrResult<ReturnType<typeof useEaHours>>(
            month === 5
                ? {hours: [mayHour], total_minutes: mayHour.minutes}
                : {hours: [], total_minutes: 0},
        ));
        vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
        renderWithProviders(<EaHoursPanel year={2026} month={3}/>);

        expect(screen.getByTestId('ea-hours-displayed-month')).toHaveTextContent(/März 2026/);

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-05-12'}});
        expect(screen.getByTestId('ea-hours-cross-month-hint')).toHaveTextContent(/Mai 2026/);
        expect(createEaHour).not.toHaveBeenCalled();

        await user.type(screen.getByLabelText('Stunden'), '1,5');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(createEaHour).toHaveBeenCalledWith(expect.objectContaining({date: '2026-05-12', minutes: 90}));
        expect(await screen.findByTestId('ea-hours-saved-notice'))
            .toHaveTextContent('Die Stunde wurde im Monat Mai 2026 gespeichert.');
        expect(screen.getByTestId('ea-hours-displayed-month')).toHaveTextContent(/Mai 2026/);
        // The saved row is present in the now-visible target month — in the
        // mobile card and in the desktop table (SB-17 renders both).
        expect(screen.getAllByText('12.05.2026').length).toBeGreaterThan(0);
        expect(within(screen.getByTestId('ea-hours-cards')).getByText('12.05.2026')).toBeVisible();
        expect(useEaHours).toHaveBeenCalledWith(2026, 5);
    });

    it('zeigt nach einem Speichern im angezeigten Monat eine sichtbare Erfolgsmeldung (SB-15/SB-16)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '2');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));

        expect(await screen.findByTestId('ea-hours-saved-notice'))
            .toHaveTextContent('Die Stunde wurde gespeichert.');
    });

    // SB-07: echtes <form> — Absenden über das Formular (Enter) speichert.
    it('speichert über das Formular ab (SB-07)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '2');
        const save = screen.getByRole('button', {name: 'Stunden speichern'});
        expect(save).toHaveAttribute('type', 'submit');
        const form = save.closest('form');
        expect(form).not.toBeNull();
        fireEvent.submit(form as HTMLFormElement);

        expect(await screen.findByTestId('ea-hours-saved-notice'))
            .toHaveTextContent('Die Stunde wurde gespeichert.');
        expect(createEaHour).toHaveBeenCalledTimes(1);
    });

    // SB-16: die Erfolgsmeldung verschwindet beim nächsten Tippen.
    it('blendet die Erfolgsmeldung beim nächsten Tippen aus (SB-16)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Stunden'), '2');
        await user.click(screen.getByRole('button', {name: 'Stunden speichern'}));
        expect(await screen.findByTestId('ea-hours-saved-notice')).toBeVisible();

        await user.type(screen.getByLabelText('Beschreibung'), 'x');
        expect(screen.queryByTestId('ea-hours-saved-notice')).not.toBeInTheDocument();
    });

    // SB-20: Feldfehler sind programmatisch mit ihrem Feld verknüpft.
    it('verknüpft Feldfehler per aria-describedby und aria-invalid (SB-20)', async () => {
        const user = userEvent.setup();
        renderPanel();

        // Element vor dem Fehler greifen: die Meldung steht im Label und
        // ändert dessen Text danach.
        const hours = screen.getByLabelText('Stunden');
        await user.type(hours, '0');
        expect(await screen.findByText('Geben Sie eine positive Stundenzahl an')).toBeVisible();
        expect(hours).toHaveAttribute('aria-invalid', 'true');
        const describedBy = hours.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy as string))
            .toHaveTextContent('Geben Sie eine positive Stundenzahl an');
    });

    // SB-17: auf schmalen Viewports zeigen Karten dieselben Zeilen wie die Tabelle.
    it('rendert mobile Karten neben der Tabelle (SB-17)', () => {
        renderPanel([hour({description: 'Beratung'})]);

        const cards = screen.getByTestId('ea-hours-cards');
        expect(cards).toHaveClass('md:hidden');
        expect(within(cards).getByText('12.03.2026')).toBeVisible();
        expect(within(cards).getByText('1 h 30 min')).toBeVisible();
        expect(within(cards).getByText('Beratung')).toBeVisible();
        // Die Tabelle bleibt für `md`+ vorhanden.
        expect(screen.getAllByRole('row')).toHaveLength(2);
    });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaApplication, useEaApplications } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaApplicationsPanel from '../EaApplicationsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaApplications: vi.fn(), createEaApplication: vi.fn()};
});

function swrResult<R>(data: unknown, mutate: () => Promise<unknown> = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

function renderPanel(applications: Array<{
    id: number; year: number; type: string; subject: string; status: 'open' | 'done'; note: string | null;
}> = []) {
    vi.mocked(useEaApplications).mockReturnValue(swrResult<
        ReturnType<typeof useEaApplications>
    >({applications}));
    return renderWithProviders(<EaApplicationsPanel year={2026}/>);
}

describe('EaApplicationsPanel Jahr/Monat-Zuordnung (#250)', () => {
    beforeEach(() => {
        vi.mocked(createEaApplication).mockReset();
        vi.mocked(createEaApplication).mockResolvedValue(undefined);
        vi.mocked(useEaApplications).mockReset();
    });

    it('nennt im Leerzustand das Wirtschaftsjahr und bildet keinen Monat ab', () => {
        renderPanel([]);

        expect(screen.getByTestId('ea-applications-year-scope')).toHaveTextContent('Anträge für 2026');
        expect(screen.getByTestId('ea-applications-year-scope'))
            .toHaveTextContent('ganze Wirtschaftsjahr, nicht für einen einzelnen Monat');
        expect(screen.getByText(/Noch keine Anträge für 2026 erfasst/)).toBeVisible();
        expect(screen.getByRole('heading', {name: 'Neuer Antrag für 2026'})).toBeVisible();
        expect(screen.getByText(/Er wird dem Wirtschaftsjahr 2026 zugeordnet/)).toBeVisible();
        expect(screen.queryByLabelText(/Monat/)).not.toBeInTheDocument();
    });

    it('nennt den Bezugszeitraum auch mit vorhandenen Anträgen', () => {
        renderPanel([{id: 1, year: 2026, type: 'ausgleich', subject: 'Ausgleich', status: 'open', note: null}]);

        expect(screen.getByTestId('ea-applications-year-scope')).toHaveTextContent('Anträge für 2026');
        expect(screen.getByRole('heading', {name: 'Neuer Antrag für 2026'})).toBeVisible();
        expect(within(screen.getByRole('table')).getByText('Ausgleich')).toBeVisible();
    });

    it('speichert weiterhin jahresbezogen ohne Monat im Payload (#250)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await user.type(screen.getByLabelText('Betreff'), 'Fristverlängerung');
        await user.selectOptions(screen.getByLabelText('Art'), 'frist');
        await user.click(screen.getByRole('button', {name: 'Antrag speichern'}));

        expect(createEaApplication).toHaveBeenCalledWith({
            year: 2026,
            type: 'frist',
            subject: 'Fristverlängerung',
            note: null,
        });
        expect(vi.mocked(createEaApplication).mock.calls[0]![0]).not.toHaveProperty('month');
    });
});

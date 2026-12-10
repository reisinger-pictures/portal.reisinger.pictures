import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import SelectionFilterBar from '../SelectionFilterBar';

// KK-08: the active filter was colour-only and the unrated filter mislabeled
// as „Neu". Every filter is a toggle with an accessible name and state, in a
// labelled group.
describe('SelectionFilterBar', () => {
    it('names the group and every filter, and marks only the active one pressed', () => {
        renderWithProviders(<SelectionFilterBar ratingFilter="unrated" setRatingFilter={vi.fn()} />);

        const group = screen.getByRole('group', { name: 'Nach Bewertung filtern' });
        expect(group).toBeInTheDocument();

        expect(screen.getByRole('button', { name: 'Alle Bilder anzeigen' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: 'Nur unbewertete Bilder anzeigen' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Nur bewertete Bilder anzeigen' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: 'Nur Bilder mit 5 Sternen anzeigen' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: 'Nur Bilder mit 1 Stern anzeigen' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Nur ignorierte Bilder anzeigen' })).toBeInTheDocument();

        // Visible label is the honest one — „Neu" is gone.
        expect(screen.getByText('Unbewertet')).toBeInTheDocument();
        expect(screen.queryByText('Neu')).not.toBeInTheDocument();
    });

    it('reports the chosen filter on click', async () => {
        const user = userEvent.setup();
        const setRatingFilter = vi.fn();
        renderWithProviders(<SelectionFilterBar ratingFilter="all" setRatingFilter={setRatingFilter} />);

        await user.click(screen.getByRole('button', { name: 'Nur Bilder mit 4 Sternen anzeigen' }));
        expect(setRatingFilter).toHaveBeenCalledWith('4');

        await user.click(screen.getByRole('button', { name: 'Nur unbewertete Bilder anzeigen' }));
        expect(setRatingFilter).toHaveBeenCalledWith('unrated');
    });
});

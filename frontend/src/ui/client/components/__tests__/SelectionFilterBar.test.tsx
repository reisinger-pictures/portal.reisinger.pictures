import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import SelectionFilterBar from '../SelectionFilterBar';

describe('SelectionFilterBar (KK-03)', () => {
    it('every filter button is a 44px touch target and still filters', async () => {
        const user = userEvent.setup();
        const setRatingFilter = vi.fn();
        renderWithProviders(<SelectionFilterBar ratingFilter="all" setRatingFilter={setRatingFilter} />);

        for (const name of ['Alle', 'Neu', 'Favoriten', '5', '4', '3', '2', '1', 'Ignoriert']) {
            const button = name.length === 1
                ? screen.getAllByRole('button').find(b => b.textContent?.trim().startsWith(name))
                : screen.getByRole('button', { name });
            expect(button, name).toBeDefined();
            expect(button).toHaveClass('min-h-11');
        }

        await user.click(screen.getByRole('button', { name: 'Favoriten' }));
        expect(setRatingFilter).toHaveBeenCalledWith('rated');
    });
});

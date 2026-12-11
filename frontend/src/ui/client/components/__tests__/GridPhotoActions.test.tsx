import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import type { Photo } from '../../../../logic/useGallery';
import GridPhotoActions from '../GridPhotoActions';

const photo: Photo = {
    id: 'p1',
    gallery_id: 'g1',
    filename: 'sommerfest.jpg',
    lr_uuid: 'uuid-p1',
    width: 100,
    height: 100,
    url: '/full1.jpg',
    thumb_url: '/thumb1.jpg',
    rating: 3,
    comment: '',
    title: 'Sommerfest am See',
};

describe('GridPhotoActions (FS-04)', () => {
    it('names the star group after the photo and every star by value', () => {
        renderWithProviders(<GridPhotoActions photo={photo} ratePhoto={vi.fn()} />);

        expect(screen.getByRole('radiogroup', { name: 'Bewertung für Sommerfest am See' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Nicht bewerten' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '1 Stern' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '3 Sterne' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '5 Sterne' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '3 Sterne' })).toBeChecked();
    });

    it('labels the comment field for this photo and saves it on blur', async () => {
        const user = userEvent.setup();
        const ratePhoto = vi.fn();
        renderWithProviders(<GridPhotoActions photo={photo} ratePhoto={ratePhoto} />);

        const comment = screen.getByLabelText('Kommentar für Sommerfest am See');
        await user.type(comment, 'Mein Kommentar');
        await user.tab();

        expect(ratePhoto).toHaveBeenCalledWith('p1', 3, 'Mein Kommentar');
    });

    it('uses mobile-sized touch targets for stars and comment (KK-03)', () => {
        renderWithProviders(<GridPhotoActions photo={photo} ratePhoto={vi.fn()} />);

        const group = screen.getByRole('radiogroup', { name: 'Bewertung für Sommerfest am See' });
        expect(group).toHaveClass('rating-lg');
        expect(group).not.toHaveClass('rating-sm');

        const comment = screen.getByLabelText('Kommentar für Sommerfest am See');
        expect(comment).toHaveClass('min-h-11');
        expect(comment).not.toHaveClass('input-xs');
    });

    it('rates via the labelled star control', async () => {
        const user = userEvent.setup();
        const ratePhoto = vi.fn();
        renderWithProviders(<GridPhotoActions photo={photo} ratePhoto={ratePhoto} />);

        await user.click(screen.getByRole('radio', { name: '5 Sterne' }));

        expect(ratePhoto).toHaveBeenCalledWith('p1', 5, '');
    });

    it('shows saved feedback only after the save succeeds', async () => {
        const user = userEvent.setup();
        let resolveSave: (saved: boolean) => void = () => undefined;
        const ratePhoto = vi.fn().mockReturnValue(new Promise<boolean>((resolve) => {
            resolveSave = resolve;
        }));
        renderWithProviders(<GridPhotoActions photo={photo} ratePhoto={ratePhoto} />);

        await user.click(screen.getByRole('radio', {name: '5 Sterne'}));

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        resolveSave(true);
        expect(await screen.findByRole('status')).toHaveTextContent('Gespeichert');
    });
});

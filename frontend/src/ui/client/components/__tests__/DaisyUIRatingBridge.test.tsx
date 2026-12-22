import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import type { Photo } from '../../../../logic/useGallery';
import DaisyUIRatingBridge from '../DaisyUIRatingBridge';

const photo: Photo = {
    id: 'p1',
    gallery_id: 'g1',
    filename: 'sommerfest.jpg',
    lr_uuid: 'uuid-p1',
    width: 100,
    height: 100,
    url: '/full1.jpg',
    thumb_url: '/thumb1.jpg',
    rating: 0,
    comment: '',
    title: 'Sommerfest am See',
};

describe('DaisyUIRatingBridge (FS-04)', () => {
    it('names the star group after the photo and every star by value', () => {
        renderWithProviders(<DaisyUIRatingBridge photo={photo} ratePhoto={vi.fn()} />);

        expect(screen.getByRole('radiogroup', { name: 'Bewertung für Sommerfest am See' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Nicht bewerten' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '1 Stern' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '2 Sterne' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '5 Sterne' })).toBeInTheDocument();
        expect(screen.getAllByRole('radio')).toHaveLength(6);
        expect(screen.getByRole('radio', { name: 'Nicht bewerten' })).toBeChecked();
        expect(screen.getByRole('radio', { name: '1 Stern' })).not.toBeChecked();
    });

    it('labels the comment field for this photo and saves it on blur', async () => {
        const user = userEvent.setup();
        const ratePhoto = vi.fn();
        renderWithProviders(<DaisyUIRatingBridge photo={photo} ratePhoto={ratePhoto} />);

        const comment = screen.getByLabelText('Kommentar für Sommerfest am See');
        await user.type(comment, 'Tolles Bild');
        await user.tab();

        expect(ratePhoto).toHaveBeenCalledWith('p1', 0, 'Tolles Bild');
    });

    it('rates via the labelled star control', async () => {
        const user = userEvent.setup();
        const ratePhoto = vi.fn();
        renderWithProviders(<DaisyUIRatingBridge photo={photo} ratePhoto={ratePhoto} />);

        await user.click(screen.getByRole('radio', { name: '4 Sterne' }));

        expect(ratePhoto).toHaveBeenCalledWith('p1', 4, '');
    });

    it('shows saved feedback only after the save succeeds', async () => {
        const user = userEvent.setup();
        let resolveSave: (saved: boolean) => void = () => undefined;
        const ratePhoto = vi.fn().mockReturnValue(new Promise<boolean>((resolve) => {
            resolveSave = resolve;
        }));
        renderWithProviders(<DaisyUIRatingBridge photo={photo} ratePhoto={ratePhoto} />);

        await user.click(screen.getByRole('radio', {name: '4 Sterne'}));

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        resolveSave(true);
        expect(await screen.findByRole('status')).toHaveTextContent('Gespeichert');
    });

    it('does not show saved feedback when the save fails', async () => {
        const user = userEvent.setup();
        const ratePhoto = vi.fn().mockResolvedValue(false);
        renderWithProviders(<DaisyUIRatingBridge photo={photo} ratePhoto={ratePhoto} />);

        await user.click(screen.getByRole('radio', {name: '4 Sterne'}));

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
});

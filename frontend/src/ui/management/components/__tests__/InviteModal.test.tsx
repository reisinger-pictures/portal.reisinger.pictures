import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import useSWR from 'swr';
import { apiMutate } from '../../../../api';
import { renderWithProviders } from '../../../../test-setup';
import InviteModal from '../InviteModal';

vi.mock('swr', () => ({ default: vi.fn() }));

vi.mock('../../../../api', () => ({
    apiMutate: vi.fn(),
    fetcher: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: vi.fn(), confirm: vi.fn() }),
}));

describe('InviteModal draft prefill', () => {
    it('starts with the draft name/rights and reports a created link', async () => {
        const onInviteCreated = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: [], error: undefined, isLoading: false, isValidating: false, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useSWR>);
        vi.mocked(apiMutate).mockResolvedValue({ success: true, link: 'https://portal.example/i/abc' });

        renderWithProviders(
            <InviteModal
                galleryId="gallery-1"
                galleryType="delivery"
                onClose={vi.fn()}
                initialName="Oma Erna"
                initialCanEditMeta
                onInviteCreated={onInviteCreated}
            />,
        );

        expect(screen.getByDisplayValue('Oma Erna')).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /Persönlicher Link/ })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Gast darf Metadaten bearbeiten/ })).toBeChecked();

        fireEvent.click(screen.getByRole('button', { name: 'Generieren' }));
        await waitFor(() => expect(onInviteCreated).toHaveBeenCalledOnce());
        expect(apiMutate).toHaveBeenCalledWith('/api/management/galleries/gallery-1/invites', 'POST', {
            name: 'Oma Erna', can_edit_metadata: true,
        });
        expect(screen.getByDisplayValue('https://portal.example/i/abc')).toBeInTheDocument();
    });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { renderWithProviders } from '../../../../test-setup';
import { apiMutate } from '../../../../api';
import EmailComposerModal from '../EmailComposerModal';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import type { ConfirmOptions } from '../../../components/UIContext';

const ui = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock('../../../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: ui.showToast }),
}));

vi.mock('../../../components/WysiwygEditor', () => ({
    default: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel?: string }) => (
        <textarea
            aria-label={ariaLabel}
            value={value}
            onChange={event => onChange(event.target.value)}
        />
    ),
}));

function renderComposer(props: ComponentProps<typeof EmailComposerModal>, confirm?: (options: ConfirmOptions) => Promise<boolean>) {
    return renderWithProviders(
        <ModalConfirmContext.Provider value={confirm ? { confirm } : null}>
            <EmailComposerModal {...props} />
        </ModalConfirmContext.Provider>,
    );
}

describe('EmailComposerModal variable hint', () => {
    // #315: the old message held literal braces in an ICU catalog entry, so
    // Lingui dropped them as values and users saw "Variablen: , ,".
    it('shows the three literal placeholder names instead of empty ICU values', () => {
        const { container } = renderComposer(
            { isOpen: true, onClose: vi.fn(), galleryId: 'gallery-1' },
        );

        expect(screen.getByRole('dialog')).toBeInTheDocument();

        const hint = container.querySelector('span.label-text-alt');
        expect(hint).not.toBeNull();
        const hintText = hint?.textContent ?? '';
        expect(hintText).toContain('{user_name}');
        expect(hintText).toContain('{gallery_name}');
        expect(hintText).toContain('{link}');
        expect(hintText).not.toContain('Variablen: , ,');
        expect(hintText).toBe('Variablen: {user_name}, {gallery_name}, {link}');
    });
});

describe('EmailComposerModal draft prefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(apiMutate).mockReset();
        ui.showToast.mockReset();
    });

    it('starts from the draft subject/body and reports a successful send', async () => {
        const onSent = vi.fn();
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderComposer(
            {
                isOpen: true,
                onClose: vi.fn(),
                galleryId: 'gallery-1',
                galleryName: 'Sonnenuntergang 2026',
                notifiedCount: 3,
                initialSubject: 'Entwurf Betreff',
                initialBody: '<p>Entwurf Text</p>',
                onSent,
            },
        );

        expect(screen.getByDisplayValue('Entwurf Betreff')).toBeInTheDocument();
        expect(screen.getByLabelText('Nachricht')).toHaveValue('<p>Entwurf Text</p>');

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));
        const confirmation = within(screen.getByTestId('email-send-confirm-dialog'));
        expect(confirmation.getByText(/An 3 Abonnent:innen der Galerie ‚Sonnenuntergang 2026‘ senden/)).toHaveTextContent(
            'An 3 Abonnent:innen der Galerie ‚Sonnenuntergang 2026‘ senden? Betreff: ‚Entwurf Betreff‘. Diese E-Mail kann nicht zurückgenommen werden.',
        );
        expect(apiMutate).not.toHaveBeenCalled();
        fireEvent.click(confirmation.getByRole('button', { name: 'Endgültig senden' }));
        await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
        expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/galleries/gallery-1/send-custom-email', 'POST',
            { subject: 'Entwurf Betreff', body: '<p>Entwurf Text</p>' },
        );
        expect(ui.showToast).toHaveBeenCalledWith('success', 'Erfolg! 3 E-Mails versendet.');
    });

    it('sends nothing when the confirmation is declined', async () => {
        const onSent = vi.fn();
        const onClose = vi.fn();
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderComposer(
            {
                isOpen: true,
                onClose,
                galleryId: 'gallery-1',
                galleryName: 'Sonnenuntergang 2026',
                notifiedCount: 3,
                initialSubject: 'Entwurf Betreff',
                initialBody: '<p>Entwurf Text</p>',
                onSent,
            },
        );

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));

        const confirmation = within(screen.getByTestId('email-send-confirm-dialog'));
        fireEvent.click(confirmation.getByRole('button', { name: 'Abbrechen' }));
        expect(apiMutate).not.toHaveBeenCalled();
        expect(onSent).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('falls back to a count-free confirmation when no recipient count is supplied', async () => {
        const onSent = vi.fn();
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderComposer(
            {
                isOpen: true,
                onClose: vi.fn(),
                galleryId: 'gallery-1',
                initialSubject: 'Entwurf Betreff',
                initialBody: '<p>Entwurf Text</p>',
                onSent,
            },
        );

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));
        expect(within(screen.getByTestId('email-send-confirm-dialog')).getByText(/An alle Abonnent:innen dieser Galerie senden/)).toBeInTheDocument();

        expect(onSent).not.toHaveBeenCalled();
    });

    it('shows a persistent German error inside the composer after a failed send', async () => {
        vi.mocked(apiMutate).mockRejectedValueOnce(new Error('Mailversand momentan nicht möglich.'));
        renderComposer({
            isOpen: true,
            onClose: vi.fn(),
            galleryId: 'gallery-1',
            initialSubject: 'Entwurf Betreff',
            initialBody: '<p>Entwurf Text</p>',
        });

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));
        fireEvent.click(within(screen.getByTestId('email-send-confirm-dialog')).getByRole('button', { name: 'Endgültig senden' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Mailversand momentan nicht möglich.');
        expect(ui.showToast).toHaveBeenCalledWith('error', 'Fehler: Mailversand momentan nicht möglich.');
    });

    it('guards the composer cancel action when fields are dirty', async () => {
        const onClose = vi.fn();
        const confirm = vi.fn()
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        renderComposer({
            isOpen: true,
            onClose,
            galleryId: 'gallery-1',
            initialSubject: 'Entwurf Betreff',
            initialBody: '<p>Entwurf Text</p>',
        }, confirm);

        fireEvent.change(screen.getByLabelText('Betreff'), { target: { value: 'Geänderter Betreff' } });
        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
        await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    });
});

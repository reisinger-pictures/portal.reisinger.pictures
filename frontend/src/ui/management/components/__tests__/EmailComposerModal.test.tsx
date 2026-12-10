import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import { apiMutate } from '../../../../api';
import EmailComposerModal from '../EmailComposerModal';

const ui = vi.hoisted(() => ({ showToast: vi.fn(), confirm: vi.fn() }));

vi.mock('../../../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: ui.showToast, confirm: ui.confirm }),
}));

vi.mock('../../../components/WysiwygEditor', () => ({
    default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
        <textarea
            aria-label="Inhalt (HTML)"
            value={value}
            onChange={event => onChange(event.target.value)}
        />
    ),
}));

describe('EmailComposerModal variable hint', () => {
    // #315: the old message held literal braces in an ICU catalog entry, so
    // Lingui dropped them as values and users saw "Variablen: , ,".
    it('shows the three literal placeholder names instead of empty ICU values', () => {
        const { container } = renderWithProviders(
            <EmailComposerModal isOpen onClose={vi.fn()} galleryId="gallery-1" />,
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
        ui.confirm.mockResolvedValue(true);
    });

    it('starts from the draft subject/body and reports a successful send', async () => {
        const onSent = vi.fn();
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderWithProviders(
            <EmailComposerModal
                isOpen
                onClose={vi.fn()}
                galleryId="gallery-1"
                galleryName="Sonnenuntergang 2026"
                notifiedCount={3}
                initialSubject="Entwurf Betreff"
                initialBody="<p>Entwurf Text</p>"
                onSent={onSent}
            />,
        );

        expect(screen.getByDisplayValue('Entwurf Betreff')).toBeInTheDocument();
        expect(screen.getByLabelText('Inhalt (HTML)')).toHaveValue('<p>Entwurf Text</p>');

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));
        await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
        expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('An 3 Abonnent:innen der Galerie ‚Sonnenuntergang 2026‘ senden? Betreff: ‚Entwurf Betreff‘. Diese E-Mail kann nicht zurückgenommen werden.'),
        }));
        expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/galleries/gallery-1/send-custom-email', 'POST',
            { subject: 'Entwurf Betreff', body: '<p>Entwurf Text</p>' },
        );
    });

    it('sends nothing when the confirmation is declined', async () => {
        const onSent = vi.fn();
        const onClose = vi.fn();
        ui.confirm.mockResolvedValue(false);
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderWithProviders(
            <EmailComposerModal
                isOpen
                onClose={onClose}
                galleryId="gallery-1"
                galleryName="Sonnenuntergang 2026"
                notifiedCount={3}
                initialSubject="Entwurf Betreff"
                initialBody="<p>Entwurf Text</p>"
                onSent={onSent}
            />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));

        await waitFor(() => expect(ui.confirm).toHaveBeenCalledOnce());
        expect(apiMutate).not.toHaveBeenCalled();
        expect(onSent).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('falls back to a count-free confirmation when no recipient count is supplied', async () => {
        const onSent = vi.fn();
        vi.mocked(apiMutate).mockResolvedValue({ notified_count: 3 });

        renderWithProviders(
            <EmailComposerModal
                isOpen
                onClose={vi.fn()}
                galleryId="gallery-1"
                initialSubject="Entwurf Betreff"
                initialBody="<p>Entwurf Text</p>"
                onSent={onSent}
            />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Nachricht Senden' }));

        await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
        expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('An alle Abonnent:innen dieser Galerie senden? Betreff: ‚Entwurf Betreff‘. Diese E-Mail kann nicht zurückgenommen werden.'),
        }));
    });
});

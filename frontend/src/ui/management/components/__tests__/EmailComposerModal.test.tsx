import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import EmailComposerModal from '../EmailComposerModal';

vi.mock('../../../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: vi.fn() }),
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

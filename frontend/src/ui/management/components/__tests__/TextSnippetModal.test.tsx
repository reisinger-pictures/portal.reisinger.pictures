import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import TextSnippetModal from '../TextSnippetModal';

const confirmMock = vi.fn().mockResolvedValue(false);

function renderSnippet(onClose: () => void, confirm: typeof confirmMock = confirmMock) {
    return renderWithProviders(
        <ModalConfirmContext.Provider value={{ confirm }}>
            <TextSnippetModal isOpen onClose={onClose} onSave={vi.fn()} />
        </ModalConfirmContext.Provider>,
    );
}

vi.mock('../../../components/WysiwygEditor', () => ({
    default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
        <textarea
            aria-label="Inhalt (HTML)"
            value={value}
            onChange={event => onChange(event.target.value)}
        />
    ),
}));

describe('TextSnippetModal', () => {
    it('keeps the entered snippet data open when saving rejects', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onSave = vi.fn().mockRejectedValue(new Error('Speichern fehlgeschlagen'));

        const { container } = renderWithProviders(
            <TextSnippetModal isOpen onClose={onClose} onSave={onSave} />,
        );

        const titleInput = container.querySelector('input[name="title"]') as HTMLInputElement;
        const shortcutInput = container.querySelector('input[name="shortcut"]') as HTMLInputElement;
        const contentInput = screen.getByLabelText('Inhalt (HTML)') as HTMLTextAreaElement;

        await user.type(titleInput, 'Datenschutz');
        await user.type(shortcutInput, 'datenschutz');
        await user.type(contentInput, 'Hinweis zum Datenschutz');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled());

        expect(onClose).not.toHaveBeenCalled();
        expect(titleInput).toHaveValue('Datenschutz');
        expect(shortcutInput).toHaveValue('datenschutz');
        expect(contentInput).toHaveValue('Hinweis zum Datenschutz');
    });

    // #225/#306: the dialog holds two short fields and an editor, not a 4xl form.
    it('uses the content-sized 2xl box with equal-width grid fields', () => {
        const {container} = renderWithProviders(
            <TextSnippetModal isOpen onClose={vi.fn()} onSave={vi.fn()} />,
        );

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        expect(box).toHaveClass('max-w-2xl', 'h-80vh');
        expect(box).not.toHaveClass('max-w-4xl');

        const titleInput = container.querySelector('input[name="title"]') as HTMLInputElement;
        const shortcutInput = container.querySelector('input[name="shortcut"]') as HTMLInputElement;
        // #306/D-134: no width caps — the two fields are equal grid cells.
        expect(titleInput.closest('div.grid')).toHaveClass('grid', 'grid-cols-1', 'md:grid-cols-2');
        expect(titleInput).not.toHaveClass('max-w-sm');
        expect(shortcutInput.closest('.join')).not.toHaveClass('max-w-xs');

        // The editor is still mounted with its own bounded height; only the
        // dialog width and the two short inputs changed.
        expect(screen.getByLabelText('Inhalt (HTML)')).toBeInTheDocument();
    });

    // PR-09: labels are associated (htmlFor/id), so AT and clicking find them.
    it('finds title and shortcut by their labels', async () => {
        const user = userEvent.setup();
        renderSnippet(vi.fn());
        const title = screen.getByLabelText('Titel (Intern)');
        const shortcut = screen.getByLabelText('Kürzel (Shortcut)');
        expect(title).toBeEnabled();
        expect(shortcut).toBeEnabled();
        await user.type(title, 'Datenschutz');
        await user.type(shortcut, 'ds');
        expect(title).toHaveValue('Datenschutz');
        expect(shortcut).toHaveValue('ds');
    });

    // PR-10 regression: a dirty snippet modal asks before discarding via the
    // backdrop/Escape path (the shell's guarded close), like ProductModal.
    it('asks before discarding a changed snippet when the backdrop is clicked', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderSnippet(onClose, confirm);

        await user.type(screen.getByLabelText('Titel (Intern)'), 'Langweiliger Text');
        const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
        expect(backdrop).not.toBeNull();
        await user.click(backdrop);

        await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: 'Verwerfen' }));
        expect(onClose).not.toHaveBeenCalled();
    });

    it('closes an unchanged snippet modal on backdrop click without asking', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderSnippet(onClose, confirm);

        const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
        await user.click(backdrop);

        expect(confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

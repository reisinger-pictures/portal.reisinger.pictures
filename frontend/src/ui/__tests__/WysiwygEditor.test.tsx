import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import WysiwygEditor from '../components/WysiwygEditor';

vi.mock('@tiptap/react', () => ({
    useEditor: vi.fn(),
    useEditorState: vi.fn(),
    EditorContent: () => <div data-testid="editor-content" />,
}));

vi.mock('@tiptap/starter-kit', () => ({
    default: { configure: vi.fn() },
}));

vi.mock('@tiptap/extension-table', () => ({
    Table: { configure: vi.fn() },
}));

vi.mock('@tiptap/extension-table-row', () => ({
    TableRow: {},
}));

vi.mock('@tiptap/extension-table-cell', () => ({
    TableCell: {},
}));

vi.mock('@tiptap/extension-table-header', () => ({
    TableHeader: {},
}));

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

import { useEditor, useEditorState } from '@tiptap/react';
import { usePermissions } from '../../logic/usePermissions';
import useSWR from 'swr';

describe('WysiwygEditor', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        vi.mocked(usePermissions).mockReturnValue({
            isStaff: true,
            isSuperAdmin: true,
            isAdmin: true,
            isPhotographer: false,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: false,
            isPowerUser: false,
            canAccessB2BFeatures: false,
            canAccessProjectsBoard: false,
            canAccessProductionBoard: false,
            showCRM: false,
            showInvoicing: false,
            showPayouts: false,
        });

        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        vi.mocked(useEditor).mockReturnValue({
            chain: () => ({
                focus: () => ({
                    toggleBold: () => ({ run: vi.fn() }),
                    toggleItalic: () => ({ run: vi.fn() }),
                    toggleBulletList: () => ({ run: vi.fn() }),
                    insertContent: () => ({ run: vi.fn(), insertContent: vi.fn() }),
                    deleteRange: () => ({ run: vi.fn() }),
                    clearNodes: () => ({ unsetAllMarks: () => ({ run: vi.fn() }) }),
                    run: vi.fn(),
                }),
            }),
            isActive: vi.fn(() => false),
            getHTML: vi.fn(() => '<p>test content</p>'),
            getAttributes: vi.fn(() => ({})),
            commands: { setContent: vi.fn(), focus: vi.fn() },
            view: { coordsAtPos: vi.fn(() => ({ left: 0, right: 0, top: 0, bottom: 0 })) },
            state: {
                selection: {
                    $from: { pos: 0, parent: { textBetween: vi.fn(() => '') }, parentOffset: 0 },
                    empty: true, from: 0, to: 0,
                },
            },
            on: vi.fn(),
            off: vi.fn(),
            destroy: vi.fn(),
        } as never);

        vi.mocked(useEditorState).mockReturnValue({
            bold: false,
            italic: false,
            underline: false,
            link: false,
            bulletList: false,
            orderedList: false,
            table: false,
            heading: 0,
        });
    });

    it('shows loading spinner when snippets are loading for super admin', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: true,
            mutate: vi.fn(),
        } as never);

        renderWithProviders(<WysiwygEditor value="" onChange={vi.fn()} />);
        const spinner = document.querySelector('.loading.loading-spinner');
        expect(spinner).toBeInTheDocument();
    });

    it('renders editor content when ready', () => {
        renderWithProviders(<WysiwygEditor value="<p>Initial</p>" onChange={vi.fn()} />);
        expect(screen.getByTestId('editor-content')).toBeInTheDocument();
    });

    it('destroys the editor synchronously on unmount', () => {
        const view = renderWithProviders(<WysiwygEditor value="<p>Initial</p>" onChange={vi.fn()} />);
        const editor = vi.mocked(useEditor).mock.results.at(-1)?.value;

        view.unmount();

        expect(editor?.destroy).toHaveBeenCalledOnce();
    });

    it('renders character count footer', () => {
        renderWithProviders(<WysiwygEditor value="<p>test</p>" onChange={vi.fn()} />);
        expect(screen.getByText(/Zeichen \(HTML\)/)).toBeInTheDocument();
    });

    it('renders formatting toolbar buttons', () => {
        renderWithProviders(<WysiwygEditor value="" onChange={vi.fn()} />);
        expect(screen.getByRole('button', { name: 'Fett' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Kursiv' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Unterstrichen' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Aufzählung' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Nummerierte Liste' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Tabelle einfügen' })).toBeInTheDocument();
    });

    it('passes the supplied accessible name to the contenteditable editor', () => {
        renderWithProviders(<WysiwygEditor value="" onChange={vi.fn()} ariaLabel="Nachricht" />);

        const editorOptions = vi.mocked(useEditor).mock.calls.at(-1)?.[0];
        expect(editorOptions?.editorProps?.attributes).toMatchObject({ 'aria-label': 'Nachricht' });
    });

    it('calls onChange when editor content changes', () => {
        const mockOnChange = vi.fn();

        const editorMock = {
            chain: () => ({
                focus: () => ({
                    toggleBold: () => ({ run: vi.fn() }),
                    toggleItalic: () => ({ run: vi.fn() }),
                    toggleBulletList: () => ({ run: vi.fn() }),
                    insertContent: () => ({ run: vi.fn() }),
                    deleteRange: () => ({ run: vi.fn() }),
                    clearNodes: () => ({ unsetAllMarks: () => ({ run: vi.fn() }) }),
                    run: vi.fn(),
                }),
            }),
            isActive: vi.fn(() => false),
            getHTML: vi.fn(() => '<p>updated</p>'),
            commands: { setContent: vi.fn(), focus: vi.fn() },
            view: { coordsAtPos: vi.fn(() => ({ left: 0, right: 0, top: 0, bottom: 0 })) },
            state: {
                selection: {
                    $from: { pos: 0, parent: { textBetween: vi.fn(() => '') }, parentOffset: 0 },
                    empty: true, from: 0, to: 0,
                },
            },
            on: vi.fn(),
            off: vi.fn(),
            destroy: vi.fn(),
        } as never;
        vi.mocked(useEditor).mockReturnValue(editorMock);

        renderWithProviders(<WysiwygEditor value="" onChange={mockOnChange} />);
        expect(screen.getByTestId('editor-content')).toBeInTheDocument();

        const editorOptions = vi.mocked(useEditor).mock.calls.at(-1)?.[0];
        editorOptions?.onUpdate?.({ editor: editorMock } as never);
        expect(mockOnChange).toHaveBeenCalledWith('<p>updated</p>');
    });

    it('renders a resizable scroll container with toolbar and footer as siblings', () => {
        renderWithProviders(<WysiwygEditor value="" onChange={vi.fn()} />);

        const scroll = screen.getByTestId('editor-scroll');
        expect(scroll).toHaveClass('min-h-48', 'max-h-160', 'overflow-y-auto', 'resize-y');

        const headingSelect = screen.getByRole('combobox', { name: 'Überschrift' });
        const charCount = screen.getByText(/Zeichen \(HTML\)/);

        // Toolbar and character-count footer are siblings of the scroll
        // container (same parent wrapper), not descendants of it.
        expect(scroll.parentElement).toBe(headingSelect.parentElement?.parentElement ?? null);
        expect(scroll.parentElement).toBe(charCount.parentElement?.parentElement ?? null);
        expect(scroll.contains(headingSelect)).toBe(false);
        expect(scroll.contains(charCount)).toBe(false);
    });

    it('uses the three-column action grid when the link popover has three buttons (#307/D-134)', () => {
        // `link: true` enables the toolbar button and adds the "Entfernen"
        // action, so the popover has three buttons — the case where plain
        // `form-actions` produced only two columns and left the third alone.
        vi.mocked(useEditorState).mockReturnValue({
            bold: false,
            italic: false,
            underline: false,
            link: true,
            bulletList: false,
            orderedList: false,
            table: false,
            heading: 0,
        });

        renderWithProviders(<WysiwygEditor value="" onChange={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Link einfügen' }));

        const row = screen.getByRole('button', { name: 'Anwenden' }).parentElement as HTMLElement;
        expect(row).toHaveClass('form-actions-3');
        expect(row).not.toHaveClass('form-actions');
        expect(row.querySelectorAll('button')).toHaveLength(3);
        expect(row).toHaveTextContent('Abbrechen');
        expect(row).toHaveTextContent('Entfernen');
        expect(row).toHaveTextContent('Anwenden');
    });
});

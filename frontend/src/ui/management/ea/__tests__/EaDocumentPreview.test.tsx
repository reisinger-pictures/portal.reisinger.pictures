import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEaAssetGroups, useEaDocuments, type EaDocument } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaDocumentsPanel from '../EaDocumentsPanel';
import EaDocumentPreviewDialog from '../EaDocumentPreviewDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaDocuments: vi.fn(),
        useEaAssetGroups: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const baseDocument = (overrides: Partial<EaDocument> = {}): EaDocument => ({
    id: 42,
    year: 2026,
    month: 1,
    receipt_no: 'R-42',
    original_name: 'beleg-2026.pdf',
    mime_type: 'application/pdf',
    size_bytes: 2048,
    status: 'unsigned',
    sha256: 'hash',
    signed_at: null,
    signed_sha256: null,
    signed_storage_path: null,
    signed_size_bytes: null,
    linked_entry_ids: [],
    total_cents: null,
    allocated_cents: 0,
    remaining_cents: null,
    positions: [],
    ocr: null,
    ...overrides,
});

function renderDocuments(documents: EaDocument[]) {
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents}));
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups: []}));
    renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
    return screen.getByTestId(`ea-document-row-${documents[0]!.id}`);
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('EaDocumentsPanel Vorschau (#104)', () => {
    it('öffnet ein PDF in einem Same-Origin-iframe und lässt den Download daneben bestehen', async () => {
        const user = userEvent.setup();
        const row = renderDocuments([baseDocument()]);

        // #232: the download is a clearly named link with an external-link
        // icon; the preview stays a visually distinct dialog button.
        const openLink = within(row).getByRole('link', {name: /^Dokument öffnen:/});
        expect(openLink).toHaveAttribute('href', '/api/management/ea/documents/42/download');
        expect(within(openLink).getByText('Öffnen')).toBeVisible();
        expect(openLink.querySelector('span.iconify.mdi--open-in-new'))
            .toHaveAttribute('aria-hidden', 'true');

        const previewButton = within(row).getByRole('button', {name: /^Vorschau:/});
        expect(previewButton).toBeVisible();
        expect(previewButton.querySelector('span.iconify')).toBeNull();

        await user.click(within(row).getByRole('button', {name: /^Vorschau:/}));

        const dialog = screen.getByRole('dialog', {name: 'Vorschau: beleg-2026.pdf'});
        const frame = within(dialog).getByTitle('Vorschau beleg-2026.pdf');
        expect(frame.tagName).toBe('IFRAME');
        expect(frame).toHaveAttribute('src', '/api/management/ea/documents/42/preview');

        // #176/#293/#468: genau ein Schließen, als Icon-only-✕ in der Ecke.
        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        await user.click(dismissals[0]);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('zeigt Bildbelege als Thumbnail in der Zeile und groß im Dialog', async () => {
        const user = userEvent.setup();
        const row = renderDocuments([baseDocument({
            original_name: 'beleg-2026.png',
            mime_type: 'image/png',
        })]);

        const thumbnail = within(row).getByRole('button', {
            name: 'Vorschau des Belegs beleg-2026.png öffnen',
        });
        expect(thumbnail.querySelector('img')).toHaveAttribute('src', '/api/management/ea/documents/42/preview');

        await user.click(thumbnail);

        const dialog = screen.getByRole('dialog', {name: 'Vorschau: beleg-2026.png'});
        expect(within(dialog).getByRole('img', {name: 'Belegvorschau beleg-2026.png'}))
            .toHaveAttribute('src', '/api/management/ea/documents/42/preview');
        expect(within(dialog).queryByTitle('Vorschau beleg-2026.png')).not.toBeInTheDocument();
    });

    it('öffnet kein neues Browserfenster für die Vorschau', async () => {
        const user = userEvent.setup();
        const open = vi.spyOn(window, 'open').mockImplementation(() => null);
        const row = renderDocuments([baseDocument()]);

        await user.click(within(row).getByRole('button', {name: /^Vorschau:/}));

        expect(open).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', {name: 'Vorschau: beleg-2026.pdf'})).toBeVisible();
        open.mockRestore();
    });
});

describe('geteilter Vorschau-Dialog (#214)', () => {
    it('akzeptiert einen angehängten Beleg ohne mime_type und lädt ihn same-origin', () => {
        // EaAssetDocument liefert nur id/Name/Hash; die Endung entscheidet
        // über Bild vs. PDF, damit beide Panels denselben Dialog nutzen.
        renderWithProviders(
            <EaDocumentPreviewDialog document={{id: 9, original_name: 'scan.png'}} onClose={vi.fn()} />,
        );

        const dialog = screen.getByRole('dialog', {name: 'Vorschau: scan.png'});
        expect(within(dialog).getByRole('img', {name: 'Belegvorschau scan.png'}))
            .toHaveAttribute('src', '/api/management/ea/documents/9/preview');
        expect(within(dialog).queryByTitle('Vorschau scan.png')).not.toBeInTheDocument();
    });
});

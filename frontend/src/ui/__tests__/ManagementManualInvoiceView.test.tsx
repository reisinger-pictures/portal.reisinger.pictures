import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ManagementManualInvoiceView from '../management/ManagementManualInvoiceView';
import { usePermissions } from '../../logic/usePermissions';

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => <div data-testid="error-message">{message}</div>,
}));

vi.mock('../components/WysiwygEditor', () => ({
    default: () => <div data-testid="wysiwyg-editor">Wysiwyg Editor</div>,
}));

vi.mock('../management/components/RecipientFormSection', () => ({
    default: () => <div data-testid="recipient-form-section" />,
}));

vi.mock('../management/components/ManualDocumentHeader', () => ({
    default: () => <div data-testid="manual-document-header" />,
}));

vi.mock('../management/components/ShootingCalculatorModal', () => ({
    default: ({ isOpen }: { isOpen: boolean }) => (
        isOpen ? <div data-testid="calculator-modal" /> : null
    ),
}));

vi.mock('../management/components/invoice/InvoiceItemsTable', () => ({
    default: () => <div data-testid="invoice-items-table" />,
}));

vi.mock('../management/components/invoice/InvoiceDiscountsSection', () => ({
    default: () => <div data-testid="invoice-discounts-section" />,
}));

vi.mock('../management/components/invoice/InvoiceTotalSummary', () => ({
    default: () => <div data-testid="invoice-total-summary" />,
}));

vi.mock('../management/components/invoice/InvoiceDragDropZone', () => ({
    default: () => <div data-testid="invoice-drag-drop-zone" />,
}));

vi.mock('../../logic/useInvoiceDraft', () => ({
    useInvoiceDraft: vi.fn(),
}));

vi.mock('../../logic/usePdfExtraction', () => ({
    OFFER_PDF_ACCEPT: ['application/pdf', '.pdf'],
    OFFER_PDF_MAX_BYTES: 10 * 1024 * 1024,
    usePdfExtraction: vi.fn(() => ({
        isExtracting: false,
        processPdfFile: vi.fn(),
        handleFileUpload: vi.fn(),
    })),
}));

import { useInvoiceDraft } from '../../logic/useInvoiceDraft';
import { usePdfExtraction } from '../../logic/usePdfExtraction';

const baseDraft: ReturnType<typeof useInvoiceDraft> = {
    formData: {
        type: 'invoice', invoice_number: '', date: '', due_date: '', service_date: '', validity: '',
        customer_name: '', customer_company: '', customer_street: '', customer_zip: '', customer_city: '',
        customer_country: '', customer_email: '', customer_uid: '', terms_html: '',
    },
    items: [],
    discounts: [],
    dueDateOption: '30' as const,
    isGenerating: false,
    isOffer: false,
    handleUpdateField: vi.fn(),
    handleOptionChange: vi.fn(),
    handleServiceDateManualChange: vi.fn(),
    handleItemChange: vi.fn(),
    handleDiscountChange: vi.fn(),
    addItem: vi.fn(),
    removeItem: vi.fn(),
    moveItemUp: vi.fn(),
    moveItemDown: vi.fn(),
    addDiscount: vi.fn(),
    removeDiscount: vi.fn(),
    moveDiscountUp: vi.fn(),
    moveDiscountDown: vi.fn(),
    handleAddPackageFromCalculator: vi.fn(),
    handleMultiUpdate: vi.fn(),
    loadExtractedData: vi.fn(),
    handleDownload: vi.fn(e => e.preventDefault()),
    handlePreview: vi.fn(),
    total: 0,
    subtotal: 0,
    hasInvalidItems: false,
    isDirty: false,
    isFormValid: true,
    isDraftReady: true,
    reservedInvoiceNumber: null,
    isInvoiceNumberReserved: false,
    invoiceNumberPreviewFailed: false,
    hasPendingDraft: false,
    restoreSavedDraft: vi.fn(),
    discardSavedDraft: vi.fn(),
};

function renderView(props: { type?: 'invoice' | 'offer' } = {}) {
    return renderWithProviders(
        <MemoryRouter>
            <ManagementManualInvoiceView {...props} />
        </MemoryRouter>,
    );
}

describe('ManagementManualInvoiceView', () => {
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

        vi.mocked(useInvoiceDraft).mockReturnValue(baseDraft);
    });

    it('shows permission denied for non-super-admin users', () => {
        vi.mocked(usePermissions).mockReturnValue({
            isStaff: false,
            isSuperAdmin: false,
            isAdmin: false,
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

        renderView();
        expect(screen.getByTestId('error-message')).toBeInTheDocument();
        expect(screen.getByText('Keine Berechtigung.')).toBeInTheDocument();
        expect(screen.queryByTestId('invoice-items-table')).not.toBeInTheDocument();
    });

    it('renders invoice form with all sections for super admin', () => {
        renderView();
        expect(screen.getByTestId('recipient-form-section')).toBeInTheDocument();
        expect(screen.getByTestId('manual-document-header')).toBeInTheDocument();
        expect(screen.getByTestId('invoice-items-table')).toBeInTheDocument();
        expect(screen.getByTestId('invoice-discounts-section')).toBeInTheDocument();
        expect(screen.getByTestId('invoice-total-summary')).toBeInTheDocument();
        expect(screen.getByTestId('invoice-drag-drop-zone')).toBeInTheDocument();
    });

    it('renders offer text WysiwygEditor when type is offer', () => {
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            isOffer: true,
        });

        renderView({ type: 'offer' });
        expect(screen.getByText('Angebotstext (Einleitung)')).toBeInTheDocument();
        expect(screen.queryByText('Zusatztexte / Sonderkonditionen')).not.toBeInTheDocument();
    });

    it('asks whether to restore or discard a saved draft before showing the form', async () => {
        const user = userEvent.setup();
        const restoreSavedDraft = vi.fn();
        const discardSavedDraft = vi.fn();
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            hasPendingDraft: true,
            restoreSavedDraft,
            discardSavedDraft,
        });

        renderView();

        expect(screen.getByTestId('manual-invoice-saved-draft-prompt')).toBeVisible();
        expect(screen.queryByTestId('invoice-items-table')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', {name: 'Entwurf wiederherstellen'}));
        await user.click(screen.getByRole('button', {name: 'Entwurf verwerfen'}));

        expect(restoreSavedDraft).toHaveBeenCalledTimes(1);
        expect(discardSavedDraft).toHaveBeenCalledTimes(1);
    });

    it('renders additional terms WysiwygEditor when type is invoice', () => {
        renderView({ type: 'invoice' });
        expect(screen.getByText('Zusatztexte / Sonderkonditionen')).toBeInTheDocument();
        expect(screen.queryByText('Angebotstext (Einleitung)')).not.toBeInTheDocument();
    });

    it('shows calculator modal when Paket-Kalkulator button is clicked', async () => {
        const user = userEvent.setup();
        renderView();
        expect(screen.queryByTestId('calculator-modal')).not.toBeInTheDocument();
        await user.click(screen.getByText('Paket-Kalkulator'));
        expect(screen.getByTestId('calculator-modal')).toBeInTheDocument();
    });

    // RE-16: die Vorschau steht neben „PDF Generieren", ist bei gültigem
    // Formular aktiv und ruft nur die Vorschau — kein Absenden des Formulars.
    it('shows the preview button next to generate and calls handlePreview on click (RE-16)', async () => {
        const user = userEvent.setup();
        const handlePreview = vi.fn();
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            handlePreview,
            formData: {
                ...baseDraft.formData,
                invoice_number: 'R-2026-004',
                date: '2026-04-14',
                due_date: 'Zahlbar sofort.',
            },
            items: [{type: 'item', description: 'Leistung A', notes: '', qty: 1, price: 1000}],
        });

        renderView();

        const generateButton = screen.getByText('PDF Generieren').closest('button') as HTMLElement;
        const previewButton = screen.getByText('Vorschau').closest('button') as HTMLElement;
        expect(previewButton).toBeEnabled();
        expect(generateButton.compareDocumentPosition(previewButton)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

        await user.click(previewButton);
        expect(handlePreview).toHaveBeenCalledTimes(1);
    });

    it('disables the preview button with the shared missing-fields hint when blocked (RE-16/RE-11)', async () => {
        const user = userEvent.setup();
        const handlePreview = vi.fn();
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            handlePreview,
            isFormValid: false,
        });

        renderView();

        const hint = screen.getByTestId('manual-invoice-submit-hint');
        const previewButton = screen.getByText('Vorschau').closest('button') as HTMLElement;
        expect(previewButton).toBeDisabled();
        expect(previewButton).toHaveAttribute('aria-describedby', hint.id);

        await user.click(previewButton);
        expect(handlePreview).not.toHaveBeenCalled();
    });

    it('submit button is disabled when form is invalid', () => {
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            isFormValid: false,
        });

        renderView();
        const submitButton = screen.getByText('PDF Generieren');
        expect(submitButton.closest('button')).toBeDisabled();
    });

    // RE-08: während der Extraktion ist der Zustand sichtbar und der
    // Submit gesperrt — kein Generieren mit halb gefülltem Formular.
    it('shows the extracting status and blocks submit while reading the offer (RE-08)', () => {
        vi.mocked(usePdfExtraction).mockReturnValueOnce({
            isExtracting: true,
            processPdfFile: vi.fn(),
            handleFileUpload: vi.fn(),
        });

        renderView();

        expect(screen.getByTestId('manual-invoice-extracting')).toHaveTextContent(/Angebot wird gelesen/);
        const form = document.querySelector('form');
        expect(form!.querySelector('button[type="submit"]')).toBeDisabled();
    });

    // RE-11: der Sperrgrund ist sichtbarer, mit dem Knopf verknüpfter Text.
    it('names the missing fields visibly and links them to the submit button (RE-11)', () => {
        vi.mocked(useInvoiceDraft).mockReturnValueOnce({
            ...baseDraft,
            isFormValid: false,
            items: [{type: 'item', description: '', notes: '', qty: 1, price: 0}],
        });

        renderView();
        const submitButton = screen.getByText('PDF Generieren').closest('button') as HTMLElement;
        const hint = screen.getByTestId('manual-invoice-submit-hint');
        expect(hint).toBeVisible();
        expect(hint).toHaveTextContent(/Belegnummer/);
        expect(hint).toHaveTextContent(/Titel bei allen Leistungen/);
        expect(submitButton).toHaveAttribute('aria-describedby', hint.id);
        expect(submitButton).toBeDisabled();
    });

    it('submit button shows spinner when generating', () => {
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            isGenerating: true,
        });

        renderView();
        const form = document.querySelector('form');
        const submitButton = form!.querySelector('button[type="submit"]');
        expect(submitButton!.querySelector('.loading')).toBeInTheDocument();
        expect(submitButton).toBeDisabled();
    });

    it('renders invoice items table before the Wysiwyg editor (invoice)', () => {
        renderView({ type: 'invoice' });
        const itemsTable = screen.getByTestId('invoice-items-table');
        const wysiwygEditor = screen.getByTestId('wysiwyg-editor');
        expect(itemsTable.compareDocumentPosition(wysiwygEditor)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('renders invoice items table before the Wysiwyg editor (offer)', () => {
        vi.mocked(useInvoiceDraft).mockReturnValue({
            ...baseDraft,
            isOffer: true,
        });

        renderView({ type: 'offer' });
        const itemsTable = screen.getByTestId('invoice-items-table');
        const wysiwygEditor = screen.getByTestId('wysiwyg-editor');
        expect(itemsTable.compareDocumentPosition(wysiwygEditor)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
});

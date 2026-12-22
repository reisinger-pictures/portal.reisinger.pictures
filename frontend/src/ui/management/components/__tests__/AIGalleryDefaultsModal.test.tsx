import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import userEvent from '@testing-library/user-event';
import AIGalleryDefaultsModal from '../AIGalleryDefaultsModal';

vi.mock('../../../../logic/useAI', () => ({
    useAI: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import { useAI } from '../../../../logic/useAI';
import { useUI } from '../../../components/UIContext';

function setupMocks(overrides: Record<string, unknown> = {}) {
    const mockGenerateMetadataFromText = vi.fn();
    const showToast = vi.fn();

    vi.mocked(useAI).mockReturnValue({
        isAvailable: true,
        mode: 'server',
        modelId: 'gpt-4o',
        generateMetadata: vi.fn(),
        generateMetadataFromText: mockGenerateMetadataFromText,
        updateBaseUrl: vi.fn(),
        ...overrides,
    });

    vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });

    return { mockGenerateMetadataFromText, showToast };
}

describe('AIGalleryDefaultsModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders modal with textarea and KI generieren button', () => {
        setupMocks();
        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={vi.fn()} />);

        expect(screen.getByText(/KI-Vorschlag für Vorgaben/)).toBeInTheDocument();
        expect(screen.getByText(/KI generieren/)).toBeInTheDocument();
        expect(screen.getByPlaceholderText(/z\.B\. Hochzeitsreportage/i)).toBeInTheDocument();
    });

    it('button disabled when textarea empty', () => {
        setupMocks();
        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={vi.fn()} />);

        expect(screen.getByText(/KI generieren/)).toBeDisabled();
    });

    it('click KI generieren → spinner → mock returns → preview visible', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadataFromText } = setupMocks();
        mockGenerateMetadataFromText.mockResolvedValue({
            title: 'AI Title',
            description: 'AI Description',
            keywords: 'kw1, kw2',
            location: 'Vienna',
            detected_city: 'Vienna',
        });

        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={vi.fn()} />);

        const textarea = screen.getByPlaceholderText(/z\.B\. Hochzeitsreportage/i);
        await user.type(textarea, 'Wedding in Vienna');

        const generateButton = screen.getByText(/KI generieren/);
        await user.click(generateButton);

        await vi.waitFor(() => {
            expect(screen.getByText(/AI Title/)).toBeInTheDocument();
        });
        expect(mockGenerateMetadataFromText).toHaveBeenCalledWith('Wedding in Vienna');
    });

    it('preview shows title, description, keywords, location from mock', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadataFromText } = setupMocks();
        mockGenerateMetadataFromText.mockResolvedValue({
            title: 'Preview Title',
            description: 'Preview Description',
            keywords: 'prev, kw',
            location: 'Berlin',
            detected_city: 'Berlin',
        });

        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={vi.fn()} />);

        const textarea = screen.getByPlaceholderText(/z\.B\. Hochzeitsreportage/i);
        await user.type(textarea, 'Test');
        await user.click(screen.getByText(/KI generieren/));

        await vi.waitFor(() => {
            expect(screen.getByText('Preview Title')).toBeInTheDocument();
            expect(screen.getByText('Preview Description')).toBeInTheDocument();
            expect(screen.getByText('prev, kw')).toBeInTheDocument();
            expect(screen.getByText('Berlin')).toBeInTheDocument();
        });
        expect(screen.getByText('Preview Title').parentElement).toHaveTextContent('Titel: Preview Title');
        expect(screen.getByText('Berlin').parentElement).toHaveTextContent('Ort: Berlin');
        expect(screen.getByRole('button', { name: 'Vorschlag übernehmen' })).toBeEnabled();
    });

    it('click Vorschlag übernehmen calls onApply with correct data', async () => {
        const user = userEvent.setup();
        const onApply = vi.fn();
        const { mockGenerateMetadataFromText } = setupMocks();
        mockGenerateMetadataFromText.mockResolvedValue({
            title: 'Apply Title',
            description: 'Apply Desc',
            keywords: 'apply, kw',
            location: 'Munich',
            detected_city: 'Munich',
        });

        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={onApply} />);

        const textarea = screen.getByPlaceholderText(/z\.B\. Hochzeitsreportage/i);
        await user.type(textarea, 'Test');
        await user.click(screen.getByText(/KI generieren/));

        await vi.waitFor(() => {
            expect(screen.getByText('Vorschlag übernehmen')).toBeInTheDocument();
        });

        await user.click(screen.getByText('Vorschlag übernehmen'));

        expect(onApply).toHaveBeenCalledWith({
            title: 'Apply Title',
            description: 'Apply Desc',
            keywords: 'apply, kw',
            location: 'Munich',
            city: 'Munich',
        });
    });

    it('button disabled when !isAvailable', () => {
        setupMocks({ isAvailable: false });

        renderWithProviders(<AIGalleryDefaultsModal isOpen={true} onClose={vi.fn()} onApply={vi.fn()} />);

        expect(screen.getByText(/KI generieren/)).toBeDisabled();
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiDownload } from '../../../api';
import { renderWithProviders } from '../../../test-setup';
import { EaMonthPdfButton } from '../ManagementEaView';

const {showToast} = vi.hoisted(() => ({showToast: vi.fn()}));

vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../components/UIContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../components/UIContext')>();
    return {
        ...actual,
        useUI: () => ({
            showToast,
            confirm: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }),
    };
});

function stubObjectUrl() {
    const createObjectURL = vi.fn(() => 'blob:month-pdf');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
    return {createObjectURL, revokeObjectURL};
}

function renderButton() {
    renderWithProviders(<EaMonthPdfButton year={2026} month={5}/>);
    return screen.getByRole('button', {name: 'PDF herunterladen'});
}

describe('EaMonthPdfButton completeness feedback (#271/#274)', () => {
    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        showToast.mockClear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('explains the completeness gate before the first click and stays clickable', () => {
        renderButton();

        const button = screen.getByRole('button', {name: 'PDF herunterladen'});
        expect(button).toBeEnabled();
        expect(button).toHaveAttribute('title', 'Der Monatsbericht benötigt eine vollständige Beleglage.');
        expect(screen.getByText('Der Monatsbericht benötigt eine vollständige Beleglage.')).toBeVisible();
    });

    it('shows every receipt number delivered in a 422, wrapped and untruncated', async () => {
        vi.mocked(apiDownload).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage'),
            {
                status: 422,
                info: {
                    message: 'Der Monatsbericht ist unvollständig.',
                    missing_receipts: ['2026-A2', 'N-2026-001', 'N-2026-002'],
                    count: 3,
                },
            },
        ));

        await userEvent.click(renderButton());

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Der Monatsbericht ist unvollständig.');
        expect(alert).toHaveTextContent('Fehlende Belege: 2026-A2, N-2026-001, N-2026-002');
        const numbers = alert.textContent ?? '';
        for (const receipt of ['2026-A2', 'N-2026-001', 'N-2026-002']) {
            expect(numbers).toContain(receipt);
        }
        const list = screen.getByText(/Fehlende Belege: 2026-A2/);
        expect(list).toHaveClass('break-words');
        expect(list).not.toHaveClass('truncate');
        expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/pdf/month?year=2026&month=5');
        expect(showToast).not.toHaveBeenCalled();
    });

    it('keeps the count form when the 422 carries only a count', async () => {
        vi.mocked(apiDownload).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage'),
            {
                status: 422,
                info: {message: 'Der Monatsbericht ist unvollständig.', count: 2},
            },
        ));

        await userEvent.click(renderButton());

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Fehlende Belege: 2');
    });

    it('keeps the German fallback for an error without a JSON body', async () => {
        vi.mocked(apiDownload).mockRejectedValue('boom');

        await userEvent.click(renderButton());

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(
            'Der Monatsbericht konnte nicht heruntergeladen werden. Bitte erneut versuchen.',
        );
        expect(alert).not.toHaveTextContent('Fehlende Belege');
    });

    it('shows a success toast and still downloads the blob', async () => {
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: 'Monatsbericht-2026-5.pdf'});
        const {createObjectURL, revokeObjectURL} = stubObjectUrl();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        await userEvent.click(renderButton());

        await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', 'Monatsbericht heruntergeladen.'));
        expect(createObjectURL).toHaveBeenCalledWith(blob);
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:month-pdf');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

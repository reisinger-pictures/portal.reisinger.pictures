import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaSignature,
    useEaDocuments,
    useEaSignatures,
    type EaSignature,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaSignaturePanel from '../EaSignaturePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        createEaSignature: vi.fn(),
        useEaSignatures: vi.fn(),
        useEaDocuments: vi.fn(),
    };
});

function swrResult<R>(data: unknown, mutate: () => void = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

const signature = (overrides: Partial<EaSignature> = {}): EaSignature => ({
    id: 7,
    year: 2026,
    month: 5,
    ea_document_id: null,
    provider: 'signaturdienst',
    status: 'signed',
    signed_at: '2026-05-31T10:00:00+02:00',
    note: null,
    ...overrides,
});

function renderPanel(mutate: () => void, signatures: EaSignature[] = [signature()]) {
    vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>(
        {signatures},
        mutate,
    ));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    return renderWithProviders(<EaSignaturePanel year={2026} month={5}/>);
}

describe('EaSignaturePanel (#91)', () => {
    beforeEach(() => {
        vi.mocked(createEaSignature).mockReset();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature(), is_test: false});
    });

    it('bleibt eine Übersicht ohne eingebettete Eingabemaske', () => {
        renderPanel(vi.fn());

        expect(screen.getByRole('heading', {name: 'Signatur', level: 2})).toBeVisible();
        expect(screen.getByText('signaturdienst')).toBeVisible();
        expect(screen.queryByLabelText(/Anbieter/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /Signatur speichern/})).not.toBeInTheDocument();
    });

    it('zeigt deutsche Statuswerte und ein formatiertes Signierdatum statt Rohwerten', () => {
        renderPanel(vi.fn(), [
            signature(),
            signature({id: 8, month: 6, provider: 'eID-Partner', status: 'pending', signed_at: null}),
            signature({id: 9, month: 7, status: 'legacy', signed_at: null}),
        ]);

        expect(screen.getByText('vorhanden')).toBeVisible();
        expect(screen.getByText('31.05.2026')).toBeVisible();
        expect(screen.getByText('ausstehend')).toBeVisible();
        expect(screen.getByText('unbekannt')).toBeVisible();
        expect(screen.queryByText('signed')).not.toBeInTheDocument();
        expect(screen.queryByText('2026-05-31T10:00:00+02:00')).not.toBeInTheDocument();
    });

    it('öffnet den Dialog über die Schaltfläche und schließt ihn mit Abbrechen sowie Escape', async () => {
        const user = userEvent.setup();
        renderPanel(vi.fn());

        await user.click(screen.getByTestId('ea-signature-open'));
        expect(screen.getByTestId('ea-signature-dialog')).toBeVisible();
        expect(screen.getByText(/Signatur für Mai 2026 erfassen/)).toBeVisible();

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));
        expect(screen.queryByTestId('ea-signature-dialog')).not.toBeInTheDocument();

        await user.click(screen.getByTestId('ea-signature-open'));
        expect(screen.getByTestId('ea-signature-dialog')).toBeVisible();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByTestId('ea-signature-dialog')).not.toBeInTheDocument());
    });

    it('lädt die Liste nach erfolgreichem Erfassen neu und schließt den Dialog', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn();
        renderPanel(mutate);

        await user.click(screen.getByTestId('ea-signature-open'));
        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(createEaSignature).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 5,
            provider: 'signaturdienst',
            status: 'signed',
        })));
        expect(mutate).toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByTestId('ea-signature-dialog')).not.toBeInTheDocument());
    });
});

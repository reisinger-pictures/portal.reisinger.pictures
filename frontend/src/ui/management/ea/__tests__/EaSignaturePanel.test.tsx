import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaSignature,
    prepareEaClosing,
    useEaDocuments,
    useEaSignatures,
    type EaClosingPreparationResponse,
    type EaSignature,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaSignaturePanel from '../EaSignaturePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        createEaSignature: vi.fn(),
        // #392-F3: die Vorbereitung läuft vor Signatur und Sammellauf.
        prepareEaClosing: vi.fn(),
        useEaSignatures: vi.fn(),
        useEaDocuments: vi.fn(),
    };
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
    year: 2026,
    month: null,
};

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
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    it('bleibt eine Übersicht ohne eingebettete Eingabemaske', () => {
        renderPanel(vi.fn());

        expect(screen.getByRole('heading', {name: 'Signatur', level: 2})).toBeVisible();
        expect(screen.getByText('Signaturdienst')).toBeVisible();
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

    // MS-14: Monatsname und deutsches Anbieter-Label statt Monatszahl/Rohcode.
    it('zeigt Monatsnamen und deutsche Anbieter-Labels statt Rohwerten', () => {
        renderPanel(vi.fn(), [
            signature(),
            signature({id: 8, month: 6, provider: 'test-signaturdienst', status: 'pending', signed_at: null}),
            signature({id: 9, month: 7, provider: 'eID-Partner', status: 'pending', signed_at: null}),
        ]);

        expect(screen.getByText('Mai')).toBeVisible();
        expect(screen.getByText('Juni')).toBeVisible();
        expect(screen.getByText('Juli')).toBeVisible();
        expect(screen.getByText('Signaturdienst')).toBeVisible();
        expect(screen.getByText('Test-Signaturdienst')).toBeVisible();
        // Unbekannte Anbieter behalten ihren Namen; Rohcodes erscheinen nicht.
        expect(screen.getByText('eID-Partner')).toBeVisible();
        expect(screen.queryByText('signaturdienst')).not.toBeInTheDocument();
        expect(screen.queryByText('test-signaturdienst')).not.toBeInTheDocument();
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

// MS-20: Lade- und Fehlerzweige sind mit Retry-Verdrahtung gepinnt.
describe('EaSignaturePanel Lade- und Fehlerzustand (MS-20)', () => {
    it('zeigt den Ladezustand mit deutschem Text', () => {
        vi.mocked(useEaSignatures).mockReturnValue({
            data: undefined, error: undefined, isLoading: true, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaSignatures>);
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));

        renderWithProviders(<EaSignaturePanel year={2026} month={5}/>);

        expect(screen.getByRole('status')).toHaveTextContent('Signaturen werden geladen …');
    });

    it('zeigt den Fehlerzustand und ruft den Retry beim Klick (MS-20)', async () => {
        const mutate = vi.fn();
        vi.mocked(useEaSignatures).mockReturnValue({
            data: undefined, error: new Error('offline'), isLoading: false, mutate,
        } as unknown as ReturnType<typeof useEaSignatures>);
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));

        renderWithProviders(<EaSignaturePanel year={2026} month={5}/>);

        expect(screen.getByRole('alert')).toHaveTextContent('Signaturen nicht verfügbar');
        await userEvent.click(screen.getByRole('button', {name: 'Erneut laden'}));
        expect(mutate).toHaveBeenCalledTimes(1);
    });
});

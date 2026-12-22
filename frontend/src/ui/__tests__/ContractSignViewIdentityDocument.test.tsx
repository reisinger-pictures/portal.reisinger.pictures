import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../test-setup';
import ContractSignView from '../ContractSignView';
import {fetchSignContract, submitSign, type SignContractResponse} from '../../logic/useContractJoin';
import {uploadIdentityDocument} from '../../logic/contractIdentityUpload';
import {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_IMAGE_MIME_TYPES,
} from '../../logic/identityDocumentRules';

vi.mock('react-router-dom', () => ({
    useParams: () => ({token: 'identity-token'}),
    useNavigate: () => vi.fn(),
}));
vi.mock('../../logic/useContractJoin', () => ({
    fetchSignContract: vi.fn(),
    submitSign: vi.fn(),
    sendPageExit: vi.fn(),
}));
vi.mock('../../logic/contractIdentityUpload', async importOriginal => {
    const actual = await importOriginal<typeof import('../../logic/contractIdentityUpload')>();
    return {...actual, uploadIdentityDocument: vi.fn()};
});
vi.mock('../../logic/useContractHeartbeat', () => ({useContractHeartbeat: vi.fn()}));
vi.mock('../components/PublicPageLayout', () => ({
    default: ({children}: {children: React.ReactNode}) => <div data-testid="page-layout">{children}</div>,
}));
vi.mock('../components/ErrorMessage', () => ({
    default: ({message}: {message: string}) => <div data-testid="error-message">{message}</div>,
}));

const baseData: SignContractResponse = {
    contract: {
        id: 'contract-1',
        terms_html: '<p>Vertrag</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        available_roles: ['Model'],
        content_version: 3,
    },
    signer: {
        id: 'signer-1',
        name: 'Anna Test',
        email: 'anna@example.com',
        roles: ['Model'],
        status: 'joined',
    },
};

const verifiedDocument = {
    id: 1,
    status: 'verified' as const,
    checked_at: '2026-12-08T12:00:00+00:00',
    name_matches: true,
    birthdate_valid: true,
    age_ok: true,
};

function mockFlag(required: boolean) {
    vi.mocked(fetchSignContract).mockResolvedValueOnce({
        ...baseData,
        contract: {...baseData.contract, identity_document_required: required},
    });
}

describe('ContractSignView identity document gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses German labels for the file picker, never the browser default text', async () => {
        mockFlag(true);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        expect(screen.getByText('Datei auswählen')).toBeInTheDocument();
        expect(screen.getByLabelText('Ausweisdokument (PNG, JPEG, WebP oder PDF, maximal 10 MB)'))
            .toHaveAttribute('accept', IDENTITY_DOCUMENT_ACCEPT.join(','));
        expect(screen.getByLabelText('Mit Kamera fotografieren'))
            .toHaveAttribute('accept', IDENTITY_DOCUMENT_IMAGE_MIME_TYPES.join(','));
        expect(screen.getByText('Keine Datei ausgewählt')).toBeInTheDocument();
        expect(screen.queryByText(/Choose File/)).not.toBeInTheDocument();
        expect(screen.queryByText(/No file chosen/)).not.toBeInTheDocument();
    });

    it('shows no upload step and keeps signing unchanged when the flag is off', async () => {
        const user = userEvent.setup();
        mockFlag(false);
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'Vertrag erfolgreich unterschrieben'});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByText('Anna Test')).toBeInTheDocument();
        expect(screen.queryByTestId('identity-upload')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-identity-required-explainer')).not.toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        const signButton = screen.getByRole('button', {name: /Verbindlich unterschreiben/});
        expect(signButton).toBeEnabled();
        await user.click(signButton);
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('identity-token', 3, false, false));
    });

    it('blocks signing until the document is verified and explains the identity requirement (VT-02)', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        vi.mocked(uploadIdentityDocument).mockResolvedValueOnce({document: verifiedDocument});
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'Vertrag erfolgreich unterschrieben'});

        renderWithProviders(<ContractSignView />);

        const explainer = await screen.findByTestId('contract-identity-required-explainer');
        expect(explainer).toHaveAttribute('role', 'status');
        expect(explainer).toHaveTextContent('musst du dich mit einem gültigen Ausweisdokument ausweisen und mindestens 18 Jahre alt sein');
        expect(explainer).toHaveTextContent('Name auf dem Ausweis mit deinem Namen als Unterzeichner übereinstimmt');
        expect(explainer).toHaveTextContent('ersetzt keine manuelle Kontrolle durch das Studio');
        expect(explainer).toHaveTextContent('Ein abgelehntes Dokument wird nicht gespeichert.');
        expect(explainer).toHaveTextContent('verschlüsselt und privat gespeichert');
        expect(explainer).toHaveTextContent('nur von berechtigten Studio-Mitarbeitenden eingesehen werden');
        expect(explainer).toHaveTextContent('Ohne geprüften Ausweis kannst du nicht unterschreiben');
        expect(explainer).toHaveTextContent('24 Stunden gültig');
        expect(explainer).toHaveTextContent('Wenn die Prüfung fehlschlägt, korrigiere das Foto');
        expect(screen.getByText('Die automatische Prüfung ersetzt keine manuelle Kontrolle durch das Studio.')).toBeInTheDocument();
        expect(screen.queryByText(/OCR ist keine rechtsbindliche Altersprüfung/)).not.toBeInTheDocument();
        expect(screen.getByTestId('identity-upload')).toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        const signButton = screen.getByRole('button', {name: /Verbindlich unterschreiben/});
        expect(signButton).toBeDisabled();

        await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['png'], 'ausweis.png', {type: 'image/png'}));
        await user.click(screen.getByRole('button', {name: 'Ausweis prüfen'}));

        expect(await screen.findByTestId('identity-verified')).toBeInTheDocument();
        expect(screen.getByText('✓ Name stimmt mit dem Unterzeichner überein.')).toBeInTheDocument();
        expect(screen.getByText('✓ Geburtsdatum erkannt.')).toBeInTheDocument();
        expect(screen.getByText('✓ Alter geprüft.')).toBeInTheDocument();
        expect(signButton).toBeEnabled();
        await user.click(signButton);
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('identity-token', 3, false, false));
    });

    it('allows signing when a stored document will be checked again on sign (#351)', async () => {
        const user = userEvent.setup();
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {
                ...baseData.contract,
                identity_document_required: true,
                identity_document_on_file: true,
            },
        });
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'Vertrag erfolgreich unterschrieben'});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByText(/Ein hinterlegtes Ausweisdokument wird bei der Unterschrift erneut geprüft/)).toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        const signButton = screen.getByRole('button', {name: /Verbindlich unterschreiben/});
        expect(signButton).toBeEnabled();

        await user.click(signButton);
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('identity-token', 3, false, false));
    });

    it('shows the German reason for a rejection and keeps signing disabled', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        const rejection = Object.assign(new Error('Serverfehler'), {
            info: {reason: 'name_mismatch'},
        });
        vi.mocked(uploadIdentityDocument).mockRejectedValueOnce(rejection);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['png'], 'ausweis.png', {type: 'image/png'}));
        await user.click(screen.getByRole('button', {name: 'Ausweis prüfen'}));

        expect(await screen.findByTestId('identity-rejection')).toHaveTextContent('Der Name auf dem Ausweis entspricht nicht dem Unterzeichner.');
        expect(screen.queryByTestId('identity-verified')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: /Verbindlich unterschreiben/})).toBeDisabled();
        expect(submitSign).not.toHaveBeenCalled();
    });

    it('disables signing again when a new file replaces the verified one', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        vi.mocked(uploadIdentityDocument).mockResolvedValueOnce({document: verifiedDocument});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['png'], 'ausweis.png', {type: 'image/png'}));
        await user.click(screen.getByRole('button', {name: 'Ausweis prüfen'}));

        const signButton = screen.getByRole('button', {name: /Verbindlich unterschreiben/});
        expect(await screen.findByTestId('identity-verified')).toBeInTheDocument();
        expect(signButton).toBeEnabled();

        // A second, not yet checked file must withdraw the verification: the
        // server would refuse, and the button may not pretend otherwise.
        await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['png2'], 'ausweis-neu.png', {type: 'image/png'}));

        expect(screen.queryByTestId('identity-verified')).not.toBeInTheDocument();
        expect(signButton).toBeDisabled();
        expect(screen.getByText('Bitte zuerst ein gültiges Ausweisdokument hochladen.')).toBeInTheDocument();
    });

    it('shows the German re-sign hint with the deadline when a round is open', async () => {
        const deadline = '2026-12-10T10:00:00+00:00';
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {
                ...baseData.contract,
                identity_document_required: true,
                resign_deadline_at: deadline,
            },
            signer: {...baseData.signer, resign_required: true},
        });

        renderWithProviders(<ContractSignView />);

        const hint = await screen.findByTestId('resign-deadline-hint');
        // VT-11: the public flow addresses the signer uniformly with "Du".
        expect(hint).toHaveTextContent('Dein Ausweis wurde für ungültig erklärt. Bitte lade einen neuen Ausweis hoch und unterschreibe erneut bis');
        expect(hint).not.toHaveTextContent('laden Sie');
        expect(hint).toHaveTextContent(new Date(deadline).toLocaleString('de-DE'));
        expect(screen.getByTestId('identity-upload')).toBeInTheDocument();
    });

    it('shows the content-change hint without asking for a new identity document', async () => {
        const deadline = '2026-12-10T10:00:00+00:00';
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {
                ...baseData.contract,
                resign_deadline_at: deadline,
            },
            signer: {...baseData.signer, resign_required: true, resign_reason: 'content'},
        });

        renderWithProviders(<ContractSignView />);

        const hint = await screen.findByTestId('resign-deadline-hint');
        expect(hint).toHaveTextContent('Der Vertrag wurde geändert. Bitte prüfe den aktuellen Vertragsinhalt und unterschreibe erneut bis');
        expect(hint).not.toHaveTextContent('Ausweis');
        expect(hint).toHaveTextContent(new Date(deadline).toLocaleString('de-DE'));
    });

    it('does not show the re-sign hint to an unaffected signer', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {
                ...baseData.contract,
                identity_document_required: true,
                resign_deadline_at: '2026-12-10T10:00:00+00:00',
            },
            signer: {...baseData.signer, resign_required: false},
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        expect(screen.queryByTestId('resign-deadline-hint')).not.toBeInTheDocument();
    });

    it('does not show the re-sign hint for a legacy payload without resign_required', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {
                ...baseData.contract,
                identity_document_required: true,
                resign_deadline_at: '2026-12-10T10:00:00+00:00',
            },
            signer: {...baseData.signer},
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        expect(screen.queryByTestId('resign-deadline-hint')).not.toBeInTheDocument();
    });

    it('rejects an oversized file on selection, before preview and any API call (VT-14)', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        const largeFile = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'ausweis.png', {type: 'image/png'});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), largeFile);

        // Feedback appears on selection — no click on "Ausweis prüfen" needed —
        // and the check button stays disabled so no upload can be started.
        expect(await screen.findByTestId('identity-rejection')).toHaveTextContent('Die Ausweisdatei darf höchstens 10 MB groß sein.');
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toBeDisabled();
        expect(screen.queryByTestId('identity-file-ready')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-identity-preview')).not.toBeInTheDocument();
        // The choice stays visible so it can be corrected/replaced.
        expect(screen.getByText('ausweis.png')).toBeInTheDocument();
        expect(uploadIdentityDocument).not.toHaveBeenCalled();
    });
});

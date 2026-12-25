import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../test-setup';
import ContractSignView from '../ContractSignView';
import {fetchSignContract, submitSign, type SignContractResponse} from '../../logic/useContractJoin';
import {uploadIdentityDocument} from '../../logic/contractIdentityUpload';
import {prepareIdentityDocumentFile, type PreparedIdentityDocumentFile} from '../../logic/identityDocumentCompression';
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
vi.mock('../../logic/identityDocumentCompression', async importOriginal => {
    const actual = await importOriginal<typeof import('../../logic/identityDocumentCompression')>();
    return {...actual, prepareIdentityDocumentFile: vi.fn(actual.prepareIdentityDocumentFile)};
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
        // jsdom has no canvas encoder; the compression module's own tests cover
        // the real implementation, so pin the fallback path here.
        vi.mocked(prepareIdentityDocumentFile).mockResolvedValueOnce({
            file: largeFile, compressed: false, originalBytes: largeFile.size,
        });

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

    it('compresses an oversized image, shows the German notice and uploads the reduced file', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        const original = new File([new Uint8Array(11 * 1024 * 1024)], 'grosser-ausweis.png', {type: 'image/png'});
        // A small reduced fixture keeps the jsdom data: URL preview cheap;
        // the compression module's own tests cover real canvas re-encoding.
        const compressed = new File([new Uint8Array(Math.round(0.18 * 1024 * 1024))], 'grosser-ausweis.jpg', {type: 'image/jpeg'});
        vi.mocked(prepareIdentityDocumentFile).mockResolvedValueOnce({
            file: compressed, compressed: true, originalBytes: original.size,
        });
        vi.mocked(uploadIdentityDocument).mockResolvedValueOnce({document: verifiedDocument});
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'Vertrag erfolgreich unterschrieben'});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), original);

        const notice = await screen.findByTestId('identity-compressed');
        expect(notice).toHaveTextContent('Das Bild wurde für den Upload verkleinert (11,0 MB → 0,2 MB).');
        expect(notice).toHaveAttribute('role', 'status');
        expect(notice).toHaveClass('text-sm', 'text-base-content', 'mt-1');
        expect(notice).not.toHaveClass('text-info-content');
        expect(screen.getByTestId('identity-file-ready')).toHaveTextContent('Datei bereit zur Prüfung (0,2 MB, höchstens 10 MB).');
        expect(await screen.findByTestId('contract-identity-preview-image')).toBeInTheDocument();
        // Once as the selected-file label and once in the preview caption.
        expect(screen.getAllByText('grosser-ausweis.jpg')).toHaveLength(2);
        expect(screen.queryByText('grosser-ausweis.png')).not.toBeInTheDocument();
        expect(screen.queryByTestId('identity-rejection')).not.toBeInTheDocument();
        expect(screen.getByTestId('contract-identity-preview')).toHaveTextContent('grosser-ausweis.jpg');
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toBeEnabled();

        await user.click(screen.getByRole('button', {name: 'Ausweis prüfen'}));

        expect(await screen.findByTestId('identity-verified')).toBeInTheDocument();
        expect(uploadIdentityDocument).toHaveBeenCalledWith('identity-token', compressed);
        expect(screen.queryByTestId('identity-compressed')).not.toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        await user.click(screen.getByRole('button', {name: /Verbindlich unterschreiben/}));
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('identity-token', 3, false, false));
    });

    it('shows the max-size error when compression of an oversized image fails', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        const original = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'grosser-ausweis.png', {type: 'image/png'});
        vi.mocked(prepareIdentityDocumentFile).mockResolvedValueOnce({
            file: original, compressed: false, originalBytes: original.size,
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), original);

        expect(await screen.findByTestId('identity-rejection'))
            .toHaveTextContent('Die Ausweisdatei darf höchstens 10 MB groß sein.');
        expect(screen.queryByTestId('identity-compressed')).not.toBeInTheDocument();
        expect(screen.queryByTestId('identity-file-ready')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-identity-preview')).not.toBeInTheDocument();
        expect(screen.getByText('grosser-ausweis.png')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toBeDisabled();
        expect(uploadIdentityDocument).not.toHaveBeenCalled();
    });

    it('ignores a stale compression result when a newer file is selected', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        let resolveStale: ((value: PreparedIdentityDocumentFile) => void) | undefined;
        const staleCompression = new Promise<PreparedIdentityDocumentFile>(resolve => {
            resolveStale = resolve;
        });
        const oldFile = new File([new Uint8Array(11 * 1024 * 1024)], 'alt.png', {type: 'image/png'});
        let staleSignal: AbortSignal | undefined;
        vi.mocked(prepareIdentityDocumentFile).mockImplementationOnce((_file, _maxBytes, options) => {
            staleSignal = options?.signal;
            return staleCompression;
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), oldFile);
        await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['png'], 'neu.png', {type: 'image/png'}));
        expect(staleSignal?.aborted).toBe(true);
        expect(await screen.findByTestId('contract-identity-preview-image'))
            .toHaveAttribute('src', 'data:image/png;base64,cG5n');

        resolveStale?.({
            file: new File(['jpg'], 'alt.jpg', {type: 'image/jpeg'}),
            compressed: true,
            originalBytes: oldFile.size,
        });
        await waitFor(() => expect(prepareIdentityDocumentFile).toHaveBeenCalledTimes(2));

        expect(screen.queryByText('alt.jpg')).not.toBeInTheDocument();
        expect(screen.getAllByText('neu.png')).toHaveLength(2);
        expect(screen.queryByTestId('identity-compressed')).not.toBeInTheDocument();
    });

    it('aborts an in-flight preview read when a newer file is selected', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        interface HeldReader {
            onload: (() => void) | null;
            onerror: (() => void) | null;
            onabort: (() => void) | null;
            result: string | null;
            abort: ReturnType<typeof vi.fn>;
            complete: () => void;
        }
        const held: HeldReader[] = [];
        vi.stubGlobal('FileReader', class {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            onabort: (() => void) | null = null;
            result: string | null = null;
            abort = vi.fn(() => {
                this.onabort?.();
            });
            readAsDataURL(blob: Blob): void {
                const reader = this as unknown as HeldReader;
                reader.complete = () => {
                    this.result = `data:${blob.type};base64,ZGF0ZW4=`;
                    this.onload?.();
                };
                held.push(reader);
            }
        });

        try {
            renderWithProviders(<ContractSignView />);
            expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
            await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['alt'], 'alt.png', {type: 'image/png'}));
            await waitFor(() => expect(held).toHaveLength(1));

            await user.upload(screen.getByLabelText(/Ausweisdokument/), new File(['neu'], 'neu.png', {type: 'image/png'}));
            await waitFor(() => expect(held).toHaveLength(2));
            expect(held[0].abort).toHaveBeenCalledTimes(1);

            held[0].complete();
            held[1].complete();
            expect(await screen.findByTestId('contract-identity-preview-image'))
                .toHaveAttribute('src', 'data:image/png;base64,ZGF0ZW4=');
            expect(screen.getAllByText('neu.png')).toHaveLength(2);
            expect(screen.queryByText('alt.png')).not.toBeInTheDocument();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('aborts an in-flight compression on unmount and ignores its late result', async () => {
        const user = userEvent.setup();
        mockFlag(true);
        let resolveCompression: ((value: PreparedIdentityDocumentFile) => void) | undefined;
        let signal: AbortSignal | undefined;
        const pending = new Promise<PreparedIdentityDocumentFile>(resolve => {
            resolveCompression = resolve;
        });
        vi.mocked(prepareIdentityDocumentFile).mockImplementationOnce((_file, _maxBytes, options) => {
            signal = options?.signal;
            return pending;
        });
        const file = new File([new Uint8Array(11 * 1024 * 1024)], 'grosser-ausweis.png', {type: 'image/png'});

        const {unmount} = renderWithProviders(<ContractSignView />);
        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        await user.upload(screen.getByLabelText(/Ausweisdokument/), file);
        expect(prepareIdentityDocumentFile).toHaveBeenCalledTimes(1);
        expect(signal?.aborted).toBe(false);

        unmount();
        expect(signal?.aborted).toBe(true);

        resolveCompression?.({
            file: new File(['jpg'], 'grosser-ausweis.jpg', {type: 'image/jpeg'}),
            compressed: true,
            originalBytes: file.size,
        });
        await pending;
        expect(uploadIdentityDocument).not.toHaveBeenCalled();
    });

    it('keeps the info alert text and privacy link on the alert content colour', async () => {
        mockFlag(true);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('identity-upload')).toBeInTheDocument();
        const alert = screen.getByText(/Mit deiner Unterschrift bestätigst du/).closest('.alert');
        expect(alert).not.toBeNull();
        const alertElement = alert as HTMLElement;
        expect(alertElement).toHaveClass('alert', 'alert-info', 'text-info-content');
        const link = within(alertElement).getByRole('link', {name: 'Datenschutzerklärung'});
        expect(link).toHaveClass('link', 'underline', 'font-semibold', 'text-current');
        expect(link).not.toHaveClass('link-primary');
        expect(link).toHaveAttribute('href', '/privacy');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
});

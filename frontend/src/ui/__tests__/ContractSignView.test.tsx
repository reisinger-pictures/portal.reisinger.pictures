import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import ContractSignView from '../ContractSignView';
import { fetchSignContract, saveSignPartyData, sendPageExit, submitSign, type SignContractResponse } from '../../logic/useContractJoin';
import { useContractHeartbeat } from '../../logic/useContractHeartbeat';

// DOMPurify needs a real DOM; the jsdom environment is set globally via vitest config.

// --------------------------------------------------------------------------
// Mocks
// --------------------------------------------------------------------------

const routerState = vi.hoisted(() => ({
    token: 'test-token-123',
    navigate: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
    apiDownload: vi.fn(),
}));

vi.mock('../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api')>();
    return {...actual, apiDownload: apiMocks.apiDownload};
});

vi.mock('react-router-dom', () => ({
    useParams: () => ({ token: routerState.token }),
    useNavigate: () => routerState.navigate,
}));

vi.mock('../../logic/useContractJoin', () => ({
    fetchSignContract: vi.fn(),
    saveSignPartyData: vi.fn(),
    submitSign: vi.fn(),
    sendPageExit: vi.fn(),
}));

vi.mock('../../logic/useContractHeartbeat', () => ({
    useContractHeartbeat: vi.fn(),
}));

vi.mock('../components/PublicPageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div data-testid="page-layout">{children}</div>,
}));

vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => <div data-testid="error-message">{message}</div>,
}));

// --------------------------------------------------------------------------
// Test data
// --------------------------------------------------------------------------

const version1Data: SignContractResponse = {
    contract: {
        id: 'contract-1',
        terms_html: '<p>Version 1</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        available_roles: ['Model'],
        content_version: 0,
    },
    signer: {
        id: 'signer-1',
        name: 'Test User',
        email: 'test@example.com',
        roles: ['Model'],
        status: 'joined',
    },
};

const version2Data: SignContractResponse = {
    contract: {
        id: 'contract-2',
        terms_html: '<p>Version 2</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        available_roles: ['Fotograf'],
        content_version: 1,
    },
    signer: {
        id: 'signer-2',
        name: 'Second User',
        email: 'second@example.com',
        roles: ['Fotograf'],
        status: 'joined',
    },
};

const version3Data: SignContractResponse = {
    contract: {
        id: 'contract-3',
        terms_html: '<p>Version 3</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        available_roles: ['Model'],
        content_version: 2,
    },
    signer: {
        id: 'signer-3',
        name: 'Third User',
        email: 'third@example.com',
        roles: ['Model'],
        status: 'joined',
    },
};

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

// --------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------

describe('ContractSignView stale detection', () => {
    beforeEach(() => {
        routerState.token = 'test-token-123';
        vi.mocked(fetchSignContract).mockReset();
        vi.mocked(saveSignPartyData).mockReset();
        vi.mocked(sendPageExit).mockReset();
        vi.mocked(submitSign).mockReset();
        vi.mocked(useContractHeartbeat).mockReset();
        apiMocks.apiDownload.mockReset();
        routerState.navigate.mockReset();
    });

    it('renders contract content on load', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => {
            expect(screen.getByText('Version 1')).toBeInTheDocument();
        });

        expect(screen.getByText('Test User')).toBeInTheDocument();
        expect(screen.getByText('test@example.com')).toBeInTheDocument();
    });

    it('shows the billing card only for a legacy snapshot', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                billing_details: {name: 'Alt Kunde', email: 'alt@example.com'},
            },
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByText('Rechnungsempfänger')).toBeInTheDocument();
        expect(screen.getByText('Alt Kunde')).toBeInTheDocument();
    });

    it('shows no billing card for a new contract without a snapshot', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());
        // #510: the recipient is derived at close; nothing is entered or
        // displayed during signing.
        expect(screen.queryByText('Rechnungsempfänger')).not.toBeInTheDocument();
    });

    it('renders the server party list and adopts matched CRM data through the token endpoint', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                parties: [
                    {kind: 'photographer', name: 'Fotograf Name'},
                    {kind: 'customer', name: 'Kunden Name', company: 'Kunden GmbH', street: 'Kundengasse 4', zip: '1010', city: 'Wien'},
                ],
            },
            signer: {...version1Data.signer, party_kind: 'customer'},
            party_data: {company: null, street: null, zip: null, city: null, country: null, uid: null},
            existing_customer_match: true,
        });
        vi.mocked(saveSignPartyData).mockResolvedValueOnce({
            party_data: {company: 'Kunden GmbH', street: 'Kundengasse 4', zip: '1010', city: 'Wien', country: 'Österreich', uid: 'ATU123'},
            existing_customer_match: false,
            parties: [
                {kind: 'photographer', name: 'Fotograf Name'},
                {kind: 'customer', name: 'Kunden Name', company: 'Kunden GmbH', street: 'Kundengasse 4', zip: '1010', city: 'Wien', country: 'Österreich', uid: 'ATU123'},
            ],
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('contract-parties')).toHaveTextContent('Fotograf Name');
        expect(screen.getByTestId('contract-parties')).toHaveTextContent('Kundengasse 4');
        expect(screen.getByTestId('contract-party-data-adopt')).toBeEnabled();
        fireEvent.change(screen.getByLabelText('Firma'), {target: {value: 'Temporär GmbH'}});
        expect(screen.getByTestId('contract-party-data-adopt')).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Firma'), {target: {value: ''}});
        expect(screen.getByTestId('contract-party-data-adopt')).toBeEnabled();
        fireEvent.click(screen.getByTestId('contract-party-data-adopt'));

        await waitFor(() => expect(saveSignPartyData).toHaveBeenCalledWith('test-token-123', {adopt_existing: true}));
        await waitFor(() => expect(screen.getByLabelText('UID-Nummer')).toHaveValue('ATU123'));
        expect(screen.queryByTestId('contract-party-data-adopt')).not.toBeInTheDocument();
    });

    it('saves manually entered party details when there is no CRM match', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            signer: {...version1Data.signer, party_kind: 'customer'},
            party_data: {company: null, street: null, zip: null, city: null, country: null, uid: null},
            existing_customer_match: false,
        });
        vi.mocked(saveSignPartyData).mockResolvedValueOnce({
            party_data: {company: null, street: 'Neue Straße 1', zip: null, city: null, country: null, uid: null},
            existing_customer_match: false,
            parties: [{kind: 'customer', name: 'Vertragspartner', street: 'Neue Straße 1'}],
        });

        renderWithProviders(<ContractSignView />);

        fireEvent.change(await screen.findByLabelText('Straße'), {target: {value: 'Neue Straße 1'}});
        fireEvent.click(screen.getByTestId('contract-party-data-save'));

        await waitFor(() => expect(saveSignPartyData).toHaveBeenCalledWith('test-token-123', {
            company: null,
            street: 'Neue Straße 1',
            zip: null,
            city: null,
            country: null,
            uid: null,
        }));
        await waitFor(() => expect(screen.getByTestId('contract-parties')).toHaveTextContent('Neue Straße 1'));
    });

    // Regression: typing the last missing party field must not unmount the
    // form before the values are saved; signing stays blocked while dirty.
    it('keeps the party-data form after the last field is typed and blocks signing until saved', async () => {
        const completePartyData = {company: 'Kunden GmbH', street: 'Kundengasse 4', zip: '1010', city: 'Wien', country: 'Österreich', uid: 'ATU123'};
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            signer: {...version1Data.signer, party_kind: 'customer'},
            party_data: {...completePartyData, uid: null},
            existing_customer_match: false,
        });
        vi.mocked(saveSignPartyData).mockResolvedValueOnce({
            party_data: completePartyData,
            existing_customer_match: false,
            parties: [{kind: 'customer', name: 'Vertragspartner', ...completePartyData}],
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('contract-party-data-form')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.change(screen.getByLabelText('UID-Nummer'), {target: {value: 'ATU123'}});

        // The form survives completion of the last field, but is dirty.
        expect(screen.getByTestId('contract-party-data-form')).toBeInTheDocument();
        expect(screen.getByLabelText('UID-Nummer')).toHaveValue('ATU123');
        expect(screen.getByRole('button', {name: 'Verbindlich unterschreiben'})).toBeDisabled();

        fireEvent.click(screen.getByTestId('contract-party-data-save'));
        await waitFor(() => expect(saveSignPartyData).toHaveBeenCalledWith('test-token-123', completePartyData));
        await waitFor(() => expect(screen.getByRole('button', {name: 'Verbindlich unterschreiben'})).toBeEnabled());
        expect(screen.getByTestId('contract-party-data-form')).toBeInTheDocument();
    });

    it('disables party-data and consent edits while saving and while signing', async () => {
        const saveRequest = createDeferred<Awaited<ReturnType<typeof saveSignPartyData>>>();
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            signer: {...version1Data.signer, party_kind: 'customer'},
            party_data: {company: null, street: null, zip: null, city: null, country: null, uid: null},
            existing_customer_match: false,
        });
        vi.mocked(saveSignPartyData).mockReturnValueOnce(saveRequest.promise);

        renderWithProviders(<ContractSignView />);

        const streetInput = await screen.findByLabelText('Straße');
        fireEvent.change(streetInput, {target: {value: 'Neue Straße 1'}});
        fireEvent.click(screen.getByTestId('contract-party-data-save'));

        await waitFor(() => expect(screen.getByLabelText('Straße')).toBeDisabled());
        expect(screen.getByLabelText('Firma')).toBeDisabled();
        expect(screen.getByRole('checkbox')).toBeDisabled();
        expect(screen.getByTestId('contract-party-data-save')).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Verbindlich unterschreiben'})).toBeDisabled();

        act(() => {
            saveRequest.resolve({
                party_data: {company: null, street: 'Neue Straße 1', zip: null, city: null, country: null, uid: null},
                existing_customer_match: false,
                parties: [{kind: 'customer', name: 'Vertragspartner', street: 'Neue Straße 1'}],
            });
        });
        await waitFor(() => expect(screen.getByLabelText('Straße')).not.toBeDisabled());
        expect(screen.getByRole('checkbox')).not.toBeDisabled();

        const signRequest = createDeferred<Awaited<ReturnType<typeof submitSign>>>();
        vi.mocked(submitSign).mockReturnValueOnce(signRequest.promise);
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', {name: 'Verbindlich unterschreiben'}));

        await waitFor(() => expect(screen.getByLabelText('Straße')).toBeDisabled());
        expect(screen.getByRole('checkbox')).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Verbindlich unterschreiben'})).toBeDisabled();

        act(() => { signRequest.resolve({success: true, message: 'ok'}); });
        expect(await screen.findByText('Vertrag unterschrieben!')).toBeInTheDocument();
    });

    it('shows stale warning when heartbeat triggers isStale', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => {
            expect(screen.getByText('Version 1')).toBeInTheDocument();
        });

        const heartbeatHook = vi.mocked(useContractHeartbeat);
        const onStale = heartbeatHook.mock.calls[0][3];

        act(() => { onStale(); });

        expect(screen.getByText('Vertrag wurde geändert')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Vertrag wurde geändert');
        expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeEnabled();
    });

    it('disables sign button when stale', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => {
            expect(screen.getByText('Version 1')).toBeInTheDocument();
        });

        const checkbox = screen.getByRole('checkbox');
        fireEvent.click(checkbox);
        expect(checkbox).toBeChecked();

        const signButton = screen.getByRole('button', { name: 'Verbindlich unterschreiben' });
        expect(signButton).toBeEnabled();

        const heartbeatHook = vi.mocked(useContractHeartbeat);
        const onStale = heartbeatHook.mock.calls[0][3];

        act(() => { onStale(); });

        expect(screen.getByRole('button', { name: 'Verbindlich unterschreiben' })).toBeDisabled();
    });

    it('offers a download and disables signing when the heartbeat reports a closed contract', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => {
            expect(screen.getByText('Version 1')).toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole('checkbox'));

        const heartbeatHook = vi.mocked(useContractHeartbeat);
        const onDownloadAvailable = heartbeatHook.mock.calls[0][5];
        expect(onDownloadAvailable).toBeDefined();

        act(() => { onDownloadAvailable?.(); });

        expect(screen.getByTestId('contract-closed-alert')).toHaveTextContent(
            'Dieser Vertrag ist abgeschlossen. Du kannst ihn als PDF herunterladen.',
        );
        expect(screen.getByTestId('contract-download')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Verbindlich unterschreiben' })).toBeDisabled();
        expect(screen.queryByTestId('contract-closed-alert')).not.toHaveTextContent('Seite neu laden');
    });

    it('sanitizes XSS payloads from terms_html before rendering (C5 regression)', async () => {
        // terms_html contains a malicious <script> tag + a safe paragraph.
        // The script must be stripped before it reaches the DOM.
        const xssData = {
            contract: {
                id: 'contract-xss',
                terms_html: '<script>alert("xss")</script><p>safe content</p>',
                items: [],
                discounts: [],
                total: 0,
                billing_details: null,
                available_roles: ['Model'],
                content_version: 0,
            },
            signer: {
                id: 'signer-1',
                name: 'Test User',
                email: 'test@example.com',
                roles: ['Model'],
                status: 'joined',
            },
        };
        vi.mocked(fetchSignContract).mockResolvedValueOnce(xssData);

        const { container } = renderWithProviders(<ContractSignView />);

        await waitFor(() => {
            expect(screen.getByText('safe content')).toBeInTheDocument();
        });

        // Safe paragraph rendered inside the .editor-content container
        const editorContent = container.querySelector('.editor-content');
        expect(editorContent?.textContent).toContain('safe content');
        expect(editorContent?.querySelector('script')).toBeNull();
        // No script anywhere in the rendered terms
        expect(container.innerHTML).not.toContain('alert("xss")');
    });

    it('displays the authoritative percentage-discount total', async () => {
        const dataWithPercentageDiscount: SignContractResponse = {
            contract: {
                id: 'contract-percentage-discount',
                terms_html: '<p>Version 1</p>',
                items: [
                    { type: 'item', description: 'Fotos', notes: '', qty: 2, price: 5000 },
                ],
                discounts: [
                    { type: 'discount_percent', description: '10% Rabatt', notes: '', price: 1000 },
                ],
                total: 9000,
                billing_details: null,
                available_roles: ['Model'],
                content_version: 0,
            },
            signer: {
                id: 'signer-1',
                name: 'Test User',
                email: 'test@example.com',
                roles: ['Model'],
                status: 'joined',
            },
        };
        vi.mocked(fetchSignContract).mockResolvedValueOnce(dataWithPercentageDiscount);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Gesamtbetrag')).toBeInTheDocument());
        // Percentage discounts share the one percent formatter: German decimal
        // separator, two decimals, same as the product tables. It used to read
        // "10%" here via the contract-side formatBasisPointsAsPercent.
        expect(screen.getByText('10,00 %')).toBeInTheDocument();
        expect(screen.getByText('90,00 €')).toBeInTheDocument();
        expect(screen.getByText('Gesamtbetrag').closest('tr')).toHaveTextContent('90,00 €');
    });

    it('displays the authoritative fixed-discount total', async () => {
        const dataWithFixedDiscount: SignContractResponse = {
            contract: {
                id: 'contract-fixed-discount',
                terms_html: '<p>Version 1</p>',
                items: [
                    { type: 'item', description: 'Fotos', notes: '', qty: 2, price: 5000 },
                ],
                discounts: [
                    { type: 'discount_fixed', description: 'Bonus', notes: '', price: 500 },
                ],
                total: 9500,
                billing_details: null,
                available_roles: ['Model'],
                content_version: 0,
            },
            signer: {
                id: 'signer-1',
                name: 'Test User',
                email: 'test@example.com',
                roles: ['Model'],
                status: 'joined',
            },
        };
        vi.mocked(fetchSignContract).mockResolvedValueOnce(dataWithFixedDiscount);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Gesamtbetrag')).toBeInTheDocument());
        expect(screen.getByText('5,00 €')).toBeInTheDocument();
        expect(screen.getByText('95,00 €')).toBeInTheDocument();
        expect(screen.getByText('Gesamtbetrag').closest('tr')).toHaveTextContent('95,00 €');
    });

    it('uses ordered percentage and fixed discounts only for valid legacy snapshots without a total', async () => {
        const legacyData = {
            contract: {
                id: 'contract-legacy-discounts',
                terms_html: '<p>Version 1</p>',
                items: [
                    // row_total is not part of the authoritative contract API and must not override price × qty.
                    { type: 'item', description: 'Fotos', notes: '', qty: 2, price: 5000, row_total: 1 },
                ],
                discounts: [
                    { type: 'discount_percent', description: '10% Rabatt', notes: '', price: 1000 },
                    { type: 'discount_fixed', description: 'Bonus', notes: '', price: 500 },
                ],
                billing_details: null,
                available_roles: ['Model'],
                content_version: 0,
            },
            signer: {
                id: 'signer-1',
                name: 'Test User',
                email: 'test@example.com',
                roles: ['Model'],
                status: 'joined',
            },
        };
        vi.mocked(fetchSignContract).mockResolvedValueOnce(legacyData as unknown as SignContractResponse);

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Gesamtbetrag')).toBeInTheDocument());
        // 10000 - round(10000 × 1000 / 10000) = 9000; 9000 - 500 = 8500
        expect(screen.getByText('85,00 €')).toBeInTheDocument();
        expect(screen.getByText('Gesamtbetrag').closest('tr')).toHaveTextContent('85,00 €');
    });

    // VT-03: the signer reaches the legal texts relevant to this contract from
    // the sign page; the consent names only the contract and withdrawal notice.
    it('links withdrawal and privacy without portal AGB and names only the contract in the consent (VT-03)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({...version1Data, contract: {...version1Data.contract, content_version: 3}});

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        const legal = screen.getByTestId('contract-legal-links');
        expect(within(legal).queryByRole('link', {name: 'AGB & Lizenzbedingungen'})).not.toBeInTheDocument();
        const withdrawalLink = within(legal).getByRole('link', {name: 'Widerrufsbelehrung'});
        expect(withdrawalLink).toHaveAttribute('href', '/widerruf');
        expect(withdrawalLink).toHaveAttribute('target', '_blank');
        expect(withdrawalLink).toHaveClass('min-h-11');
        // The privacy link appears twice by design (legal list + audit hint).
        const privacyLinks = screen.getAllByRole('link', {name: 'Datenschutzerklärung'});
        expect(privacyLinks.length).toBeGreaterThanOrEqual(1);
        expect(privacyLinks[0]).toHaveAttribute('href', '/privacy');
        expect(within(legal).getByRole('link', {name: 'Datenschutzerklärung'})).toHaveAttribute('href', '/privacy');

        expect(screen.getByText('Ich habe den oben angezeigten Vertrag gelesen und stimme diesem Vertrag sowie der Widerrufsbelehrung verbindlich zu.')).toBeInTheDocument();
        // Sign button is a 44px target too.
        expect(screen.getByRole('button', {name: 'Verbindlich unterschreiben'})).toHaveClass('min-h-11');
    });

    // VT-11: the payment-obligation label must follow the money, not the
    // mere presence of line items — a 0-cent contract (items present, total
    // zero) is not "zahlungspflichtig", a positive-total one is.
    it('labels the sign button by total, not by item presence (VT-11)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                items: [{ type: 'item', description: 'Kostenlose Probe', notes: '', qty: 1, price: 0 }],
                total: 0,
            },
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByRole('button', { name: 'Verbindlich unterschreiben' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Zahlungspflichtig abschließen' })).not.toBeInTheDocument();
    });

    it('keeps the payment label when the contract total is positive (VT-11)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                items: [{ type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 10000 }],
                total: 10000,
            },
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByRole('button', { name: 'Zahlungspflichtig abschließen' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Verbindlich unterschreiben' })).not.toBeInTheDocument();
    });

    // VT-03: without terms_html the signer must not silently consent to nothing.
    it('shows an explicit missing-contract-text state instead of omitting the content (VT-03)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {...version1Data.contract, terms_html: ''},
        });

        renderWithProviders(<ContractSignView />);

        const missing = await screen.findByTestId('contract-terms-missing');
        expect(missing).toHaveTextContent('Für diesen Vertrag wurde kein Vertragstext hinterlegt.');
        expect(missing).toHaveTextContent('Bitte wende dich an das Studio, bevor du unterschreibst.');
        expect(screen.getByText('Vertragsinhalt')).toBeInTheDocument();
    });

    // VT-05/VT-18: the stale warning is announced and its reload is a 44px target.
    it('announces the stale state and gives the reload a 44px target (VT-05/VT-18)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);

        renderWithProviders(<ContractSignView />);
        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        const onStale = vi.mocked(useContractHeartbeat).mock.calls[0][3];
        act(() => { onStale(); });

        const reload = screen.getByRole('button', {name: 'Seite neu laden'});
        expect(reload).toHaveClass('min-h-11');
        expect(reload.closest('[role="alert"]')).not.toBeNull();
        expect(screen.getByText(/Bitte Seite neu laden, um den aktualisierten Vertrag zu unterschreiben/)).toBeInTheDocument();
        // VT-11: uniform "Du" in the public flow, also in the stale warning.
        expect(screen.getByText(/Bitte lade die Seite neu, um die aktuelle Version zu lesen/)).toBeInTheDocument();
        expect(screen.queryByText(/laden Sie die Seite neu/)).not.toBeInTheDocument();
    });

    // The signer-specific confirmation is sent after this signer's signature.
    it('confirms the signer-specific documents are emailed after signing', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'ok'});

        renderWithProviders(<ContractSignView />);
        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', {name: 'Verbindlich unterschreiben'}));

        const nextStep = await screen.findByTestId('contract-signed-next-step');
        expect(nextStep).toHaveAttribute('role', 'status');
        expect(nextStep).toHaveTextContent('Deine Unterschrift ist gespeichert.');
        expect(nextStep).toHaveTextContent('Deine unterschriftsbezogenen Bestätigungs- und Vertragsdokumente werden nach deiner Unterschrift per E-Mail an test@example.com gesendet.');
        expect(nextStep).not.toHaveTextContent('Sobald alle Unterzeichner unterschrieben haben');
        const home = screen.getByRole('button', {name: 'Zur Startseite'});
        expect(home).toHaveClass('min-h-11');
    });

    // No address means no confirmation mail, but the signed PDF stays
    // downloadable through the personal token (#509).
    it('does not promise e-mail documents when the signer has no e-mail address', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            signer: {...version1Data.signer, email: null},
        });
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'ok'});

        renderWithProviders(<ContractSignView />);
        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', {name: 'Verbindlich unterschreiben'}));

        const nextStep = await screen.findByTestId('contract-signed-next-step');
        expect(nextStep).toHaveTextContent('Deine Unterschrift ist gespeichert.');
        expect(nextStep).toHaveTextContent('Ohne E-Mail-Adresse können wir dir keine Bestätigung senden. Du kannst deinen unterschriebenen Vertrag aber jederzeit über den Download-Button herunterladen.');
        expect(nextStep).not.toHaveTextContent('per E-Mail an');
        expect(screen.getByTestId('contract-download')).toBeInTheDocument();
    });

    it('downloads the signed contract through the personal token after signing', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'ok'});
        apiMocks.apiDownload.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: 'Vertrag_2026-01-01.pdf',
        });
        // Fresh stub object: never mutate the real global, so
        // unstubAllGlobals() restores it completely.
        class StubURL extends URL {
            static createObjectURL = vi.fn(() => 'blob:contract');
            static revokeObjectURL = vi.fn();
        }
        vi.stubGlobal('URL', StubURL);
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        try {
            renderWithProviders(<ContractSignView />);
            await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

            fireEvent.click(screen.getByRole('checkbox'));
            fireEvent.click(screen.getByRole('button', {name: 'Verbindlich unterschreiben'}));

            const button = await screen.findByTestId('contract-download');
            expect(button).toHaveClass('min-h-11');
            fireEvent.click(button);

            await waitFor(() => expect(apiMocks.apiDownload).toHaveBeenCalledWith('/api/contracts/sign/test-token-123/download'));
            expect(anchorClick).toHaveBeenCalledOnce();
        } finally {
            anchorClick.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('offers the download on a content error only when the backend reports it', async () => {
        const error = Object.assign(new Error('Bereits unterschrieben'), {
            status: 409,
            info: {download_available: true},
        });
        vi.mocked(fetchSignContract).mockRejectedValueOnce(error);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('contract-download')).toBeInTheDocument();
    });

    it('hides the download on a content error the backend marks as unavailable', async () => {
        const error = Object.assign(new Error('Die Signaturphase ist beendet'), {
            status: 410,
            info: {download_available: false},
        });
        vi.mocked(fetchSignContract).mockRejectedValueOnce(error);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('contract-token-load-hint')).toBeInTheDocument();
        expect(screen.queryByTestId('contract-download')).not.toBeInTheDocument();
    });

    it('resets consent, stale, error, signed and data state for a new personal token', async () => {
        const thirdTokenFetch = createDeferred<SignContractResponse>();
        vi.mocked(fetchSignContract).mockImplementation((token) => {
            if (token === 'token-1') return Promise.resolve(version1Data);
            if (token === 'token-2') return Promise.resolve(version2Data);
            return thirdTokenFetch.promise;
        });
        vi.mocked(submitSign)
            .mockRejectedValueOnce(new Error('Token 1 signing failed'))
            .mockResolvedValueOnce({ success: true, message: 'Token 2 signed' });

        routerState.token = 'token-1';
        const { rerender } = renderWithProviders(<ContractSignView />);
        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'Verbindlich unterschreiben' }));
        await waitFor(() => expect(screen.getByText('Token 1 signing failed')).toBeInTheDocument());

        const onStale = vi.mocked(useContractHeartbeat).mock.calls.at(-1)?.[3];
        if (!onStale) throw new Error('Heartbeat callback was not registered');
        act(() => { onStale(); });
        expect(screen.getByText('Vertrag wurde geändert')).toBeInTheDocument();

        routerState.token = 'token-2';
        rerender(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 2')).toBeInTheDocument());
        expect(screen.getByText('Second User')).toBeInTheDocument();
        expect(screen.queryByText('Token 1 signing failed')).not.toBeInTheDocument();
        expect(screen.queryByText('Vertrag wurde geändert')).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox')).not.toBeChecked();

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'Verbindlich unterschreiben' }));
        await waitFor(() => expect(screen.getByText('Vertrag unterschrieben!')).toBeInTheDocument());

        routerState.token = 'token-3';
        rerender(<ContractSignView />);

        expect(screen.queryByText('Vertrag unterschrieben!')).not.toBeInTheDocument();
        expect(screen.queryByText('Second User')).not.toBeInTheDocument();
        expect(screen.getByTestId('page-layout').querySelector('.loading-spinner.loading-lg')).toBeInTheDocument();

        act(() => { thirdTokenFetch.resolve(version3Data); });
        await waitFor(() => expect(screen.getByText('Version 3')).toBeInTheDocument());

        expect(screen.getByText('Third User')).toBeInTheDocument();
        expect(screen.getByRole('checkbox')).not.toBeChecked();
        expect(screen.getByRole('button', { name: 'Verbindlich unterschreiben' })).toBeDisabled();
    });

    // Austrian FAGG: the signer sees the frozen withdrawal instruction and a
    // direct entry point; the model form is optional, never a gate.
    it('renders the frozen withdrawal instruction, window and function link', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                withdrawal: {
                    available: true,
                    ends_at: '2030-01-15T00:00:00Z',
                    ends_at_label: '15.01.2030',
                    open: true,
                    instruction_text: 'Widerrufsbelehrung aus dem Sign-Payload.\nZeile zwei',
                    model_form_text: 'Muster-Widerrufsformular aus dem Sign-Payload.\nFormularzeile zwei',
                    function_url: '/vertrag-widerrufen',
                },
            },
        });

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-withdrawal');
        expect(block).toHaveTextContent('Rücktrittsfrist bis 15.01.2030');
        expect(block).toHaveTextContent('Die Verwendung des Muster-Widerrufsformulars ist nicht vorgeschrieben.');
        const withdrawLink = within(block).getByRole('link', { name: 'Vertrag widerrufen' });
        expect(withdrawLink).toHaveAttribute('href', '/vertrag-widerrufen');
        expect(withdrawLink).toHaveClass('min-h-11');

        const details = screen.getByTestId('contract-withdrawal-instruction');
        expect(details).toHaveTextContent('Widerrufsbelehrung');
        expect(details).toHaveTextContent('Widerrufsbelehrung aus dem Sign-Payload.');
        expect(details).toHaveTextContent('Muster-Widerrufsformular aus dem Sign-Payload.');

        // Frozen plain text renders as text with its line breaks preserved,
        // never as sanitized HTML or collapsed whitespace.
        const instruction = screen.getByTestId('contract-withdrawal-instruction-text');
        expect(instruction).toHaveClass('whitespace-pre-wrap');
        expect(instruction.textContent).toBe('Widerrufsbelehrung aus dem Sign-Payload.\nZeile zwei');
        expect(instruction.querySelector('p')).toBeNull();
        const modelForm = screen.getByTestId('contract-withdrawal-model-form-text');
        expect(modelForm).toHaveClass('whitespace-pre-wrap');
        expect(modelForm.textContent).toBe('Muster-Widerrufsformular aus dem Sign-Payload.\nFormularzeile zwei');
        expect(screen.queryByTestId('contract-withdrawal-window-ended')).not.toBeInTheDocument();
    });

    it('shows a neutral message before the withdrawal period starts', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                withdrawal: {
                    available: true,
                    ends_at: null,
                    ends_at_label: null,
                    open: false,
                    instruction_text: 'Widerrufsbelehrung aus dem Sign-Payload.\nZeile zwei',
                    model_form_text: 'Muster-Widerrufsformular aus dem Sign-Payload.\nFormularzeile zwei',
                    function_url: '/vertrag-widerrufen',
                },
            },
        });

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-withdrawal');
        expect(block).toHaveTextContent('Die Rücktrittsfrist beginnt mit der Unterzeichnung.');
        expect(block).not.toHaveTextContent('Rücktrittsfrist bis');
        expect(block).not.toHaveTextContent('abgelaufen');
        expect(block).toHaveTextContent('Die Verwendung des Muster-Widerrufsformulars ist nicht vorgeschrieben.');
        expect(within(block).getByRole('link', { name: 'Vertrag widerrufen' })).toHaveAttribute('href', '/vertrag-widerrufen');
        expect(screen.queryByTestId('contract-withdrawal-window-ended')).not.toBeInTheDocument();

        const details = screen.getByTestId('contract-withdrawal-instruction');
        expect(details).toHaveTextContent('Widerrufsbelehrung aus dem Sign-Payload.');
        expect(details).toHaveTextContent('Muster-Widerrufsformular aus dem Sign-Payload.');
    });

    it('notes an ended withdrawal period neutrally', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                withdrawal: {
                    available: true,
                    ends_at: '2020-01-15T00:00:00Z',
                    ends_at_label: '15.01.2020',
                    open: false,
                    instruction_text: 'Widerrufsbelehrung aus dem Sign-Payload.',
                    function_url: '/vertrag-widerrufen',
                },
            },
        });

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByTestId('contract-withdrawal-window-ended'))
            .toHaveTextContent('Die Rücktrittsfrist ist abgelaufen.');
    });

    // Austrian FAGG: both declarations are optional, independent and never
    // preselected; the contract stays signable without either.
    it('renders both early-performance declarations unchecked and signs without them', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                early_performance: {
                    request_text: 'Anfrage-Text aus dem Sign-Payload.',
                    acknowledgement_text: 'Kenntnisnahme-Text aus dem Sign-Payload.',
                },
            },
        });
        vi.mocked(submitSign).mockResolvedValueOnce({ success: true, message: 'ok' });

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-early-performance-consent');
        expect(block).toHaveTextContent('Vorzeitiger Leistungsbeginn');
        expect(block).toHaveTextContent('Anfrage-Text aus dem Sign-Payload.');
        expect(block).toHaveTextContent('Kenntnisnahme-Text aus dem Sign-Payload.');
        expect(block).toHaveTextContent('nur dann vor Ablauf der Rücktrittsfrist beginnen');

        const declarations = within(block).getAllByRole('checkbox');
        expect(declarations).toHaveLength(2);
        expect(declarations[0]).not.toBeChecked();
        expect(declarations[1]).not.toBeChecked();
        expect(declarations[0]).not.toHaveAttribute('required');
        expect(declarations[1]).not.toHaveAttribute('required');

        const signButton = screen.getByRole('button', { name: 'Verbindlich unterschreiben' });
        expect(signButton).toBeDisabled();

        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        expect(signButton).toBeEnabled();

        fireEvent.click(signButton);
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('test-token-123', 0, false, false));
    });

    it('submits the request declaration independently of the acknowledgement', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                early_performance: {
                    request_text: 'Anfrage-Text aus dem Sign-Payload.',
                    acknowledgement_text: 'Kenntnisnahme-Text aus dem Sign-Payload.',
                },
            },
        });
        vi.mocked(submitSign).mockResolvedValueOnce({ success: true, message: 'ok' });

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-early-performance-consent');
        const [requestBox, acknowledgementBox] = within(block).getAllByRole('checkbox');

        fireEvent.click(requestBox);
        expect(requestBox).toBeChecked();
        expect(acknowledgementBox).not.toBeChecked();

        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        fireEvent.click(screen.getByRole('button', { name: 'Verbindlich unterschreiben' }));

        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('test-token-123', 0, true, false));
    });

    it('submits the acknowledgement declaration independently of the request', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {
                ...version1Data.contract,
                legal_classification: 'consumer_distance',
                early_performance: {
                    request_text: 'Anfrage-Text aus dem Sign-Payload.',
                    acknowledgement_text: 'Kenntnisnahme-Text aus dem Sign-Payload.',
                },
            },
        });
        vi.mocked(submitSign).mockResolvedValueOnce({ success: true, message: 'ok' });

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-early-performance-consent');
        const [requestBox, acknowledgementBox] = within(block).getAllByRole('checkbox');

        fireEvent.click(acknowledgementBox);
        expect(acknowledgementBox).toBeChecked();
        expect(requestBox).not.toBeChecked();

        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        fireEvent.click(screen.getByRole('button', { name: 'Verbindlich unterschreiben' }));

        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('test-token-123', 0, false, true));
    });

    // Austrian FAGG: a business contract has no withdrawal right and therefore
    // no declaration block at all.
    it('shows no declaration checkboxes for a business contract', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {...version1Data.contract, legal_classification: 'business'},
        });

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());
        expect(screen.queryByTestId('contract-early-performance-consent')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-withdrawal')).not.toBeInTheDocument();
        expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    });
});

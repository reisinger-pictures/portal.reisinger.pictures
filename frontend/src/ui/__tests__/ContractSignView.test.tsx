import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import ContractSignView from '../ContractSignView';
import { fetchSignContract, sendPageExit, submitSign, type SignContractResponse } from '../../logic/useContractJoin';
import { useContractHeartbeat } from '../../logic/useContractHeartbeat';

// DOMPurify needs a real DOM; the jsdom environment is set globally via vitest config.

// --------------------------------------------------------------------------
// Mocks
// --------------------------------------------------------------------------

const routerState = vi.hoisted(() => ({
    token: 'test-token-123',
    navigate: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
    useParams: () => ({ token: routerState.token }),
    useNavigate: () => routerState.navigate,
}));

vi.mock('../../logic/useContractJoin', () => ({
    fetchSignContract: vi.fn(),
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
        vi.mocked(sendPageExit).mockReset();
        vi.mocked(submitSign).mockReset();
        vi.mocked(useContractHeartbeat).mockReset();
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
    });

    // VT-03: the signer must reach the legal texts from the sign page and the
    // consent must name the document/version being agreed to.
    it('links the legal texts and names document and version in the consent (VT-03)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({...version1Data, contract: {...version1Data.contract, content_version: 3}});

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        const legal = screen.getByTestId('contract-legal-links');
        const licenseLink = screen.getByRole('link', {name: 'AGB & Lizenzbedingungen'});
        expect(licenseLink).toHaveAttribute('href', '/license-terms');
        expect(licenseLink).toHaveAttribute('target', '_blank');
        expect(licenseLink).toHaveClass('min-h-11');
        expect(screen.getByRole('link', {name: 'Widerrufsbelehrung'})).toHaveAttribute('href', '/widerruf');
        // The privacy link appears twice by design (legal list + audit hint).
        const privacyLinks = screen.getAllByRole('link', {name: 'Datenschutzerklärung'});
        expect(privacyLinks.length).toBeGreaterThanOrEqual(1);
        expect(privacyLinks[0]).toHaveAttribute('href', '/privacy');
        expect(within(legal).getByRole('link', {name: 'Datenschutzerklärung'})).toHaveAttribute('href', '/privacy');
        expect(legal).toBeInTheDocument();

        expect(screen.getByText(/oben angezeigten Vertrag \(Version 3\)/)).toBeInTheDocument();
        expect(screen.getByText(/AGB & Lizenzbedingungen und der Widerrufsbelehrung verbindlich zu/)).toBeInTheDocument();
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

    // VT-12: the success state names the next step (copy by e-mail) as a status.
    it('names the e-mail copy as the next step on the success state (VT-12)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(version1Data);
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'ok'});

        renderWithProviders(<ContractSignView />);
        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', {name: 'Verbindlich unterschreiben'}));

        const nextStep = await screen.findByTestId('contract-signed-next-step');
        expect(nextStep).toHaveAttribute('role', 'status');
        expect(nextStep).toHaveTextContent('Deine Unterschrift ist gespeichert.');
        expect(nextStep).toHaveTextContent('erhältst du das unterschriebene Vertragsdokument per E-Mail an test@example.com');
        const home = screen.getByRole('button', {name: 'Zur Startseite'});
        expect(home).toHaveClass('min-h-11');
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

    // #467: a consumer contract shows the separate early-performance
    // declaration; the sign button stays disabled until it is checked and
    // the flag travels with the sign POST.
    it('requires the separate early-performance checkbox for consumer contracts (#467)', async () => {
        // Fix round #467: the label text comes from the payload, not a
        // frontend literal — a distinct mock string proves the sourcing
        // (the canonical text itself stays pinned in the backend test).
        const payloadText = 'Test-Deklaration aus dem Sign-Payload: vorzeitiger Leistungsbeginn auf ausdrücklichen Wunsch des Unterzeichners.';
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {...version1Data.contract, is_consumer_contract: true, early_performance_text: payloadText},
        });
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'ok'});

        renderWithProviders(<ContractSignView />);

        const block = await screen.findByTestId('contract-early-performance-consent');
        expect(block).toHaveTextContent('Vorzeitiger Leistungsbeginn');
        expect(block).toHaveTextContent(payloadText);
        expect(block).not.toHaveTextContent('Ich verlange ausdrücklich, dass der Fotograf bereits vor Ablauf');

        const signButton = screen.getByRole('button', {name: 'Verbindlich unterschreiben'});
        expect(signButton).toBeDisabled();

        // Accept-contract checkbox first, early-performance checkbox second.
        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        expect(signButton).toBeDisabled();

        fireEvent.click(within(block).getByRole('checkbox'));
        expect(signButton).toBeEnabled();

        fireEvent.click(signButton);
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('test-token-123', 0, true));
    });

    // #467: without the consumer flag no early-performance block appears and
    // the single-checkbox flow is unchanged.
    it('shows no early-performance checkbox for non-consumer contracts (#467)', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...version1Data,
            contract: {...version1Data.contract, is_consumer_contract: false},
        });

        renderWithProviders(<ContractSignView />);

        await waitFor(() => expect(screen.getByText('Version 1')).toBeInTheDocument());
        expect(screen.queryByTestId('contract-early-performance-consent')).not.toBeInTheDocument();
        expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    });
});

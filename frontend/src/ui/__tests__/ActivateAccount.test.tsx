import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import ActivateAccount from '../ActivateAccount';

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function renderPage(path = '/aktivieren?token=token-1') {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/aktivieren" element={<ActivateAccount/>}/>
                <Route path="/" element={<div data-testid="home-route"/>}/>
            </Routes>
        </MemoryRouter>,
    );
}

const requestUrl = (input: RequestInfo | URL): string =>
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

describe('ActivateAccount', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('validates the token on mount and does not consume it', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = requestUrl(input);
            if (url === '/api/auth/magic/validate?token=token-1') return jsonResponse({valid: true});
            if (url === '/api/auth/me') return jsonResponse({error: 'Unauthenticated.'}, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        renderPage();

        expect(await screen.findByRole('button', {name: 'Jetzt anmelden'})).toBeInTheDocument();

        const validateCalls = fetchMock.mock.calls.filter(
            ([input]) => requestUrl(input) === '/api/auth/magic/validate?token=token-1',
        );
        expect(validateCalls).toHaveLength(1);
        expect(validateCalls[0][1]).toEqual(expect.objectContaining({
            credentials: 'include',
        }));
        expect(validateCalls[0][1]?.method).toBeUndefined();
        expect(fetchMock.mock.calls.some(
            ([input]) => requestUrl(input) === '/api/auth/magic/consume',
        )).toBe(false);
    });

    it('does not consume the token when StrictMode runs the mount effect twice', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = requestUrl(input);
            if (url === '/api/auth/magic/validate?token=token-1') return jsonResponse({valid: true});
            if (url === '/api/auth/me') return jsonResponse({error: 'Unauthenticated.'}, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        renderWithProviders(
            <StrictMode>
                <MemoryRouter initialEntries={['/aktivieren?token=token-1']}>
                    <Routes>
                        <Route path="/aktivieren" element={<ActivateAccount/>}/>
                        <Route path="/" element={<div data-testid="home-route"/>}/>
                    </Routes>
                </MemoryRouter>
            </StrictMode>,
        );

        expect(await screen.findByRole('button', {name: 'Jetzt anmelden'})).toBeInTheDocument();
        expect(fetchMock.mock.calls.some(
            ([input]) => requestUrl(input) === '/api/auth/magic/consume',
        )).toBe(false);
    });

    it('consumes the token only after the confirmation button and redirects into the portal', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = requestUrl(input);
            if (url === '/api/auth/magic/validate?token=token-1') return jsonResponse({valid: true});
            if (url === '/api/auth/magic/consume') return jsonResponse({success: true});
            if (url === '/api/auth/me') return jsonResponse({error: 'Unauthenticated.'}, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        renderPage();
        fireEvent.click(await screen.findByRole('button', {name: 'Jetzt anmelden'}));

        await waitFor(() => expect(screen.getByTestId('home-route')).toBeInTheDocument());

        const consumeCalls = fetchMock.mock.calls.filter(
            ([input]) => requestUrl(input) === '/api/auth/magic/consume',
        );
        expect(consumeCalls).toHaveLength(1);
        const consumeOptions = consumeCalls[0][1];
        expect(consumeOptions?.method).toBe('POST');
        expect(JSON.parse(String(consumeOptions?.body))).toEqual({token: 'token-1'});
    });

    it('shows a generic error when validation fails and offers no confirmation', async () => {
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = requestUrl(input);
            if (url === '/api/auth/magic/validate?token=token-1') {
                return jsonResponse({error: 'Token unbekannt oder verbraucht.'}, 400);
            }
            if (url === '/api/auth/me') return jsonResponse({error: 'Unauthenticated.'}, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        }));

        renderPage();

        expect(await screen.findByRole('alert')).toHaveTextContent('Der Anmelde-Link ist ungültig oder abgelaufen.');
        expect(screen.queryByRole('button', {name: 'Jetzt anmelden'})).not.toBeInTheDocument();
    });

    it('shows a generic error when consuming fails and stays on the page', async () => {
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = requestUrl(input);
            if (url === '/api/auth/magic/validate?token=token-1') return jsonResponse({valid: true});
            if (url === '/api/auth/magic/consume') {
                return jsonResponse({error: 'Transaktion abgelaufen.'}, 401);
            }
            if (url === '/api/auth/me') return jsonResponse({error: 'Unauthenticated.'}, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        }));

        renderPage();
        fireEvent.click(await screen.findByRole('button', {name: 'Jetzt anmelden'}));

        expect(await screen.findByRole('alert')).toHaveTextContent('Der Anmelde-Link ist ungültig oder abgelaufen.');
        expect(screen.queryByTestId('home-route')).not.toBeInTheDocument();
    });

    it('explains a link without token instead of calling the API', () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        renderPage('/aktivieren');

        expect(screen.getByRole('heading', {name: 'Ungültiger Anmelde-Link'})).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

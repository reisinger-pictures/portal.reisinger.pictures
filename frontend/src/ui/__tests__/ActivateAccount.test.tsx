import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import ActivateAccount from '../ActivateAccount';

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function renderPage(path = '/aktivieren?token=token-1&email=user%40example.com') {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/aktivieren" element={<ActivateAccount/>}/>
                <Route path="/" element={<div data-testid="home-route"/>}/>
            </Routes>
        </MemoryRouter>,
    );
}

describe('ActivateAccount', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('posts the token once and redirects into the portal on success', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input.toString();
            if (url === '/api/auth/activate') return jsonResponse({ success: true });
            if (url === '/api/auth/me') return jsonResponse({ error: 'Unauthenticated.' }, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        renderPage();

        await waitFor(() => expect(screen.getByTestId('home-route')).toBeInTheDocument());

        const activateCalls = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/auth/activate');
        expect(activateCalls).toHaveLength(1);
        const body = JSON.parse(String(activateCalls[0][1]?.body));
        expect(body).toEqual({ email: 'user@example.com', token: 'token-1' });
    });

    it('posts the token only once when StrictMode runs the mount effect twice', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input.toString();
            if (url === '/api/auth/activate') return jsonResponse({ success: true });
            if (url === '/api/auth/me') return jsonResponse({ error: 'Unauthenticated.' }, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        // The app mounts under <StrictMode> (main.tsx), so the mount effect runs
        // twice. The one-time token must still be posted exactly once and the
        // surviving run must redirect.
        renderWithProviders(
            <StrictMode>
                <MemoryRouter initialEntries={['/aktivieren?token=token-1&email=user%40example.com']}>
                    <Routes>
                        <Route path="/aktivieren" element={<ActivateAccount/>}/>
                        <Route path="/" element={<div data-testid="home-route"/>}/>
                    </Routes>
                </MemoryRouter>
            </StrictMode>,
        );

        await waitFor(() => expect(screen.getByTestId('home-route')).toBeInTheDocument());

        const activateCalls = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/auth/activate');
        expect(activateCalls).toHaveLength(1);
    });

    it('shows the backend message when the link is invalid or expired', async () => {
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input.toString();
            if (url === '/api/auth/activate') {
                return jsonResponse({ error: 'Der Anmelde-Link ist ungültig oder abgelaufen.' }, 400);
            }
            if (url === '/api/auth/me') return jsonResponse({ error: 'Unauthenticated.' }, 401);
            throw new Error(`Unexpected fetch: ${url}`);
        }));

        renderPage();

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Der Anmelde-Link ist ungültig oder abgelaufen.');
        });
        expect(screen.queryByTestId('home-route')).not.toBeInTheDocument();
    });

    it('explains a link without token instead of calling the API', () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        renderPage('/aktivieren');

        expect(screen.getByRole('heading', { name: 'Ungültiger Anmelde-Link' })).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

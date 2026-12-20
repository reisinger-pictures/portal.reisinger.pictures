/**
 * The headers a browser adds to an unsafe same-origin API request, for harness
 * calls that reuse a browser session instead of going through the SPA.
 *
 * `backend/app/Http/Middleware/ProtectApiMutations.php` requires a matching
 * `Origin` and the signed double-submit token for every mutation that carries an
 * auth cookie. Playwright's `APIRequestContext` sends neither, so every harness
 * mutation with a `Cookie` header has to add them explicitly.
 */

import type { APIRequestContext, Page } from '@playwright/test';

/**
 * The SPA origin of the E2E stack. It is the backend's `FRONTEND_URL` in both
 * the local `scripts/e2e-up.sh` stack and the CI job.
 */
export const E2E_FRONTEND_ORIGIN = 'http://localhost:4321';

/**
 * `Origin` plus `X-XSRF-TOKEN` for a folded `Cookie` request header.
 *
 * The token is the `XSRF-TOKEN` cookie the API sets on every response and that
 * `E2ECookieJar` already folds into the header. A missing token yields no header
 * on purpose: the server then fails closed instead of accepting the request.
 */
export function browserAuthHeaders(cookieHeader: string | undefined): Record<string, string> {
    const headers: Record<string, string> = {'Origin': E2E_FRONTEND_ORIGIN};
    if (!cookieHeader) return headers;

    const match = /(?:^|;\s*)XSRF-TOKEN=([^;]*)/.exec(cookieHeader);
    if (!match?.[1]) return headers;

    headers['X-XSRF-TOKEN'] = decodeURIComponent(match[1]);
    return headers;
}

/**
 * The same headers for `page.request`, which takes its cookies from the browser
 * context instead of an explicit `Cookie` header.
 */
export async function browserAuthHeadersFromPage(page: Page): Promise<Record<string, string>> {
    const cookies = await page.context().cookies();
    const token = cookies.find(cookie => cookie.name === 'XSRF-TOKEN')?.value;
    const headers: Record<string, string> = {'Origin': E2E_FRONTEND_ORIGIN};
    if (token) headers['X-XSRF-TOKEN'] = token;

    return headers;
}

/**
 * The same headers for the standalone `request` fixture.
 *
 * That fixture keeps its own cookie jar: a harness login stores the auth cookies
 * in it, and every later mutation of the same test then carries them — so the
 * server treats the call as cookie-authenticated and requires the token, even
 * when the call sends no `Cookie` header itself. The token is always taken from
 * that jar *after* one `GET /api/ping` (see {@link csrfTokenFromJar}). A jar
 * without a session cookie stays session-cookie-less, so the server's
 * cookie-less carve-out still applies.
 */
export async function browserAuthHeadersFromRequest(request: APIRequestContext): Promise<Record<string, string>> {
    const token = await csrfTokenFromJar(request);
    const headers: Record<string, string> = {'Origin': E2E_FRONTEND_ORIGIN};
    if (token) headers['X-XSRF-TOKEN'] = token;

    return headers;
}

/**
 * The server signs `XSRF-TOKEN` against the hash of the `rp_session` cookie it
 * was issued with. A jar can hold a token from an earlier session (login, invite
 * redemption) next to the rotated session cookie, and the pair then no longer
 * matches. An existing token is therefore never trusted on its own: one
 * `GET /api/ping` makes the middleware re-sign it against the current session
 * (if needed) and set it in the same response, so token and session always come
 * from one jar state. A failed ping yields no token on purpose: the server then
 * fails closed instead of accepting a possibly stale one.
 *
 * Without a session cookie the mutation is not cookie-authenticated and the
 * CSRF guard does not run, so no ping is spent and any stored token is returned
 * as is.
 */
async function csrfTokenFromJar(request: APIRequestContext): Promise<string | undefined> {
    const state = await request.storageState();
    const token = state.cookies.find(cookie => cookie.name === 'XSRF-TOKEN')?.value;
    const hasSession = state.cookies.some(cookie =>
        cookie.name === 'rp_session' || cookie.name === '__Host-rp_session');

    if (!hasSession) return token;

    const ping = await request.get('/api/ping', {headers: {'Accept': 'application/json'}});
    if (!ping.ok()) return undefined;

    return (await request.storageState()).cookies.find(cookie => cookie.name === 'XSRF-TOKEN')?.value;
}

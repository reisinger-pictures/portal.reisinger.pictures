import type { Page } from '@playwright/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { playwrightExpect, toBeHidden, toBeVisible, toBeAttached, toHaveCount, toHaveAttribute, toPass } = vi.hoisted(() => ({
    playwrightExpect: vi.fn(),
    toBeHidden: vi.fn(),
    toBeVisible: vi.fn(),
    toBeAttached: vi.fn(),
    toHaveCount: vi.fn(),
    toHaveAttribute: vi.fn(),
    toPass: vi.fn(),
}));

vi.mock('@playwright/test', () => ({
    expect: playwrightExpect,
}));

import { AuthHelper } from './AuthHelper';

type MockOf<T extends (...args: never[]) => unknown> = ReturnType<typeof vi.fn<T>>;

interface FakeLocator {
    name: string;
    first: MockOf<() => FakeLocator>;
    isVisible: MockOf<() => Promise<boolean>>;
    fill: MockOf<(value: string) => Promise<void>>;
    click: MockOf<() => Promise<void>>;
    getAttribute: MockOf<(name: string) => Promise<string | null>>;
    scrollIntoViewIfNeeded: MockOf<() => Promise<void>>;
}

function fakeLocator(name: string, visible = true): FakeLocator {
    const self: FakeLocator = {
        name,
        first: vi.fn<() => FakeLocator>(() => self),
        isVisible: vi.fn<() => Promise<boolean>>(async () => visible),
        fill: vi.fn<(value: string) => Promise<void>>(async () => undefined),
        click: vi.fn<() => Promise<void>>(async () => undefined),
        getAttribute: vi.fn<(name: string) => Promise<string | null>>(async () => 'false'),
        scrollIntoViewIfNeeded: vi.fn<() => Promise<void>>(async () => undefined),
    };
    return self;
}

interface FakeSidebar {
    name: string;
    getByRole: MockOf<(role: string, options?: { name?: string; exact?: boolean }) => FakeLocator>;
}

interface Harness {
    page: {
        goto: MockOf<(url: string) => Promise<void>>;
        getByTestId: MockOf<(id: string) => FakeLocator>;
        getByRole: MockOf<(role: string, options?: { name?: string }) => unknown>;
        locator: MockOf<(selector: string) => FakeLocator>;
        context: MockOf<() => { cookies: MockOf<() => Promise<Array<{ name: string }>>>; clearCookies: MockOf<() => Promise<void>> }>;
        request: {
            get: MockOf<(url: string, options?: unknown) => Promise<{ ok: () => boolean; json: () => Promise<unknown> }>>;
            post: MockOf<(url: string, options?: unknown) => Promise<{ ok: () => boolean; text: () => Promise<string> }>>;
        };
    };
    appLoader: FakeLocator;
    appLoaderFallback: FakeLocator;
    main: FakeLocator;
    sidebar: FakeSidebar;
    loginHeading: FakeLocator;
    logoutButton: FakeLocator;
}

interface HarnessOptions {
    /** Cookies already present in the shared browser/request jar. */
    cookies?: Array<{ name: string }>;
    /** What `GET /api/auth/me` answers; default: no session (401). */
    me?: { ok: boolean; email?: string };
}

/**
 * Builds a page that only resolves the locators `AuthHelper` legitimately
 * needs, exactly like `SidebarHelper.test.ts`. Anything else throws. The
 * throw is the regression guard, not an accident of the fixture:
 *
 *  - `page.locator()` is never used by the current helper (it waits through
 *    role / testid locators), so any CSS selector reaching it means a removed
 *    selector came back. The messages name the regression and the correct hook
 *    instead of a generic mismatch.
 *  - `getByTestId()` only knows the two boot signals the helper is allowed to
 *    assert on: `app-loader` (rendered inside the lazy route) and
 *    `app-loader-fallback` (App.tsx SuspenseFallback). The ambiguous
 *    `.loading-spinner.loading-lg` class (43 sites in `src/`) cannot be reached
 *    through it, and neither can any id invented ad hoc to make a wait pass.
 *  - `getByRole()` only resolves the roles and names the helper's own contract
 *    lists.
 *  - `request.get()` only resolves the session probe `/api/auth/me`.
 */
function createHarness(options: HarnessOptions = {}): Harness {
    const cookies = options.cookies ?? [];
    const me = options.me ?? { ok: false };
    const appLoader = fakeLocator('app-loader');
    const appLoaderFallback = fakeLocator('app-loader-fallback');
    const main = fakeLocator('main');
    const loginHeading = fakeLocator('login-heading');
    const logoutButton = fakeLocator('logout-button');

    const sidebar: FakeSidebar = {
        name: 'sidebar',
        getByRole: vi.fn((role: string, options?: { name?: string; exact?: boolean }) => {
            if (role === 'heading' && options?.name === 'Anmelden') return loginHeading;
            if (role === 'button' && options?.name === 'Abmelden') return logoutButton;
            throw new Error(`Unexpected sidebar role in AuthHelper: ${role} ${options?.name ?? ''}`);
        }),
    };

    // Stable object: tests assert on the very mocks the helper used.
    const context = {
        cookies: vi.fn<() => Promise<Array<{ name: string }>>>(async () => cookies),
        clearCookies: vi.fn<() => Promise<void>>(async () => undefined),
    };

    const page = {
        goto: vi.fn<(url: string) => Promise<void>>(async () => undefined),
        getByTestId: vi.fn((id: string) => {
            if (id === 'app-loader') return appLoader;
            if (id === 'app-loader-fallback') return appLoaderFallback;
            throw new Error(
                `AuthHelper resolved an unexpected test id: getByTestId(${JSON.stringify(id)}). ` +
                'The only boot signals are data-testid="app-loader" (rendered inside the lazy route) ' +
                'and data-testid="app-loader-fallback" (App.tsx SuspenseFallback). An id outside that ' +
                'pair cannot express "the boot is finished" — and note that waiting on app-loader ' +
                'ALONE can never fail, because it is absent while the route chunk is still in flight.',
            );
        }),
        getByRole: vi.fn((role: string, options?: { name?: string }) => {
            if (role === 'main') return main;
            if (role === 'complementary') return sidebar;
            throw new Error(`Unexpected page role in AuthHelper: ${role} ${options?.name ?? ''}`);
        }),
        locator: vi.fn((selector: string): FakeLocator => {
            if (selector.includes('inset-0')) {
                throw new Error(
                    `AuthHelper reintroduced the removed scrim selector: page.locator(${JSON.stringify(selector)}). ` +
                    'div.fixed.inset-0 no longer exists — it was removed from DashboardLayout.tsx and ' +
                    'ClientDashboard.tsx because it is unreachable at every viewport width. ' +
                    'Read drawer state from aria-expanded on the "Menü öffnen" trigger instead.',
                );
            }
            if (selector.includes('loading-spinner') && selector.includes('loading-lg')) {
                throw new Error(
                    `AuthHelper bound to the ambiguous global spinner: page.locator(${JSON.stringify(selector)}). ` +
                    '.loading-spinner.loading-lg appears 43 times in src/ (App.tsx SuspenseFallback, SearchView, …) ' +
                    'and .first() binds to a non-app-loader spinner. Use getByTestId("app-loader") instead.',
                );
            }
            throw new Error(`AuthHelper resolved an unexpected CSS selector: ${JSON.stringify(selector)}`);
        }),
        context: vi.fn(() => context),
        request: {
            get: vi.fn(async (url: string) => {
                if (url !== '/api/auth/me') {
                    throw new Error(`AuthHelper issued an unexpected GET: ${url}`);
                }
                return { ok: () => me.ok, json: async () => ({ email: me.email }) };
            }),
            post: vi.fn(async (url: string) => {
                if (url !== '/api/test/login') {
                    throw new Error(`AuthHelper posted to an unexpected endpoint: ${url}`);
                }
                return { ok: () => true, text: async () => '' };
            }),
        },
    };

    return { page, appLoader, appLoaderFallback, main, sidebar, loginHeading, logoutButton };
}

/** Every locator handed to an `expect()` wait, in call order. */
function awaitedLocators(): unknown[] {
    return playwrightExpect.mock.calls
        .map((call) => call[0] as unknown)
        .filter((locator) => typeof locator !== 'function');
}

describe('AuthHelper regression guards', () => {
    beforeEach(() => {
        playwrightExpect.mockReset();
        toBeHidden.mockReset();
        toBeVisible.mockReset();
        toBeAttached.mockReset();
        toHaveCount.mockReset();
        toHaveAttribute.mockReset();
        toPass.mockReset();
        toPass.mockImplementation(async () => {
            const actual = playwrightExpect.mock.calls.at(-1)?.[0];
            if (typeof actual !== 'function') throw new Error('toPass callback was not provided');
            return (actual as () => Promise<void>)();
        });
        playwrightExpect.mockReturnValue({ toBeHidden, toBeVisible, toBeAttached, toHaveCount, toHaveAttribute, toPass });
    });

    it('opens the session through the E2E endpoint, then asserts BOTH boot loaders absent', async () => {
        const { page, appLoader, appLoaderFallback, main } = createHarness();

        await new AuthHelper(page as unknown as Page).login();

        // No password form is driven any more: the session comes from the
        // E2E-only endpoint, the page only boots afterwards.
        expect(page.request.post).toHaveBeenCalledWith('/api/test/login', { data: { email: 'admin@example.com' } });
        // Session detection goes through the public contract, not cookie names.
        expect(page.request.get).toHaveBeenCalledWith('/api/auth/me', { headers: { Accept: 'application/json' } });
        // Order is boot order: the Suspense fallback is the loader that is on
        // screen while the ProtectedDashboard chunk is in flight, so its wait
        // has to come first for the first budget to mean anything.
        expect(awaitedLocators()).toEqual([appLoaderFallback, appLoader, main]);
        expect(page.getByTestId).toHaveBeenCalledTimes(2);
        expect(page.getByTestId).toHaveBeenNthCalledWith(1, 'app-loader-fallback');
        expect(page.getByTestId).toHaveBeenNthCalledWith(2, 'app-loader');
        // The only bootstrap waits are the two testids — no `.loading-spinner.loading-lg`
        // and no `div.fixed.inset-0` may be resolved here.
        expect(page.locator).not.toHaveBeenCalled();
        // Absence, not `toBeHidden`: `toBeHidden` on an element that does not
        // exist passes instantly, which is precisely how the old guard became
        // unfailable. `toHaveCount(0)` is the assertion that can observe the
        // loader while it is up and therefore can fail.
        expect(toHaveCount).toHaveBeenCalledTimes(2);
        expect(toHaveCount).toHaveBeenNthCalledWith(1, 0, { timeout: 15000 });
        expect(toHaveCount).toHaveBeenNthCalledWith(2, 0, { timeout: 15000 });
        // The loader waits must not swallow the `main` budget.
        expect(toBeVisible).toHaveBeenCalledWith({ timeout: 15000 });
        expect(page.goto).toHaveBeenCalledWith('/');
    });

    it('reuses an existing session for the same account instead of posting a second login', async () => {
        const { page } = createHarness({
            cookies: [{ name: 'rp_session' }],
            me: { ok: true, email: 'admin@example.com' },
        });

        await new AuthHelper(page as unknown as Page).login('admin@example.com');

        expect(page.request.post).not.toHaveBeenCalled();
        expect(page.context().clearCookies).not.toHaveBeenCalled();
    });

    it('clears the previous session before logging in as a different account', async () => {
        const { page } = createHarness({
            cookies: [{ name: 'rp_session' }],
            me: { ok: true, email: 'other@example.com' },
        });

        await new AuthHelper(page as unknown as Page).login('admin@example.com');

        expect(page.context().clearCookies).toHaveBeenCalledTimes(1);
        expect(page.request.post).toHaveBeenCalledWith('/api/test/login', { data: { email: 'admin@example.com' } });
    });

    it('logs out through the app-loader testid, then asserts the guest login area and no Abmelden button', async () => {
        const { page, appLoader, loginHeading, logoutButton } = createHarness();

        await new AuthHelper(page as unknown as Page).logout();

        expect(awaitedLocators()).toEqual([appLoader, loginHeading, logoutButton]);
        expect(page.getByTestId).toHaveBeenCalledTimes(1);
        expect(page.getByTestId).toHaveBeenCalledWith('app-loader');
        // The `toBeHidden` on the testid is the only wait on a loading signal;
        // the two session assertions are what actually mean "logged out".
        expect(page.locator).not.toHaveBeenCalled();
        expect(toBeHidden).toHaveBeenCalledWith({ timeout: 5000 });
        expect(toBeAttached).toHaveBeenCalledWith({ timeout: 5000 });
        expect(toHaveCount).toHaveBeenCalledWith(0);
        expect(logoutButton.name).toBe('logout-button');
    });
});

/**
 * Anti-vacuity for the guard above.
 *
 * The defect this suite is shipped against is a *guard that cannot fail*, so the
 * guard against that defect must itself be proven live: a closed door that no
 * longer throws is indistinguishable from a closed door nobody looks at. Each
 * case below asserts both halves of "still fails" — that it throws at all, and
 * that the message names the regression and the correct hook rather than being a
 * generic matcher error.
 */
describe('AuthHelper guard is live, not vacuous', () => {
    const harness = () => createHarness().page;

    it('still fails on a reintroduced scrim selector, naming the regression', () => {
        const page = harness();
        expect(() => page.locator('div.fixed.inset-0')).toThrow(/reintroduced the removed scrim selector/);
        expect(() => page.locator('div.fixed.inset-0')).toThrow(/aria-expanded/);
    });

    it('still fails on a reintroduced bare .first() on the ambiguous spinner, naming the regression', () => {
        const page = harness();
        expect(() => page.locator('.loading-spinner.loading-lg')).toThrow(/ambiguous global spinner/);
        // The message must point at the handle that is unambiguous, or the guard
        // is only half a guard.
        expect(() => page.locator('.loading-spinner.loading-lg')).toThrow(/getByTestId/);
    });

    it('accepts exactly the two boot test ids and rejects any third, naming both', () => {
        const page = harness();
        // Accepted: the correct form of the assertion.
        expect(page.getByTestId('app-loader').name).toBe('app-loader');
        expect(page.getByTestId('app-loader-fallback').name).toBe('app-loader-fallback');
        // Rejected: an id invented to make some wait pass.
        expect(() => page.getByTestId('app-loader-suspense')).toThrow(/unexpected test id/);
        expect(() => page.getByTestId('app-loader-suspense')).toThrow(/app-loader-fallback/);
    });

    it('still fails on any other CSS selector instead of silently resolving', () => {
        const page = harness();
        expect(() => page.locator('main')).toThrow(/unexpected CSS selector/);
    });
});

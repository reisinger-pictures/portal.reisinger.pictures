import useSWR, {mutate as globalMutate} from 'swr';
import {t} from "@lingui/core/macro";
import {csrfHeaders, fetcher, type AuthMeUser, type User} from '../api';
import {clearCheckoutSession} from './checkoutSession';

// `useAuth` returns the /api/auth/me contract. Keep the broader `User`
// re-export for non-auth consumers that still import it from this module.
export type {AuthMeUser, User};

interface AuthMessagePayload {
    message?: string;
    error?: string;
}

/**
 * Reads the JSON body defensively. If the response is not JSON (e.g. an HTML
 * error page from a proxy), an empty object is returned instead of throwing a
 * `SyntaxError` that would mask the real HTTP error.
 */
async function readAuthMessage(response: Response): Promise<AuthMessagePayload> {
    try {
        return (await response.json()) as AuthMessagePayload;
    } catch {
        return {};
    }
}

const fetchAuthMe = (key: string): Promise<AuthMeUser> => fetcher<AuthMeUser>(key);

export function useAuth() {
    const {data: user, error, isLoading, mutate} = useSWR<AuthMeUser>('/api/auth/me', fetchAuthMe, {
        shouldRetryOnError: false,
        dedupingInterval: 60_000,
    });

    const logout = async (): Promise<void> => {
        const requestLogout = (): Promise<Response> => fetch('/api/auth/logout', {
            method: 'POST',
            // A body-less POST is sent by the browser with a text content type,
            // which ProtectApiMutations rejects with 415 (#363). Send an empty
            // JSON object instead, without weakening the mutation boundary.
            headers: {'Accept': 'application/json', 'Content-Type': 'application/json', ...csrfHeaders()},
            credentials: 'include',
            body: '{}'
        });

        let response: Response;
        try {
            response = await requestLogout();
        } catch (e) {
            throw new Error(e instanceof Error ? e.message : t`Logout fehlgeschlagen`, {cause: e});
        }

        // A 401 means the session was already gone: the intent (be logged out)
        // is fulfilled, so finish the local logout instead of reporting a dead
        // end. Any other error status is a real failure.
        if (!response.ok && response.status !== 401) {
            const data = await readAuthMessage(response);
            throw new Error(data.message || data.error || t`Logout fehlgeschlagen`);
        }

        if (user?.id) clearCheckoutSession(user.id);
        // Do not revalidate protected keys after logout: the session is
        // intentionally being cleared, so every protected key resolves as a
        // guest without another request.
        await globalMutate(() => true, undefined, {revalidate: false});
    };

    const auth = {user, isLoading, isError: error, logout, mutate};
    return auth;
}

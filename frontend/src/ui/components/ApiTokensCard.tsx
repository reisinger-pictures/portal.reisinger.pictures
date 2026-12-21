import { useEffect, useRef, useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { apiMutate, fetcher } from '../../api';
import { formatDateToDE } from '../../logic/utils';
import ErrorMessage from './ErrorMessage';
import { useUI } from './UIContext';

interface ApiToken {
    id: string;
    name: string;
    created_at: string | null;
    last_used_at: string | null;
    expires_at: string | null;
}

interface ApiTokenListResponse {
    tokens: ApiToken[];
    /** The backend's default name, so the form does not own a second copy. */
    default_name?: string;
}

/**
 * `POST /api/auth/tokens` answers with the full token (`<id>|<plaintext>`)
 * exactly once. It is the only time the secret is ever readable, so the view
 * holds it in local state and nowhere else.
 */
interface ApiTokenCreateResponse {
    token: string;
    name: string;
    expires_at: string | null;
}

const TOKENS_ENDPOINT = '/api/auth/tokens';

/**
 * Turn a rejected api call into inline copy. 401 is the session boundary the
 * user can act on, so it gets its own message; every other status keeps the
 * server text (e.g. the validation message of a 422) when there is one.
 */
const describeError = (error: unknown, fallback: string): string => {
    if (typeof error !== 'object' || error === null) return fallback;
    const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (status === 401) return t`Deine Sitzung ist abgelaufen. Bitte melde dich neu an.`;
    const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
    return message || fallback;
};

export default function ApiTokensCard() {
    const { data, error, isLoading, mutate } = useSWR<ApiTokenListResponse>(TOKENS_ENDPOINT, fetcher);
    const { confirm } = useUI();
    const nameInputRef = useRef<HTMLInputElement | null>(null);
    const headingRef = useRef<HTMLHeadingElement | null>(null);
    const createdHeadingRef = useRef<HTMLHeadingElement | null>(null);
    const [nameOverride, setNameOverride] = useState<string | null>(null);
    const [createdToken, setCreatedToken] = useState<ApiTokenCreateResponse | null>(null);
    const [isCreating, setIsCreating] = useState(false);
    const [revokingId, setRevokingId] = useState<string | null>(null);
    const [createError, setCreateError] = useState<string | null>(null);
    const [revokeError, setRevokeError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    // The default name is server-owned (config/auth.php) and arrives with the
    // list; the input only holds what the user actually typed.
    const defaultName = data?.default_name ?? '';
    const name = nameOverride ?? defaultName;

    // AP-17 pattern from ShowOncePassword: focus the one-time heading, not the
    // copy button, so the polite token announcement is not raced by a focus
    // change. The heading only exists after the commit, which is why this cannot
    // live in the submit handler.
    useEffect(() => {
        if (!createdToken) return;
        createdHeadingRef.current?.focus();
    }, [createdToken]);

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault();
        const trimmedName = name.trim();
        if (!trimmedName) {
            setCreateError(t`Name ist erforderlich`);
            nameInputRef.current?.focus();
            return;
        }
        setIsCreating(true);
        setCreateError(null);
        setStatusMessage(null);

        // The mutation and the list revalidation are separate outcomes: a failed
        // refresh must not report the token itself as not created.
        let response: ApiTokenCreateResponse | null = null;
        try {
            response = await apiMutate<ApiTokenCreateResponse>(TOKENS_ENDPOINT, 'POST', { name: trimmedName });
        } catch (createFailure) {
            setCreateError(describeError(createFailure, t`Token konnte nicht erstellt werden.`));
            // The submit button was disabled while focused, so the browser has
            // already dropped focus to the body: bring it to the field to fix.
            nameInputRef.current?.focus();
        }
        setIsCreating(false);
        if (!response) return;

        setCreatedToken(response);
        setNameOverride(null);
        await mutate().catch(() => undefined);
    };

    const handleRevoke = async (token: ApiToken) => {
        const tokenName = token.name;
        const confirmed = await confirm({
            title: t`API-Token widerrufen?`,
            message: t`Der Token "${tokenName}" wird sofort ungültig. Das Lightroom-Plugin kann danach nicht mehr auf deine Daten zugreifen.`,
            confirmColor: 'error',
        });
        if (!confirmed) return;

        setRevokingId(token.id);
        setRevokeError(null);
        let revoked = false;
        try {
            await apiMutate(`${TOKENS_ENDPOINT}/${encodeURIComponent(token.id)}`, 'DELETE');
            revoked = true;
        } catch (revokeFailure) {
            setRevokeError(describeError(revokeFailure, t`Token konnte nicht widerrufen werden.`));
        }
        setRevokingId(null);
        // The focused trigger was disabled during the request and the row can
        // unmount on revalidation: park focus on the stable card heading.
        headingRef.current?.focus();
        if (revoked) {
            setStatusMessage(t`Token "${tokenName}" wurde widerrufen.`);
            // Same split as create: the token is gone server-side even when the
            // follow-up list refresh fails.
            await mutate().catch(() => undefined);
        }
    };

    const copyToken = async () => {
        if (!createdToken) return;
        // Clear first: a second copy writes the same text, and an unchanged
        // live region is not announced again.
        setStatusMessage(null);
        try {
            await navigator.clipboard.writeText(createdToken.token);
            setStatusMessage(t`Token kopiert`);
        } catch {
            setStatusMessage(t`Kopieren nicht möglich. Bitte markiere den Token und kopiere ihn manuell.`);
        }
    };

    const hideCreatedToken = () => {
        setCreatedToken(null);
        setStatusMessage(null);
        // The dismiss button unmounts itself: move focus back to a stable control.
        nameInputRef.current?.focus();
    };

    const tokens = data?.tokens ?? [];
    const createdTokenExpiry = createdToken?.expires_at ? formatDateToDE(createdToken.expires_at) : null;

    return (
        <div className="card bg-base-200 border border-base-300">
            <div className="card-body">
                <h2 ref={headingRef} tabIndex={-1} className="card-title text-2xl mb-2 flex items-center gap-2 outline-none">
                    <span className="iconify mdi--key-outline text-primary text-3xl" aria-hidden="true"></span>
                    <Trans>API-Tokens</Trans>
                </h2>
                <p className="text-sm opacity-70 mb-4 max-w-3xl">
                    <Trans>Persönliche Zugangstokens für das Lightroom-Plugin und andere API-Zugriffe. Behandle einen Token wie ein Passwort.</Trans>
                </p>

                {createdToken && (
                    // Keyed: a second creation remounts the alert, so the focus
                    // effect below moves to the new heading again.
                    <div key={createdToken.token} className="alert alert-warning shadow-sm mb-4" role="status">
                        <span className="iconify mdi--alert-outline text-xl" aria-hidden="true"></span>
                        <div className="flex-1">
                            <h3 ref={createdHeadingRef} tabIndex={-1} className="font-bold outline-none"><Trans>Neuer API-Token</Trans></h3>
                            <p className="text-sm mt-1">
                                <Trans>Dieser Token wird nur einmal angezeigt. Kopiere ihn jetzt und hinterlege ihn im Lightroom-Plugin – später kann er nicht erneut angezeigt werden.</Trans>
                            </p>
                            <code className="font-mono text-sm font-bold select-all break-all">{createdToken.token}</code>
                            {createdTokenExpiry && (
                                <p className="text-sm mt-1"><Trans>Gültig bis {createdTokenExpiry}</Trans></p>
                            )}
                            <div className="mt-2 flex flex-wrap gap-2">
                                <button type="button" className="btn btn-outline min-h-11" onClick={() => void copyToken()}>
                                    <span className="iconify mdi--content-copy" aria-hidden="true"></span>
                                    <Trans>Token kopieren</Trans>
                                </button>
                                <button type="button" className="btn btn-outline min-h-11" onClick={hideCreatedToken}>
                                    <Trans>Verstanden, ausblenden</Trans>
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* One persistent polite live region for copy feedback. It sits
                    outside the alert above so the status text is never a live
                    region nested in another one. */}
                <div role="status" aria-live="polite" data-testid="api-token-status" className="text-sm mb-2 min-h-5">
                    {statusMessage}
                </div>

                {error && (
                    <ErrorMessage
                        message={t`API-Tokens konnten nicht geladen werden.`}
                        onRetry={() => void mutate()}
                    />
                )}

                {!error && (
                    <>
                        {revokeError && (
                            <p role="alert" className="text-error-strong text-sm mb-2 flex items-center gap-1">
                                <span className="iconify mdi--alert-circle" aria-hidden="true"></span>
                                {revokeError}
                            </p>
                        )}
                        {/* The table scrolls horizontally on narrow viewports;
                            tabIndex makes that scroll container reachable by
                            keyboard (WCAG 2.1.1), the label names it. */}
                        <div className="overflow-x-auto rounded-box border border-base-300 mb-4" tabIndex={0} role="region" aria-label={t`API-Tokens-Tabelle`}>
                            <table className="table table-zebra w-full" aria-busy={isLoading}>
                                <thead className="bg-base-200">
                                    <tr>
                                        <th><Trans>Name</Trans></th>
                                        <th><Trans>Erstellt</Trans></th>
                                        <th><Trans>Zuletzt benutzt</Trans></th>
                                        <th><Trans>Ablauf</Trans></th>
                                        <th className="text-right"><Trans>Aktionen</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {isLoading && (
                                        <tr>
                                            <td colSpan={5} className="py-8 text-center">
                                                <span className="loading loading-spinner text-primary" aria-hidden="true"></span>
                                                <span className="ml-2"><Trans>API-Tokens werden geladen…</Trans></span>
                                            </td>
                                        </tr>
                                    )}
                                    {!isLoading && tokens.map(token => {
                                        const tokenName = token.name;
                                        return (
                                            <tr key={token.id}>
                                                <td className="font-bold">{tokenName}</td>
                                                <td>{token.created_at ? formatDateToDE(token.created_at) : '–'}</td>
                                                <td>{token.last_used_at ? formatDateToDE(token.last_used_at) : t`Noch nie`}</td>
                                                <td>{token.expires_at ? formatDateToDE(token.expires_at) : t`Unbegrenzt`}</td>
                                                <td className="text-right">
                                                    {/* Neutral outline keeps a high-contrast border; the
                                                        destructive meaning is carried by the strong error text. */}
                                                    <button
                                                        type="button"
                                                        className="btn btn-sm btn-outline min-h-11 text-error-strong hover:text-error-strong focus-visible:text-error-strong"
                                                        aria-label={t`Token "${tokenName}" widerrufen`}
                                                        disabled={revokingId === token.id}
                                                        onClick={() => void handleRevoke(token)}
                                                    >
                                                        {revokingId === token.id
                                                            ? <span className="loading loading-spinner loading-sm" aria-hidden="true"></span>
                                                            : <Trans>Widerrufen</Trans>}
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    {!isLoading && tokens.length === 0 && (
                                        <tr>
                                            <td colSpan={5} className="py-10">
                                                <div className="flex flex-col items-center gap-2 opacity-60">
                                                    <span className="iconify mdi--key-remove text-3xl" aria-hidden="true"></span>
                                                    <span className="text-sm font-medium"><Trans>Noch keine API-Tokens erstellt.</Trans></span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                <form onSubmit={handleCreate} className="bg-base-200/50 p-4 rounded-box border border-base-300 grid grid-cols-1 sm:grid-cols-2 gap-4" noValidate>
                    <div className="form-control w-full">
                        <label className="label py-1" htmlFor="api-token-name">
                            <span className="label-text text-sm font-bold"><Trans>Name</Trans></span>
                        </label>
                        <input
                            ref={nameInputRef}
                            id="api-token-name"
                            type="text"
                            placeholder={defaultName}
                            value={name}
                            onChange={event => {
                                setNameOverride(event.target.value);
                                if (createError) setCreateError(null);
                            }}
                            className={`input input-bordered w-full ${createError ? 'input-error' : ''}`}
                            aria-invalid={createError ? true : undefined}
                            aria-describedby={createError ? 'api-token-name-error' : undefined}
                            required
                        />
                        {createError && (
                            <span id="api-token-name-error" role="alert" className="text-error-strong text-sm mt-1 flex items-center gap-1">
                                <span className="iconify mdi--alert-circle" aria-hidden="true"></span>
                                {createError}
                            </span>
                        )}
                    </div>
                    <div className="form-control w-full">
                        <div className="label py-1" aria-hidden="true"><span className="label-text text-sm">&nbsp;</span></div>
                        <button type="submit" disabled={isCreating} aria-busy={isCreating} className="btn btn-primary w-full">
                            <span className="iconify mdi--plus" aria-hidden="true"></span>
                            <Trans>Token erstellen</Trans>
                            {isCreating && <span className="loading loading-spinner loading-sm" aria-hidden="true"></span>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

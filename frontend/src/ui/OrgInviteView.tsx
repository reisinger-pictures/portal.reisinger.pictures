import { useEffect, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from './components/ErrorMessage';
import PasswordInput from './components/PasswordInput';
import { useSWRConfig } from 'swr';
import { useNavigate, useParams } from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { apiMutate } from '../api';
import { useAuth } from '../logic/useAuth';

interface OrgInviteLookupResponse {
    org_name: string;
    email: string;
    expires_at: string | null;
}

export default function OrgInviteView() {
    const { token: routeToken } = useParams<{ token: string }>();
    const token = routeToken ?? null;
    const navigate = useNavigate();
    const { mutate } = useSWRConfig();
    const { user, isLoading: authLoading } = useAuth();

    const [loading, setLoading] = useState(true);
    const [resolvedToken, setResolvedToken] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [orgName, setOrgName] = useState('');
    const [email, setEmail] = useState('');
    const [expirationError, setExpirationError] = useState('');
    const [confirmed, setConfirmed] = useState(false);

    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    // OR-01: a logged-in join switches the account's organization (the server
    // replaces org-scoped roles with the destination default), so it needs an
    // explicit confirmation step instead of redeeming on the first click.
    const [showSwitchConfirmation, setShowSwitchConfirmation] = useState(false);
    // Fallback name lookup for sessions that carry an org id without a name
    // (#429 usually supplies `org_name` directly); without either, the
    // confirmation keeps its generic warning text.
    const [resolvedCurrentOrg, setResolvedCurrentOrg] = useState<{ orgId: string; name: string } | null>(null);
    const [acceptPrivacy, setAcceptPrivacy] = useState(false);
    // Monotonic signal: every join attempt hides the revealed password.
    const [submitCount, setSubmitCount] = useState(0);

    useEffect(() => {
        if (!token) return;

        // The invite lookup is public; only the redeem mutation is session-aware.
        const requestToken = token;
        const controller = new AbortController();
        let cancelled = false;

        const loadInvite = async () => {
            try {
                const res = await fetch('/api/org-invites/' + requestToken, {
                    headers: { 'Accept': 'application/json' },
                    signal: controller.signal
                });
                if (cancelled || controller.signal.aborted) return;
                if (res.status === 410) {
                    const data: unknown = await res.json();
                    if (cancelled || controller.signal.aborted) return;
                    if (typeof data === 'object' && data !== null && 'expired' in data && data.expired === true) {
                        setOrgName('');
                        setEmail('');
                        setExpirationError(t`Diese Einladung ist abgelaufen.`);
                        setResolvedToken(requestToken);
                        setConfirmed(false);
                        setShowSwitchConfirmation(false);
                        setIsSubmitting(false);
                        setError('');
                        setLoading(false);
                        return;
                    }
                }
                if (!res.ok) throw new Error(t`Dieser Einladungslink ist ungültig.`);
                const data = await res.json() as OrgInviteLookupResponse;
                if (cancelled || controller.signal.aborted) return;
                setOrgName(data.org_name);
                setEmail(data.email);
                const expiresAt = data.expires_at ?? null;
                const expirationTimestamp = expiresAt === null ? null : Date.parse(expiresAt);
                setExpirationError(expirationTimestamp === null
                    ? ''
                    : Number.isNaN(expirationTimestamp)
                        ? t`Dieser Einladungslink ist ungültig.`
                        : expirationTimestamp <= Date.now()
                            ? t`Diese Einladung ist abgelaufen.`
                            : '');
                setResolvedToken(requestToken);
                setConfirmed(false);
                setShowSwitchConfirmation(false);
                setIsSubmitting(false);
                setError('');
                setLoading(false);
            } catch (err: unknown) {
                if (cancelled || controller.signal.aborted) return;
                setOrgName('');
                setEmail('');
                setExpirationError('');
                setResolvedToken(requestToken);
                setConfirmed(false);
                setShowSwitchConfirmation(false);
                setIsSubmitting(false);
                setError(err instanceof Error ? err.message : String(err));
                setLoading(false);
            }
        };

        void loadInvite();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [token]);

    // Resolve the logged-in account's current organization name when the
    // session exposes it (#429: every member carries their own `org_id`/
    // `org_name`; org admins additionally carry `org_scope.org_id`). Any
    // failure keeps the generic confirmation wording — the switch warning
    // itself never depends on this lookup succeeding.
    const currentOrgId = user?.org_scope?.org_id ?? user?.org_id ?? null;
    const sessionOrgName = user?.org_name ?? '';
    useEffect(() => {
        if (!currentOrgId || sessionOrgName) return;
        const controller = new AbortController();
        let cancelled = false;
        const loadCurrentOrg = async () => {
            try {
                const res = await fetch('/api/management/orgs/' + currentOrgId, {
                    headers: { 'Accept': 'application/json' },
                    signal: controller.signal
                });
                if (cancelled || controller.signal.aborted || !res.ok) return;
                const data = await res.json() as { name?: unknown };
                if (cancelled || controller.signal.aborted) return;
                if (typeof data.name === 'string') setResolvedCurrentOrg({ orgId: currentOrgId, name: data.name });
            } catch {
                // Generic wording stays; nothing else to surface here.
            }
        };
        void loadCurrentOrg();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [currentOrgId, sessionOrgName]);

    const currentOrgName = sessionOrgName || (resolvedCurrentOrg?.orgId === currentOrgId && currentOrgId ? resolvedCurrentOrg.name : '');
    const loggedInEmail = user?.email ?? '';
    const handleJoin = async () => {
        setError('');
        setIsSubmitting(true);
        setSubmitCount(count => count + 1);
        try {
            await apiMutate('/api/org-invites/redeem', 'POST', {
                token, accept_privacy: true,
                ...(user ? {} : { name, password })
            });
            await mutate(() => true, undefined, { revalidate: true });
            navigate('/', { replace: true });
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t`Fehler beim Beitreten.`);
            setIsSubmitting(false);
        }
    };

    const handleConfirm = () => {
        if (user) {
            // Never redeem silently for a logged-in account: the server
            // switches the organization and replaces org-scoped roles.
            setShowSwitchConfirmation(true);
        } else {
            setConfirmed(true);
        }
    };

    if (!token) {
        return (
            <PageLayout>
                <div className="flex h-full items-center justify-center p-4">
                <ErrorMessage message={t`Dieser Einladungslink ist ungültig.`} className="max-w-md shadow-lg mx-auto"/>
                </div>
            </PageLayout>
        );
    }

    if (loading || authLoading || resolvedToken !== token) {
        return (
            <PageLayout>
                <div className="flex h-full items-center justify-center">
                    <span className="loading loading-spinner loading-lg text-primary"></span>
                </div>
            </PageLayout>
        );
    }

    if (error && !orgName) {
        return (
            <PageLayout>
                <div className="flex h-full items-center justify-center p-4">
                    <ErrorMessage message={error} className="max-w-md shadow-lg mx-auto" />
                </div>
            </PageLayout>
        );
    }

    if (expirationError !== '') {
        return (
            <PageLayout>
                <div className="flex h-full items-center justify-center p-4">
                    <ErrorMessage message={expirationError} className="max-w-md shadow-lg mx-auto" />
                </div>
            </PageLayout>
        );
    }

    if (confirmed && !user) {
        return (
            <PageLayout>
                <div className="flex h-full items-center justify-center p-4">
                    <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                        <div className="card-body">
                            <h2 className="card-title text-2xl mb-1"><Trans>Account erstellen</Trans></h2>
                            <p className="text-base-content/70 mb-4">
                                <Trans>Du bist dabei, <strong>{orgName}</strong> beizutreten. Erstelle deinen Account, um fortzufahren.</Trans>
                            </p>
                            {error && <ErrorMessage message={error} className="mb-4" />}
                            <form onSubmit={e => { e.preventDefault(); handleJoin(); }} className="grid grid-cols-1 gap-4">
                                <div className="form-control">
                                    <label className="label"><span className="label-text font-bold"><Trans>Deine E-Mail</Trans></span></label>
                                    <input type="email" disabled value={email} className="input input-bordered opacity-70 cursor-not-allowed" />
                                </div>
                                <div className="form-control">
                                    <label className="label"><span className="label-text font-bold"><Trans>Dein Name</Trans></span></label>
                                    <input type="text" required value={name} onChange={e => setName(e.target.value)} className="input input-bordered" placeholder={t`z.B. Maria Muster`} autoFocus />
                                </div>
                                <div className="form-control pt-2">
                                    <label className="label"><span className="label-text font-bold"><Trans>Passwort festlegen</Trans></span></label>
                                    <PasswordInput required minLength={8} value={password} resetKey={submitCount} onChange={e => setPassword(e.target.value)} />
                                    <span className="label-text-alt opacity-70 mt-1">{t`Mindestens 8 Zeichen`}</span>
                                </div>
                                <div className="form-control mt-4 mb-2">
                                    <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                        <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                        <span className="label-text text-sm leading-tight">
                                            <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                        </span>
                                    </label>
                                </div>
                                <div className="form-control mt-6">
                                    <button type="submit" className="btn btn-primary w-full text-lg" disabled={isSubmitting}>
                                        {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Account aktivieren & Beitreten</Trans>}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            </PageLayout>
        );
    }

    return (
        <PageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                    <div className="card-body">
                        <h2 className="card-title text-2xl mb-1"><Trans>Einladung zu Organisation</Trans></h2>

                        <div className="bg-base-200 rounded-box p-4 my-4 text-center">
                            <p className="text-lg font-bold">{orgName}</p>
                        </div>

                        <p className="text-base-content/70 mb-4">
                            <Trans>Du wurdest eingeladen, der Organisation <strong>{orgName}</strong> beizutreten.</Trans>
                        </p>

                        {user && (
                            <div className="bg-base-200 rounded-box p-3 mb-4 text-sm" data-testid="org-invite-logged-in-account">
                                <Trans>Du bist als <strong>{loggedInEmail}</strong> angemeldet.</Trans>
                            </div>
                        )}

                        <ul className="list-disc list-inside text-sm text-base-content/70 space-y-1 mb-4">
                            <li><Trans>Du erhältst Zugriff auf freigeschaltete Galerien</Trans></li>
                            <li><Trans>Deine Bestellungen können über die Organisation abgerechnet werden</Trans></li>
                            <li><Trans>Org-Administratoren sehen deine Bestellungen</Trans></li>
                        </ul>

                        <div className="form-control mb-4">
                            <label className="label"><span className="label-text font-bold"><Trans>E-Mail</Trans></span></label>
                            <input type="email" disabled value={email} className="input input-bordered opacity-70 cursor-not-allowed" />
                        </div>

                        {error && <ErrorMessage message={error} className="mb-4" />}

                        {user && showSwitchConfirmation && (
                            <div className="alert alert-warning mb-4" role="alert" data-testid="org-switch-confirmation">
                                <div>
                                    <p className="font-bold mb-1"><Trans>Organisation wechseln?</Trans></p>
                                    <p className="text-sm">
                                        {currentOrgName && currentOrgName !== orgName
                                            ? t`Du bist als ${loggedInEmail} angemeldet. Mit dem Beitritt zu ${orgName} verlässt du ${currentOrgName} und verlierst deine Rechte in dieser Organisation. Deine organisationsbezogenen Rollen werden durch die Standardrolle von ${orgName} ersetzt.`
                                            : currentOrgName
                                                ? t`Du bist als ${loggedInEmail} angemeldet. Du gehörst bereits zu ${orgName} — mit dem Beitritt ändert sich deine Organisation nicht.`
                                                : t`Du bist als ${loggedInEmail} angemeldet. Mit dem Beitritt zu ${orgName} wirst du Mitglied dieser Organisation. Falls du bereits einer anderen Organisation angehörst, verlässt du sie und verlierst deine Rechte dort; deine organisationsbezogenen Rollen werden durch die Standardrolle von ${orgName} ersetzt.`}
                                    </p>
                                </div>
                            </div>
                        )}

                        {user && showSwitchConfirmation ? (
                            <div className="flex gap-3">
                                <button className="btn btn-outline flex-1" onClick={() => setShowSwitchConfirmation(false)} disabled={isSubmitting}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button className="btn btn-primary flex-1" onClick={handleJoin} disabled={isSubmitting}>
                                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Organisation wechseln und beitreten</Trans>}
                                </button>
                            </div>
                        ) : (
                            <div className="flex gap-3">
                                <button className="btn btn-outline flex-1" onClick={() => navigate('/', { replace: true })}>
                                    <Trans>Ablehnen</Trans>
                                </button>
                                <button className="btn btn-primary flex-1" onClick={handleConfirm} disabled={isSubmitting}>
                                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Beitreten & Fortfahren</Trans>}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </PageLayout>
    );
}

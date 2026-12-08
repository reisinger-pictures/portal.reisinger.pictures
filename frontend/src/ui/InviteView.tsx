import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from './components/ErrorMessage';
import PasswordInput from './components/PasswordInput';
import { useSWRConfig } from 'swr';
import {useNavigate, useParams} from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { useAuth } from '../logic/useAuth';
import { apiMutate } from '../api';
import { RedeemInviteResponse } from '../api';

interface InviteLookupResponse {
    gallery_name: string;
    requires_password: boolean;
    invite_name?: string;
}

export default function InviteView() {
    const {token: routeToken} = useParams<{ token: string }>();
    const token = routeToken ?? null;
    const navigate = useNavigate();
    const { mutate } = useSWRConfig();
    const { user, isLoading: authLoading } = useAuth();
    // A transient guest is authenticated for gallery access, but must not be
    // treated as a registered user by the automatic redemption path. Keeping
    // the identity as a primitive also prevents a harmless auth-cache refresh
    // from cancelling an in-flight redemption.
    const isRegisteredUser = user?.guest_id === null;
    const userId = user?.id ?? null;
    const autoRedeemStartedRef = useRef(false);
    const autoRedeemAbortRef = useRef<AbortController | null>(null);
    const [autoRedeeming, setAutoRedeeming] = useState(false);

    const [loading, setLoading] = useState(true);
    const [resolvedToken, setResolvedToken] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [galleryName, setGalleryName] = useState('');
    const [requiresPassword, setRequiresPassword] = useState(false);
    const [inviteName, setInviteName] = useState('');
    const [regSuccess, setRegSuccess] = useState('');

    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [acceptPrivacy, setAcceptPrivacy] = useState(false);
    // Monotonic signal: every submit hides the revealed gallery password.
    const [submitCount, setSubmitCount] = useState(0);

    useEffect(() => {
        if (!token) return;

        // The invite lookup is a public token endpoint, not an authenticated
        // portal request; the redeem mutation below uses apiMutate.
        const requestToken = token;
        const controller = new AbortController();
        let cancelled = false;
        autoRedeemStartedRef.current = false;

        const loadInvite = async () => {
            try {
                const res = await fetch('/api/invites/' + requestToken, {
                    headers: {'Accept': 'application/json'},
                    signal: controller.signal
                });
                if (cancelled || controller.signal.aborted) return;
                if (!res.ok) throw new Error(t`Dieser Einladungslink ist ungültig oder abgelaufen.`);
                const data = await res.json() as InviteLookupResponse;
                if (cancelled || controller.signal.aborted) return;
                setGalleryName(data.gallery_name);
                setRequiresPassword(data.requires_password);
                setInviteName(data.invite_name || '');
                setRegSuccess('');
                setAutoRedeeming(false);
                setResolvedToken(requestToken);
                setError('');
                setLoading(false);
            } catch (err: unknown) {
                if (cancelled || controller.signal.aborted) return;
                setGalleryName('');
                setRequiresPassword(false);
                setInviteName('');
                setRegSuccess('');
                setAutoRedeeming(false);
                setResolvedToken(requestToken);
                setError(err instanceof Error ? err.message : String(err));
                setLoading(false);
            }
        };

        void loadInvite();
        return () => {
            cancelled = true;
            controller.abort();
            if (autoRedeemAbortRef.current) {
                autoRedeemAbortRef.current.abort();
                autoRedeemAbortRef.current = null;
            }
        };
    }, [token]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setSubmitCount(count => count + 1);

        try {
            const data = await apiMutate<RedeemInviteResponse>('/api/invites/redeem', 'POST', {
                token,
                name: name || null,
                email: email || null,
                password: password || null,
                accept_privacy: acceptPrivacy
            });
            if (data.requires_mail_verification) {
                setRegSuccess(data.message || t`Registrierung erfolgreich. Bitte bestätige deine E-Mail.`);
                return;
            }

            // SWR anweisen, die User-Session frisch zu laden
            await mutate('/api/auth/me', undefined, { revalidate: true });
            
            navigate('/' + data.full_path, {replace: true});
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : String(err));
        }
    };

    
    useEffect(() => {
        // Auto-redeem only for a registered user after the public invite lookup;
        // transient guests must explicitly submit the privacy form themselves.
        if (loading || authLoading || !token || resolvedToken !== token || userId === null || !isRegisteredUser || !galleryName || requiresPassword || error || autoRedeemStartedRef.current) {
            return;
        }

        autoRedeemStartedRef.current = true;
        const controller = new AbortController();
        autoRedeemAbortRef.current = controller;
        let cancelled = false;

        const autoRedeem = async () => {
            // Keep the state transition asynchronous, as required by the
            // effect rules, and do not start a request after cleanup.
            await Promise.resolve();
            if (cancelled || controller.signal.aborted) return;

            setAutoRedeeming(true);
            try {
                const resData = await apiMutate<RedeemInviteResponse>('/api/invites/redeem', 'POST', {
                    token,
                    accept_privacy: true
                }, {signal: controller.signal});
                if (cancelled || controller.signal.aborted) return;

                if (resData.full_path) {
                    // The redeem response already installed the new auth cookies.
                    // Navigate first so an unrelated, slow SWR revalidation cannot
                    // leave the invite route mounted after a successful redemption.
                    navigate('/' + resData.full_path, {replace: true});
                    await mutate('/api/auth/me', undefined, {revalidate: true});
                } else {
                    setAutoRedeeming(false);
                    autoRedeemStartedRef.current = false;
                }
            } catch (err: unknown) {
                if (cancelled || controller.signal.aborted) return;
                console.error("Auto-redeem failed", err);
                setError(t`Automatischer Beitritt fehlgeschlagen. Bitte manuell versuchen.`);
                setAutoRedeeming(false);
                autoRedeemStartedRef.current = false;
            }
        };

        void autoRedeem();
        return () => {
            cancelled = true;
            controller.abort();
            if (autoRedeemAbortRef.current === controller) {
                autoRedeemAbortRef.current = null;
            }
        };
    }, [loading, authLoading, resolvedToken, userId, isRegisteredUser, galleryName, requiresPassword, error, token, navigate, mutate]);

    if (!token) {
        return <PageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <ErrorMessage message={t`Dieser Einladungslink ist ungültig oder abgelaufen.`} className="max-w-md shadow-lg mx-auto"/>
            </div>
        </PageLayout>;
    }

    if (loading || authLoading || resolvedToken !== token || (autoRedeeming && user && galleryName && !requiresPassword && !error)) return <PageLayout>
        <div className="flex h-full items-center justify-center"><span
            className="loading loading-spinner loading-lg text-primary"></span></div>
    </PageLayout>;

    if (error && !galleryName) return (
        <PageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <ErrorMessage message={error} className="max-w-md shadow-lg mx-auto" />
            </div>
        </PageLayout>
    );

    return (
        <PageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                    <div className="card-body">
                        <h2 className="card-title text-2xl mb-1"><Trans>Willkommen zur Fotoauswahl</Trans></h2>
                        <p className="text-base-content/70 mb-6"><Trans>Galerie:</Trans><strong>{galleryName}</strong></p>

                        {error && <ErrorMessage message={error} className="mb-4" />}

                        {regSuccess && (
                        <div className="alert alert-success shadow-sm mb-4">
                            <span className="iconify mdi--check-circle text-xl"></span>
                            <span>{regSuccess}</span>
                        </div>
                    )}
                                    {!regSuccess && inviteName && !requiresPassword ? (
                            <form onSubmit={handleSubmit}>
                                <div className="form-control mt-4 mb-4">
                                <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                    <span className="label-text text-sm leading-tight">
                                        <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                    </span>
                                </label>
                            </div>
                            <div className="form-control">
                                <button type="submit" className="btn btn-primary w-full text-lg"><Trans>Weiter als {inviteName}</Trans></button>
                            </div>
                        </form>
                    ) : (
                        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4">
                            {!regSuccess && !inviteName && (
                                <>
                                    <div className="form-control">
                                        <label className="label">                                            <span
                                            className="label-text font-bold"><Trans>Dein Name</Trans></span></label>
                                        <input type="text" required value={name}
                                               onChange={e => setName(e.target.value)}
                                                className="input input-bordered" placeholder={t`z.B. Maria Muster`}/>
                                    </div>
                                    <div className="form-control">
                                        <label className="label">                                            <span
                                            className="label-text font-bold"><Trans>Deine E-Mail</Trans></span></label>
                                        <input type="email" required value={email}
                                               onChange={e => setEmail(e.target.value)}
                                                className="input input-bordered" placeholder={t`maria@beispiel.de`}/>
                                    </div>
                                </>
                            )}

                            {inviteName && requiresPassword && (
                                <p className="text-sm opacity-70"><Trans>Hallo <strong>{inviteName}</strong>, bitte gib das Galerie-Passwort ein.</Trans></p>
                            )}

                            {requiresPassword && (
                                <div className="form-control pt-2">
                                    <label className="label"><span
                                        className="label-text font-bold text-warning"><Trans>Galerie-Passwort</Trans></span></label>
                                    <PasswordInput required value={password} resetKey={submitCount}
                                                   onChange={e => setPassword(e.target.value)}
                                                   className="input-warning"/>
                                </div>
                            )}

                            <div className="form-control mt-4 mb-2">
                                <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                    <span className="label-text text-sm leading-tight">
                                        <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                    </span>
                                </label>
                                </div>
                                <div className="form-control mt-6">
                                    <button type="submit" className="btn btn-primary w-full text-lg">
                                        {inviteName ? t`Weiter als ${inviteName}` : t`Galerie öffnen`}
                                    </button>
                                </div>
                            </form>
                        )}
                    </div>
                </div>
            </div>
        </PageLayout>
    );
}
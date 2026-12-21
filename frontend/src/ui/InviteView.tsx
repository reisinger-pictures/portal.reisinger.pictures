import { useEffect, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from './components/ErrorMessage';
import PasswordInput from './components/PasswordInput';
import { useSWRConfig } from 'swr';
import {useNavigate, useParams} from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { useAuth } from '../logic/useAuth';
import { isRegisteredUser as sessionIsRegisteredUser } from '../logic/identity';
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
    // A transient guest is authenticated for gallery access, but must still
    // complete the same explicit invite confirmation as an anonymous visitor.
    const isRegisteredUser = sessionIsRegisteredUser(user);
    const registeredEmail = user?.email ?? '';
    const [isSubmitting, setIsSubmitting] = useState(false);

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
                setAcceptPrivacy(false);
                setIsSubmitting(false);
                setResolvedToken(requestToken);
                setError('');
                setLoading(false);
            } catch (err: unknown) {
                if (cancelled || controller.signal.aborted) return;
                setGalleryName('');
                setRequiresPassword(false);
                setInviteName('');
                setRegSuccess('');
                setAcceptPrivacy(false);
                setIsSubmitting(false);
                setResolvedToken(requestToken);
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

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setSubmitCount(count => count + 1);
        setIsSubmitting(true);

        try {
            const payload = isRegisteredUser
                ? {
                    token,
                    ...(requiresPassword ? {password: password || null} : {}),
                    accept_privacy: acceptPrivacy,
                }
                : {
                    token,
                    name: name || null,
                    email: email || null,
                    password: password || null,
                    accept_privacy: acceptPrivacy,
                };
            const data = await apiMutate<RedeemInviteResponse>('/api/invites/redeem', 'POST', payload);
            if (data.requires_mail_verification) {
                setRegSuccess(data.message || t`Registrierung erfolgreich. Bitte bestätige deine E-Mail.`);
                return;
            }

            // SWR anweisen, die User-Session frisch zu laden
            await mutate('/api/auth/me', undefined, { revalidate: true });
            
            navigate('/' + data.full_path, {replace: true});
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setIsSubmitting(false);
        }
    };

    if (!token) {
        return <PageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <ErrorMessage message={t`Dieser Einladungslink ist ungültig oder abgelaufen.`} className="max-w-md shadow-lg mx-auto"/>
            </div>
        </PageLayout>;
    }

    if (loading || authLoading || resolvedToken !== token) return <PageLayout>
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
                    {!regSuccess && isRegisteredUser && (
                        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4">
                            <p className="text-sm opacity-80">
                                {requiresPassword
                                    ? <Trans>Du bist als <strong>{registeredEmail}</strong> angemeldet. Gib das Galerie-Passwort ein und bestätige die Datenschutzerklärung, bevor du die Galerie öffnest.</Trans>
                                    : <Trans>Du bist als <strong>{registeredEmail}</strong> angemeldet. Bestätige die Datenschutzerklärung, bevor du die Galerie öffnest.</Trans>}
                            </p>
                            {requiresPassword && (
                                <div className="form-control">
                                    <label className="label"><span className="label-text font-bold text-warning"><Trans>Galerie-Passwort</Trans></span></label>
                                    <PasswordInput required value={password} resetKey={submitCount} onChange={e => setPassword(e.target.value)} className="input-warning" />
                                </div>
                            )}
                            <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                <span className="label-text text-sm leading-tight">
                                    <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                </span>
                            </label>
                            <button type="submit" className="btn btn-primary w-full text-lg" disabled={isSubmitting}>
                                {isSubmitting
                                    ? <span className="loading loading-spinner"></span>
                                    : requiresPassword
                                        ? <Trans>Galerie öffnen</Trans>
                                        : <Trans>Einladung annehmen & Galerie öffnen</Trans>}
                            </button>
                        </form>
                    )}
                    {!regSuccess && !isRegisteredUser && inviteName && !requiresPassword ? (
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
                                <button type="submit" className="btn btn-primary w-full text-lg" disabled={isSubmitting}>
                                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Weiter als {inviteName}</Trans>}
                                </button>
                            </div>
                        </form>
                    ) : !regSuccess && !isRegisteredUser ? (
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
                                    <button type="submit" className="btn btn-primary w-full text-lg" disabled={isSubmitting}>
                                        {isSubmitting ? <span className="loading loading-spinner"></span> : inviteName ? t`Weiter als ${inviteName}` : t`Galerie öffnen`}
                                    </button>
                            </div>
                            </form>
                    ) : null}
                    </div>
                </div>
            </div>
        </PageLayout>
    );
}

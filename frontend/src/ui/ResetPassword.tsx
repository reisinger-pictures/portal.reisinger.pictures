import { useEffect, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import ErrorMessage from './components/ErrorMessage';
import PasswordInput from './components/PasswordInput';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSWRConfig } from 'swr';
import { apiMutate, csrfHeaders } from '../api';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

const createResetSchema = () => z.object({
    password: z.string().min(8, t`Das Passwort muss mindestens 8 Zeichen lang sein.`),
    passwordConfirm: z.string()
}).refine((data) => data.password === data.passwordConfirm, {
    message: t`Die Passwörter stimmen nicht überein.`,
    path: ["passwordConfirm"],
});

type ResetFormValues = z.infer<ReturnType<typeof createResetSchema>>;

export default function ResetPassword() {
    "use no memo";
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const email = searchParams.get('email');
    const navigate = useNavigate();
    const { mutate } = useSWRConfig();

    const [globalError, setGlobalError] = useState('');
    const resetSchema = createResetSchema();

    const {
        register,
        handleSubmit,
        formState: { errors, isSubmitting, submitCount }
    } = useForm<ResetFormValues>({
        resolver: zodResolver(resetSchema)
    });

    useEffect(() => {
        // Sicherheitsmaßnahme: Eventuell hängengebliebene Cookies/Sessions serverseitig löschen,
        // bevor das Passwort-Reset-Formular abgeschickt wird. This is deliberately
        // best-effort: a non-OK logout is surfaced, but does not make the reset
        // request itself unavailable.
        //
        // KZ-03: the typical visitor arriving from the mailed reset link is a
        // guest without any session, so the logout correctly answers 401.
        // "Already logged out" is exactly the target state of this reset —
        // treat 401 as success and stay silent. Only genuine server failures
        // (and not a thrown network error, which the reset submit surfaces
        // itself) are shown. Like `useAuth.logout`, the POST carries an
        // empty JSON body plus CSRF headers so the mutation boundary does
        // not answer 415 for a body-less POST.
        const controller = new AbortController();
        let cancelled = false;

        const resetSession = async () => {
            try {
                const response = await fetch('/api/auth/logout', {
                    method: 'POST',
                    headers: {'Accept': 'application/json', 'Content-Type': 'application/json', ...csrfHeaders()},
                    credentials: 'include',
                    body: '{}',
                    signal: controller.signal
                });
                if (cancelled || controller.signal.aborted) return;
                if (!response.ok && response.status !== 401) {
                    setGlobalError(t`Session konnte nicht zurückgesetzt werden.`);
                }
            } catch {
                if (cancelled || controller.signal.aborted) return;
                // Best-effort only: stay silent — a network failure here must
                // not alarm a guest who has no session to reset.
            }
        };

        void resetSession();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, []);

    const onSubmit = async (data: ResetFormValues) => {
        setGlobalError('');

        try {
            await apiMutate('/api/auth/reset-password', 'POST', { email, token, password: data.password });
            
            // Durch das mutieren der SWR Route weiß die App, dass sie nun eingeloggt ist.
            await mutate(() => true, undefined, { revalidate: true });
            
            // Redirect ins Dashboard
            navigate('/', { replace: true });
        } catch (err: unknown) {
            setGlobalError(err instanceof Error ? err.message : t`Fehler beim Setzen des Passworts. Evtl. ist der Link abgelaufen.`);
        }
    };

    if (!token || !email) {
        // Without the mailed token this entry point cannot start a reset on
        // its own — it explains that and offers both the way back to the
        // login and the forgot-password page, which mails a new link.
        return (
            <main className="flex min-h-dvh items-center justify-center bg-base-200 p-4">
                <div className="card w-full max-w-sm bg-base-100 shadow-2xl">
                    <div className="card-body items-center text-center">
                        <p role="alert" className="font-semibold text-error"><Trans>Ungültiger Link. Token oder E-Mail fehlen.</Trans></p>
                        <p className="text-sm opacity-70"><Trans>Ein neues Passwort kannst du nur über den persönlichen Link aus deiner E-Mail setzen. Ohne einen solchen Link kannst du hier kein neues Passwort vergeben.</Trans></p>
                        <Link to="/passwort-vergessen" className="link link-primary inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold"><Trans>Passwort vergessen? Neuen Link anfordern</Trans></Link>
                        <Link to="/" className="btn btn-primary mt-2 min-h-11 w-full"><Trans>Zum Login</Trans></Link>
                    </div>
                </div>
            </main>
        );
    }

    return (
        <div className="flex h-screen items-center justify-center bg-base-200 p-4">
            <div className="card w-full max-w-sm bg-base-100 shadow-2xl">
                <div className="card-body">
                    <h2 className="card-title text-2xl font-bold mb-2 text-primary"><Trans>Konto einrichten</Trans></h2>
                    <p className="text-sm opacity-70 mb-4"><Trans>Setze ein neues Passwort für den Account <strong>{email}</strong>.</Trans></p>

                    {globalError && <ErrorMessage message={globalError} className="mb-4" />}

                    <form onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 gap-4">
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Neues Passwort</Trans></span></label>
                            <PasswordInput
                                resetKey={submitCount}
                                {...register('password')}
                                className={errors.password ? 'input-error' : ''}
                            />
                            {errors.password && <span className="text-error text-sm mt-1">{errors.password.message}</span>}
                        </div>
                        
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Passwort bestätigen</Trans></span></label>
                            <PasswordInput
                                resetKey={submitCount}
                                {...register('passwordConfirm')}
                                className={errors.passwordConfirm ? 'input-error' : ''}
                            />
                            {errors.passwordConfirm && <span className="text-error text-sm mt-1">{errors.passwordConfirm.message}</span>}
                        </div>
                        
                        <div className="form-control mt-6">
                            <button type="submit" className="btn btn-primary w-full" disabled={isSubmitting}>
                                {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Passwort speichern & Anmelden</Trans>}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
}

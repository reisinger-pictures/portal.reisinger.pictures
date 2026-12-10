import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'react-router-dom';
import { useAuth } from '../../logic/useAuth';
import PasswordInput from './PasswordInput';

const createLoginSchema = () => z.object({
    email: z.string().email(t`Ungültige E-Mail-Adresse`),
    password: z.string().min(1, t`Passwort erforderlich`)
});
type LoginFormValues = z.infer<ReturnType<typeof createLoginSchema>>;

export default function SidebarLoginForm() {
    "use no memo";
    const loginSchema = createLoginSchema();
    const { login } = useAuth();
    const [authError, setAuthError] = useState('');
    const { register, handleSubmit, formState: { errors, isSubmitting, submitCount } } = useForm<LoginFormValues>({
        resolver: zodResolver(loginSchema)
    });

    const onSubmit = async (data: LoginFormValues) => {
        setAuthError('');
        try {
            await login(data.email, data.password);
        } catch (err: unknown) {
            // useAuth already maps the backend message (401/403/throttle) onto
            // `err.message`; keep that distinction instead of collapsing every
            // failure into one generic sentence.
            setAuthError(err instanceof Error && err.message ? err.message : t`Login fehlgeschlagen.`);
        }
    };

    const emailErrorId = 'sidebar-login-email-error';
    const passwordErrorId = 'sidebar-login-password-error';
    const authErrorId = 'sidebar-login-auth-error';

    return (
        <div className="p-6 border-b border-base-300 bg-base-100">
            <h3 className="font-bold mb-3 flex items-center gap-2"><span className="iconify mdi--login"></span> <Trans>Anmelden</Trans></h3>
            <form onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 gap-4" noValidate>
                <div className="form-control">
                    <label className="label py-1" htmlFor="sidebar-login-email">
                        <span className="label-text text-sm font-bold"><Trans>E-Mail Adresse</Trans></span>
                    </label>
                    <input id="sidebar-login-email" type="email" required autoComplete="username" placeholder={t`E-Mail Adresse`} {...register('email')} aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? emailErrorId : undefined} className={`input input-bordered w-full ${errors.email ? 'input-error' : ''}`}/>
                    {errors.email && <p id={emailErrorId} role="alert" className="text-sm text-error mt-1">{errors.email.message}</p>}
                </div>
                <div className="form-control">
                    <div className="flex items-center justify-between gap-2">
                        <label className="label py-1" htmlFor="sidebar-login-password">
                            <span className="label-text text-sm font-bold"><Trans>Passwort</Trans></span>
                        </label>
                        <Link to="/passwort-vergessen" className="link link-primary inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold"><Trans>Passwort vergessen?</Trans></Link>
                    </div>
                    <PasswordInput id="sidebar-login-password" required autoComplete="current-password" placeholder={t`Passwort`} resetKey={submitCount} {...register('password')} aria-invalid={errors.password ? true : undefined} aria-describedby={errors.password ? passwordErrorId : authError ? authErrorId : undefined} className={`w-full ${errors.password ? 'input-error' : ''}`}/>
                    {errors.password && <p id={passwordErrorId} role="alert" className="text-sm text-error mt-1">{errors.password.message}</p>}
                </div>
                {authError && <p id={authErrorId} role="alert" className="text-sm text-error font-semibold leading-tight">{authError}</p>}
                <button type="submit" className="btn btn-primary min-h-11 w-full mt-2" disabled={isSubmitting}>
                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Anmelden</Trans>}
                </button>
            </form>
        </div>
    );
}

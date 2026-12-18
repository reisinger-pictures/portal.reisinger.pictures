import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../logic/useAuth';
import { useBrand } from '../../logic/useBrand';
import PasswordInput from './PasswordInput';

const createLoginSchema = () => z.object({
    email: z.string().email(t`Ungültige E-Mail-Adresse`),
    password: z.string().min(1, t`Passwort erforderlich`)
});
type LoginFormValues = z.infer<ReturnType<typeof createLoginSchema>>;

/**
 * Fixed German texts for the fixed backend error codes of the OIDC callback.
 * The backend never reflects IdP-provided text, so this map is complete.
 */
function ssoErrorMessage(code: string): string {
    switch (code) {
        case 'sso_disabled':
        case 'sso_not_configured':
            return t`Die SSO-Anmeldung ist derzeit nicht verfügbar.`;
        case 'invalid_state':
            return t`Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.`;
        case 'account_exists':
            return t`Für diese E-Mail-Adresse existiert bereits ein Konto. Bitte melde dich mit Passwort an und verknüpfe SSO danach in deinem Profil.`;
        case 'email_unverified':
            return t`Deine E-Mail-Adresse ist beim Identity-Provider nicht verifiziert.`;
        case 'brand_mismatch':
        case 'reserved_account':
            return t`Dieser Account ist für ein anderes Portal registriert.`;
        case 'idp_error':
            return t`Die Anmeldung beim Identity-Provider ist fehlgeschlagen.`;
        default:
            return t`SSO-Anmeldung fehlgeschlagen. Bitte erneut versuchen.`;
    }
}

export default function SidebarLoginForm() {
    "use no memo";
    const loginSchema = createLoginSchema();
    const { login } = useAuth();
    const { features } = useBrand();
    const [searchParams] = useSearchParams();
    const ssoError = searchParams.get('sso_error');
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

    // SSO stays the only default entry. The password form appears only when
    // SSO cannot help the user: an existing local account must authenticate
    // once before it can link the identity (account_exists), and a broken or
    // disabled IdP must not lock everybody out (sso_disabled /
    // sso_not_configured). A linked super-admin is still refused by the
    // backend in that state - by design, no break-glass password.
    const passwordFallback = !features.sso_oidc
        || ssoError === 'account_exists'
        || ssoError === 'sso_disabled'
        || ssoError === 'sso_not_configured';

    return (
        <div className="p-6 pb-4 border-b border-base-300 bg-base-200">
            <h3 className="font-bold mb-3 flex items-center gap-2"><span className="iconify mdi--login"></span> <Trans>Anmelden</Trans></h3>
            {ssoError && <p id="sidebar-sso-error" role="alert" className="text-sm text-error font-semibold leading-tight mb-3">{ssoErrorMessage(ssoError)}</p>}
            {features.sso_oidc && (
                /* SSO-only by default: the effective brand feature is true
                   only when the deployment master switch is on
                   (SettingsController computes `hasFeature && OIDC_ENABLED`),
                   so the password form is gone exactly while the IdP can be
                   used. OIDC_ENABLED=false brings the form back as the
                   documented rollback. */
                <a href="/api/auth/oidc/redirect" className="btn btn-primary min-h-11 w-full" data-testid="sso-login-button">
                    <span className="mdi--shield-account text-lg" aria-hidden="true"></span>
                    <Trans>Mit SSO anmelden</Trans>
                </a>
            )}
            {passwordFallback && (
                <form onSubmit={handleSubmit(onSubmit)} className={`grid grid-cols-1 gap-4 ${features.sso_oidc ? 'mt-4' : ''}`} noValidate>
                    <div className="form-control">
                        <label className="label py-1" htmlFor="sidebar-login-email">
                            <span className="label-text text-sm font-bold"><Trans>E-Mail Adresse</Trans></span>
                        </label>
                        <input id="sidebar-login-email" type="email" required autoComplete="username" placeholder={t`E-Mail Adresse`} {...register('email')} aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? emailErrorId : undefined} className={`input input-bordered w-full ${errors.email ? 'input-error' : ''}`}/>
                        {errors.email && <p id={emailErrorId} role="alert" className="text-sm text-error mt-1">{errors.email.message}</p>}
                    </div>
                    <div className="form-control">
                        <label className="label py-1" htmlFor="sidebar-login-password">
                            <span className="label-text text-sm font-bold"><Trans>Passwort</Trans></span>
                        </label>
                        <PasswordInput id="sidebar-login-password" required autoComplete="current-password" placeholder={t`Passwort`} resetKey={submitCount} {...register('password')} aria-invalid={errors.password ? true : undefined} aria-describedby={errors.password ? passwordErrorId : authError ? authErrorId : undefined} className={`w-full ${errors.password ? 'input-error' : ''}`}/>
                        {errors.password && <p id={passwordErrorId} role="alert" className="text-sm text-error mt-1">{errors.password.message}</p>}
                        <Link to="/passwort-vergessen" className="link link-primary inline-flex min-h-11 items-center self-start px-2 text-sm font-semibold"><Trans>Passwort vergessen?</Trans></Link>
                    </div>
                    {authError && <p id={authErrorId} role="alert" className="text-sm text-error font-semibold leading-tight">{authError}</p>}
                    <button type="submit" className="btn btn-primary min-h-11 w-full mt-2" disabled={isSubmitting}>
                        {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Anmelden</Trans>}
                    </button>
                </form>
            )}
        </div>
    );
}

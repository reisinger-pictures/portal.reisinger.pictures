import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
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
        } catch {
            setAuthError(t`Login fehlgeschlagen.`);
        }
    };

    return (
        <div className="p-6 border-b border-base-300 bg-base-100">
            <h3 className="font-bold mb-3 flex items-center gap-2"><span className="iconify mdi--login"></span> <Trans>Anmelden</Trans></h3>
            <form onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 gap-4" noValidate>
                <div className="form-control">
                    <label className="label py-1" htmlFor="sidebar-login-email">
                        <span className="label-text text-sm font-bold"><Trans>E-Mail Adresse</Trans></span>
                    </label>
                    <input id="sidebar-login-email" type="email" required placeholder={t`E-Mail Adresse`} {...register('email')} className={`input input-bordered w-full ${errors.email ? 'input-error' : ''}`}/>
                    {errors.email && <p className="text-sm text-error mt-1">{errors.email.message}</p>}
                </div>
                <div className="form-control">
                    <label className="label py-1" htmlFor="sidebar-login-password">
                        <span className="label-text text-sm font-bold"><Trans>Passwort</Trans></span>
                    </label>
                    <PasswordInput id="sidebar-login-password" required placeholder={t`Passwort`} resetKey={submitCount} {...register('password')} className={`w-full ${errors.password ? 'input-error' : ''}`}/>
                </div>
                {authError && <p className="text-sm text-error font-semibold leading-tight">{authError}</p>}
                <button type="submit" className="btn btn-primary w-full mt-2" disabled={isSubmitting}>
                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Login</Trans>}
                </button>
            </form>
        </div>
    );
}

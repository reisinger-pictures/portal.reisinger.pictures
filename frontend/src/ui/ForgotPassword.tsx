import { useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '../logic/useAuth';

const createForgotSchema = () => z.object({
    email: z.string().email(t`Ungültige E-Mail-Adresse`),
});

type ForgotFormValues = z.infer<ReturnType<typeof createForgotSchema>>;

export default function ForgotPassword() {
    "use no memo";
    const forgotSchema = createForgotSchema();
    const { forgotPassword } = useAuth();
    const [successMessage, setSuccessMessage] = useState('');
    const [globalError, setGlobalError] = useState('');
    const emailErrorId = 'forgot-password-email-error';

    const {
        register,
        handleSubmit,
        formState: { errors, isSubmitting }
    } = useForm<ForgotFormValues>({
        resolver: zodResolver(forgotSchema)
    });

    const onSubmit = async (data: ForgotFormValues) => {
        setGlobalError('');
        setSuccessMessage('');

        try {
            if (!forgotPassword) {
                throw new Error(t`Passwort-Reset konnte nicht angefordert werden.`);
            }
            // The backend answers every well-formed address with the same
            // generic success, so the text shown afterwards never depends on
            // whether an account exists for the typed address.
            const message = await forgotPassword(data.email);
            setSuccessMessage(message);
        } catch (err: unknown) {
            setGlobalError(err instanceof Error && err.message ? err.message : t`Passwort-Reset konnte nicht angefordert werden.`);
        }
    };

    return (
        <main className="flex min-h-dvh items-center justify-center bg-base-200 p-4">
            <div className="card w-full max-w-sm bg-base-100 shadow-2xl">
                <div className="card-body">
                    <h2 className="card-title text-2xl font-bold mb-2 text-primary"><Trans>Passwort vergessen</Trans></h2>

                    {successMessage ? (
                        <div className="grid grid-cols-1 gap-4">
                            <p role="status" className="text-sm">{successMessage}</p>
                            <Link to="/" className="btn btn-primary min-h-11 w-full"><Trans>Zum Login</Trans></Link>
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-4">
                            <p className="text-sm opacity-70"><Trans>Gib deine E-Mail-Adresse ein. Falls ein Konto mit dieser Adresse existiert, schicken wir dir einen Link zum Zurücksetzen deines Passworts.</Trans></p>

                            {globalError && <p role="alert" className="text-sm text-error font-semibold">{globalError}</p>}

                            <form onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 gap-4" noValidate>
                                <div className="form-control">
                                    <label className="label" htmlFor="forgot-password-email">
                                        <span className="label-text font-bold"><Trans>E-Mail Adresse</Trans></span>
                                    </label>
                                    <input
                                        id="forgot-password-email"
                                        type="email"
                                        required
                                        autoComplete="email"
                                        placeholder={t`E-Mail Adresse`}
                                        aria-invalid={errors.email ? true : undefined}
                                        aria-describedby={errors.email ? emailErrorId : undefined}
                                        className={`input input-bordered min-h-11 w-full ${errors.email ? 'input-error' : ''}`}
                                        {...register('email')}
                                    />
                                    {errors.email && <p id={emailErrorId} role="alert" className="text-error text-sm mt-1">{errors.email.message}</p>}
                                </div>

                                <div className="form-control">
                                    <button type="submit" className="btn btn-primary min-h-11 w-full" disabled={isSubmitting}>
                                        {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Link zum Zurücksetzen senden</Trans>}
                                    </button>
                                </div>
                            </form>

                            <Link to="/" className="link link-primary inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold"><Trans>Zum Login</Trans></Link>
                        </div>
                    )}
                </div>
            </div>
        </main>
    );
}

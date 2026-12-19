import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import PublicPageLayout from './components/PublicPageLayout';
import ErrorMessage from './components/ErrorMessage';
import { lookupWithdrawal } from '../logic/useWithdrawal';

/**
 * Factory so the Lingui `t` macro never runs at module scope. Both fields are
 * required, and the answer is deliberately neutral: the page never reveals
 * whether a contract exists or carries a withdrawal right.
 */
const createLookupSchema = () => z.object({
    contract_reference: z.string().trim().min(1, t`Bitte gib deine Vertragsnummer ein.`),
    email: z.string().trim().min(1, t`Bitte gib deine E-Mail-Adresse ein.`).email(t`Bitte gib eine gültige E-Mail-Adresse ein.`),
});

type LookupFormValues = z.infer<ReturnType<typeof createLookupSchema>>;

export default function WithdrawalLookupView() {
    const [submitted, setSubmitted] = useState(false);
    const [submitError, setSubmitError] = useState('');
    const confirmationHeadingRef = useRef<HTMLHeadingElement>(null);
    const schema = createLookupSchema();

    useEffect(() => {
        if (submitted) confirmationHeadingRef.current?.focus();
    }, [submitted]);

    const {
        register,
        handleSubmit,
        formState: { errors, isSubmitting },
    } = useForm<LookupFormValues>({
        resolver: zodResolver(schema),
        defaultValues: { contract_reference: '', email: '' },
    });

    const onSubmit = async (values: LookupFormValues) => {
        setSubmitError('');
        try {
            await lookupWithdrawal({
                contract_reference: values.contract_reference.trim(),
                email: values.email.trim(),
            });
            setSubmitted(true);
        } catch (err: unknown) {
            setSubmitError(err instanceof Error ? err.message : t`Die Anfrage konnte nicht gesendet werden.`);
        }
    };

    if (submitted) {
        return (
            <PublicPageLayout>
                <div className="max-w-md mx-auto w-full p-4 md:p-8">
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body" data-testid="withdrawal-lookup-confirmation">
                            <h1 ref={confirmationHeadingRef} tabIndex={-1} className="card-title text-2xl">
                                <Trans>Anfrage erhalten</Trans>
                            </h1>
                            <p className="text-base-content/80">
                                <Trans>Wenn die Angaben zu einem Vertrag mit Rücktrittsrecht passen, haben wir Ihnen einen Bestätigungslink per E-Mail geschickt.</Trans>
                            </p>
                            <p className="text-sm text-base-content/60">
                                <Trans>Prüfe auch den Spam-Ordner, falls keine E-Mail ankommt. Der Link ist zeitlich begrenzt gültig.</Trans>
                            </p>
                            <a href="/widerruf" className="btn btn-ghost min-h-11 mt-2 w-full sm:w-auto">
                                <Trans>Zur Widerrufsbelehrung</Trans>
                            </a>
                        </div>
                    </div>
                </div>
            </PublicPageLayout>
        );
    }

    return (
        <PublicPageLayout>
            <div className="max-w-md mx-auto w-full p-4 md:p-8">
                <div className="card bg-base-100 shadow-xl">
                    <div className="card-body">
                        <h1 className="card-title text-2xl font-bold"><Trans>Vertrag widerrufen</Trans></h1>
                        <p className="text-sm text-base-content/70">
                            <Trans>Gib deine Vertragsnummer und die E-Mail-Adresse an, die du beim Vertrag verwendet hast. Wir senden dir einen Bestätigungslink zu.</Trans>
                        </p>

                        {submitError && (
                            <div className="mt-2">
                                <ErrorMessage message={submitError}/>
                                <p className="text-sm text-base-content/70 mt-2">
                                    <Trans>Versuche es erneut. Wenn es weiterhin nicht klappt, wende dich bitte direkt an den Anbieter.</Trans>
                                </p>
                            </div>
                        )}

                        <form onSubmit={handleSubmit(onSubmit)} className="mt-4 grid grid-cols-1 gap-4" noValidate>
                            <div className="form-control">
                                <label className="label" htmlFor="withdrawal-contract-reference">
                                    <span className="label-text font-bold"><Trans>Vertragsnummer</Trans></span>
                                </label>
                                <input
                                    id="withdrawal-contract-reference"
                                    type="text"
                                    required
                                    {...register('contract_reference')}
                                    aria-invalid={errors.contract_reference ? true : undefined}
                                    aria-describedby={errors.contract_reference ? 'withdrawal-contract-reference-error' : undefined}
                                    className={errors.contract_reference ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}
                                />
                                {errors.contract_reference && (
                                    <p id="withdrawal-contract-reference-error" role="alert" className="text-error-strong text-sm mt-1">
                                        {errors.contract_reference.message}
                                    </p>
                                )}
                            </div>

                            <div className="form-control">
                                <label className="label" htmlFor="withdrawal-email">
                                    <span className="label-text font-bold"><Trans>E-Mail-Adresse</Trans></span>
                                </label>
                                <input
                                    id="withdrawal-email"
                                    type="email"
                                    required
                                    autoComplete="email"
                                    {...register('email')}
                                    aria-invalid={errors.email ? true : undefined}
                                    aria-describedby={errors.email ? 'withdrawal-email-error' : undefined}
                                    className={errors.email ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}
                                />
                                {errors.email && (
                                    <p id="withdrawal-email-error" role="alert" className="text-error-strong text-sm mt-1">
                                        {errors.email.message}
                                    </p>
                                )}
                            </div>

                            <button type="submit" disabled={isSubmitting} className="btn btn-primary min-h-11 mt-2">
                                {isSubmitting && <span className="loading loading-spinner" aria-hidden="true"></span>}
                                <Trans>Bestätigungslink anfordern</Trans>
                            </button>
                        </form>

                        <p className="text-sm text-base-content/70 mt-4">
                            <Trans>Die Verwendung des Muster-Widerrufsformulars ist nicht vorgeschrieben. Jede eindeutige Erklärung genügt.</Trans>
                        </p>
                        <a href="/widerruf" className="link link-primary inline-flex min-h-11 items-center">
                            <Trans>Widerrufsbelehrung</Trans>
                        </a>
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );
}

import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import PublicPageLayout from './components/PublicPageLayout';
import ErrorMessage from './components/ErrorMessage';
import {
    submitPublicWithdrawal,
    usePublicWithdrawalForm,
    type PublicWithdrawalForm,
} from '../logic/useWithdrawal';

const createWithdrawalSchema = () => z.object({
    name: z.string().trim().min(1, t`Bitte gib deinen Namen ein.`),
    email: z.string().trim().min(1, t`Bitte gib deine E-Mail-Adresse ein.`).email(t`Bitte gib eine gültige E-Mail-Adresse ein.`),
    confirm: z.boolean().refine(value => value, t`Bitte bestätige deinen Widerruf.`),
});

type WithdrawalFormValues = z.infer<ReturnType<typeof createWithdrawalSchema>>;

function WithdrawalFormFields({
    form,
    isSubmitting,
    submitError,
    onSubmit,
}: {
    form: PublicWithdrawalForm;
    isSubmitting: boolean;
    submitError: string;
    onSubmit: (values: WithdrawalFormValues) => void;
}) {
    const schema = createWithdrawalSchema();
    const {
        register,
        handleSubmit,
        formState: { errors },
    } = useForm<WithdrawalFormValues>({
        resolver: zodResolver(schema),
        defaultValues: { name: form.signer.name, email: form.signer.email ?? '', confirm: false },
    });

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-4 grid grid-cols-1 gap-4" noValidate>
            {form.contract_withdrawn_at && (
                <div role="status" data-testid="withdrawal-contract-already-withdrawn" className="alert alert-info">
                    <span className="iconify mdi--information text-xl" aria-hidden="true"></span>
                    <span>
                        <Trans>Für diesen Vertrag wurde bereits ein Widerruf erklärt. Der Widerruf wirkt für den gesamten Vertrag.</Trans>
                    </span>
                </div>
            )}
            <dl className="grid grid-cols-1 gap-2 rounded-box bg-base-200 p-4 text-sm">
                <div>
                    <dt className="font-bold"><Trans>Vertragsnummer</Trans></dt>
                    <dd className="font-mono" data-testid="withdrawal-contract-reference">
                        {form.contract_number ?? '—'}
                    </dd>
                </div>
                {form.period?.ends_at_label && (
                    <div>
                        <dt className="font-bold"><Trans>Rücktrittsfrist bis</Trans></dt>
                        <dd data-testid="withdrawal-ends-at">{form.period.ends_at_label}</dd>
                    </div>
                )}
            </dl>

            {submitError && (
                <div>
                    <ErrorMessage message={submitError}/>
                    <p className="text-sm text-base-content/70 mt-2">
                        <Trans>Versuche es erneut. Wenn es weiterhin nicht klappt, wende dich bitte direkt an den Anbieter.</Trans>
                    </p>
                </div>
            )}

            <div className="form-control">
                <label className="label" htmlFor="withdrawal-form-name">
                    <span className="label-text font-bold"><Trans>Name</Trans></span>
                </label>
                <input
                    id="withdrawal-form-name"
                    type="text"
                    required
                    autoComplete="name"
                    {...register('name')}
                    aria-invalid={errors.name ? true : undefined}
                    aria-describedby={errors.name ? 'withdrawal-form-name-error' : undefined}
                    className={errors.name ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}
                />
                {errors.name && (
                    <p id="withdrawal-form-name-error" role="alert" className="text-error-strong text-sm mt-1">{errors.name.message}</p>
                )}
            </div>

            <div className="form-control">
                <label className="label" htmlFor="withdrawal-form-email">
                    <span className="label-text font-bold"><Trans>E-Mail-Adresse</Trans></span>
                </label>
                <input
                    id="withdrawal-form-email"
                    type="email"
                    required
                    autoComplete="email"
                    {...register('email')}
                    aria-invalid={errors.email ? true : undefined}
                    aria-describedby={errors.email ? 'withdrawal-form-email-error' : undefined}
                    className={errors.email ? 'input input-bordered input-error min-h-11' : 'input input-bordered min-h-11'}
                />
                {errors.email && (
                    <p id="withdrawal-form-email-error" role="alert" className="text-error-strong text-sm mt-1">{errors.email.message}</p>
                )}
            </div>

            <div className="form-control">
                <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                    <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0"
                           {...register('confirm')}
                           aria-invalid={errors.confirm ? true : undefined}
                           aria-describedby={errors.confirm ? 'withdrawal-form-confirm-error' : undefined}/>
                    <span className="label-text font-medium">
                        <Trans>Ich widerrufe diesen Vertrag hiermit verbindlich.</Trans>
                    </span>
                </label>
                {errors.confirm && (
                    <p id="withdrawal-form-confirm-error" role="alert" className="text-error-strong text-sm mt-1">{errors.confirm.message}</p>
                )}
            </div>

            <button type="submit" disabled={isSubmitting} className="btn btn-primary min-h-11 mt-2">
                {isSubmitting && <span className="loading loading-spinner" aria-hidden="true"></span>}
                <Trans>Widerruf bestätigen</Trans>
            </button>

            <p className="text-sm text-base-content/70">
                <Trans>Du musst keinen Grund angeben. Es entstehen dir keine Kosten durch den Widerruf.</Trans>
            </p>
        </form>
    );
}

export default function WithdrawalFormView() {
    const { contractId } = useParams<{ contractId: string }>();
    const [searchParams] = useSearchParams();
    const location = useLocation();
    // The whole query string is signed; forward it unchanged to the API.
    const signedQuery = location.search;
    const hasSignedLink = Boolean(contractId && searchParams.get('expires') && searchParams.get('signature'));

    const [submitError, setSubmitError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const confirmationHeadingRef = useRef<HTMLHeadingElement>(null);
    const { form, error: formError, isLoading: loading } = usePublicWithdrawalForm(
        contractId,
        signedQuery,
        hasSignedLink && !submitted,
    );
    const loadError = formError ? (formError instanceof Error ? formError.message : String(formError)) : '';

    useEffect(() => {
        if (submitted) confirmationHeadingRef.current?.focus();
    }, [submitted]);

    const handleSubmit = async (values: WithdrawalFormValues) => {
        if (!contractId || !hasSignedLink) return;
        setSubmitting(true);
        setSubmitError('');
        try {
            await submitPublicWithdrawal(contractId, signedQuery, {
                name: values.name.trim(),
                email: values.email.trim(),
                confirm: values.confirm,
            });
            setSubmitted(true);
        } catch (err: unknown) {
            setSubmitError(err instanceof Error ? err.message : String(err));
        } finally {
            setSubmitting(false);
        }
    };

    if (!hasSignedLink) {
        return (
            <PublicPageLayout>
                <div className="max-w-md mx-auto w-full p-4 md:p-8">
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body">
                            <h1 className="card-title text-2xl"><Trans>Link ungültig</Trans></h1>
                            <p role="alert" className="text-error-strong font-semibold">
                                <Trans>Dieser Widerrufslink ist unvollständig oder abgelaufen.</Trans>
                            </p>
                            <p className="text-sm text-base-content/70">
                                <Trans>Fordere über das Formular einen neuen Bestätigungslink per E-Mail an.</Trans>
                            </p>
                            <Link to="/vertrag-widerrufen" className="btn btn-primary min-h-11 mt-2">
                                <Trans>Neuen Bestätigungslink anfordern</Trans>
                            </Link>
                        </div>
                    </div>
                </div>
            </PublicPageLayout>
        );
    }

    if (loading) {
        return (
            <PublicPageLayout>
                <div className="flex flex-1 items-center justify-center p-4" role="status">
                    <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
                    <span className="sr-only"><Trans>Widerrufsformular wird geladen…</Trans></span>
                </div>
            </PublicPageLayout>
        );
    }

    if (loadError) {
        return (
            <PublicPageLayout>
                <div className="max-w-md mx-auto w-full p-4 md:p-8">
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body">
                            <h1 className="card-title text-2xl"><Trans>Link nicht mehr gültig</Trans></h1>
                            <ErrorMessage message={loadError}/>
                            <p className="text-sm text-base-content/70 mt-2">
                                <Trans>Der Bestätigungslink ist abgelaufen oder ungültig. Fordere einen neuen Link an.</Trans>
                            </p>
                            <Link to="/vertrag-widerrufen" className="btn btn-primary min-h-11 mt-2">
                                <Trans>Neuen Bestätigungslink anfordern</Trans>
                            </Link>
                        </div>
                    </div>
                </div>
            </PublicPageLayout>
        );
    }

    if (submitted) {
        return (
            <PublicPageLayout>
                <div className="max-w-md mx-auto w-full p-4 md:p-8">
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body" data-testid="withdrawal-confirmation">
                            <span className="iconify mdi--check-circle text-success text-6xl mx-auto" aria-hidden="true"></span>
                            <h1 ref={confirmationHeadingRef} tabIndex={-1} className="card-title text-2xl">
                                <Trans>Widerruf eingegangen</Trans>
                            </h1>
                            <p className="text-base-content/80">
                                <Trans>Ihr Widerruf ist eingegangen. Sie erhalten unverzüglich eine Bestätigung per E-Mail.</Trans>
                            </p>
                            <Link to="/" className="btn btn-primary min-h-11 mt-2">
                                <Trans>Zur Startseite</Trans>
                            </Link>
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
                        <h1 className="card-title text-2xl font-bold"><Trans>Widerruf bestätigen</Trans></h1>
                        <p className="text-sm text-base-content/70">
                            <Trans>Prüfe deine Angaben und bestätige den Widerruf. Mit dem Absenden wird der Widerruf wirksam.</Trans>
                        </p>
                        {form && (
                            <WithdrawalFormFields
                                form={form}
                                isSubmitting={submitting}
                                submitError={submitError}
                                onSubmit={values => void handleSubmit(values)}
                            />
                        )}
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );
}

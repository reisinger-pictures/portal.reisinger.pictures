import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useEffect} from 'react';
import {useForm} from 'react-hook-form';
import {zodResolver} from '@hookform/resolvers/zod';
import {z} from 'zod';
import {useBillingDetails} from '../../../logic/useLicenseTerms';
import {usePermissions} from '../../../logic/usePermissions';
import {useUI} from '../../components/UIContext';

// IBAN: AT/DE format, basic structural check (country + checksum + alphanumerics), spaces allowed.
const ibanRegex = /^(AT|DE)\d{2}[ ]?(\d{4}[ ]?){4,7}\d{0,4}$/i;

const createBillingDetailsSchema = () => z.object({
    bank_holder: z.string().min(2, t`Mindestens 2 Zeichen`),
    bank_iban: z.string().regex(ibanRegex, t`Ungültige IBAN (AT/DE)`).max(42),
    bank_bic: z.string().max(12).optional().or(z.literal('')),
    company_street: z.string().min(2, t`Mindestens 2 Zeichen`),
    company_zip: z.string().min(3, t`Mindestens 3 Zeichen`),
    company_city: z.string().min(2, t`Mindestens 2 Zeichen`),
    company_country: z.string().optional().or(z.literal('')),
    company_email: z.string().email(t`Ungültige E-Mail`).optional().or(z.literal('')),
    steuernummer: z.string().max(64).optional().or(z.literal('')),
    finanzamt: z.string().max(128).optional().or(z.literal('')),
    uid: z.string().max(64).optional().or(z.literal('')),
    rechtsform: z.string().max(128).optional().or(z.literal('')),
    // EUE-004: ÖNACE ist eine Dezimalzahl im gepinnten Bereich 11–990.
    branchenkennzahl: z.string().max(16).optional().or(z.literal('')).refine((value) => {
        if (!value) return true;
        const code = Number(value);
        return Number.isFinite(code) && code >= 11 && code <= 990;
    }, t`Die Branchenkennzahl (ÖNACE) muss zwischen 11 und 990 liegen.`),
});

type BillingFormValues = z.infer<ReturnType<typeof createBillingDetailsSchema>>;

const EMPTY_DEFAULTS: BillingFormValues = {
    bank_holder: '', bank_iban: '', bank_bic: '',
    company_street: '', company_zip: '', company_city: '',
    company_country: '', company_email: '',
    steuernummer: '', finanzamt: '', uid: '', rechtsform: '', branchenkennzahl: '',
};

/**
 * Bankverbindung & Impressum card. RHF + zod with an explicit "Speichern" button (no per-keystroke
 * PUT, no SWR race). The endpoint stays super_admin-only; the form is read-only for everyone else
 * instead of silently failing on every keystroke.
 */
export default function BillingDetailsCard() {
    "use no memo";
    const {billingDetails, updateBillingDetails, isLoading} = useBillingDetails();
    const {showToast} = useUI();
    const {isSuperAdmin} = usePermissions();
    const billingDetailsSchema = createBillingDetailsSchema();

    const canEdit = isSuperAdmin;

    const {register, handleSubmit, reset, formState: {isSubmitting, errors, isDirty}} = useForm<BillingFormValues>({
        resolver: zodResolver(billingDetailsSchema),
        defaultValues: EMPTY_DEFAULTS,
    });

    // Hydrate the form once the remote data arrives. This is a load → reset (not a derived-state
    // anti-pattern), triggered by the isLoading/data transition rather than by a user event.
    useEffect(() => {
        if (!isLoading && billingDetails && !isDirty) {
            reset({
                bank_holder: billingDetails.bank_holder ?? '',
                bank_iban: billingDetails.bank_iban ?? '',
                bank_bic: billingDetails.bank_bic ?? '',
                company_street: billingDetails.company_street ?? '',
                company_zip: billingDetails.company_zip ?? '',
                company_city: billingDetails.company_city ?? '',
                company_country: billingDetails.company_country ?? '',
                company_email: billingDetails.company_email ?? '',
                steuernummer: billingDetails.steuernummer ?? '',
                finanzamt: billingDetails.finanzamt ?? '',
                uid: billingDetails.uid ?? '',
                rechtsform: billingDetails.rechtsform ?? '',
                branchenkennzahl: billingDetails.branchenkennzahl ?? '',
            });
        }
    }, [billingDetails, isLoading, reset, isDirty]);

    const onSubmit = async (data: BillingFormValues) => {
        try {
            await updateBillingDetails(data);
            showToast('success', t`Bankdaten gespeichert.`);
        } catch {
            showToast('error', t`Fehler beim Speichern.`);
        }
    };

    return (
        <div className="card bg-base-200 border border-base-300">
            <div className="card-body">
                <h2 className="card-title text-2xl mb-4 flex items-center gap-2">
                    <span className="iconify mdi--bank text-primary text-3xl"></span> <Trans>Bankverbindung & Impressum</Trans>
                </h2>
                <p className="text-sm opacity-70 mb-6">
                    <Trans>Diese Daten werden im Header und Footer deiner PDF-Rechnungen und Lieferscheine angezeigt.</Trans>
                </p>

                <form onSubmit={handleSubmit(onSubmit)} noValidate>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                        <div className="form-control md:col-span-2">
                            <label className="label"><span className="label-text font-bold"><Trans>Firmenname / Kontoinhaber</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`Name des Inhabers`}
                                   disabled={!canEdit}
                                   required
                                   {...register('bank_holder')} />
                        </div>

                        <div className="form-control md:col-span-2">
                            <label className="label"><span className="label-text font-bold"><Trans>Straße & Hausnummer</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`Musterstraße 1`}
                                   disabled={!canEdit}
                                   required
                                   {...register('company_street')} />
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 md:col-span-2 w-full">
                            <div className="form-control sm:col-span-1">
                                <label className="label"><span className="label-text font-bold">PLZ</span></label>
                                <input type="text"
                                       className="input input-bordered w-full"
                                       placeholder="4020"
                                       disabled={!canEdit}
                                       required
                                       {...register('company_zip')} />
                            </div>
                            <div className="form-control sm:col-span-2">
                                <label className="label"><span className="label-text font-bold">Stadt</span></label>
                                <input type="text"
                                       className="input input-bordered w-full"
                                       placeholder={t`Linz`}
                                       disabled={!canEdit}
                                       required
                                       {...register('company_city')} />
                            </div>
                        </div>

                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold">Land</span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`Österreich`}
                                   disabled={!canEdit}
                                   {...register('company_country')} />
                        </div>

                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>E-Mail für Rückfragen</Trans></span></label>
                            <input type="email"
                                   className="input input-bordered"
                                   placeholder="hello@reisinger.pictures"
                                   disabled={!canEdit}
                                   {...register('company_email')} />
                            {errors.company_email && <span className="text-error text-xs mt-1">{errors.company_email.message}</span>}
                        </div>
                    </div>

                    <div className="divider"><Trans>Bankdaten</Trans></div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold">IBAN</span></label>
                            <input type="text"
                                   className="input input-bordered font-mono"
                                   placeholder={t`AT...`}
                                   disabled={!canEdit}
                                   required
                                   {...register('bank_iban')} />
                            {errors.bank_iban && <span className="text-error text-xs mt-1">{errors.bank_iban.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold">BIC</span></label>
                            <input type="text"
                                   className="input input-bordered font-mono"
                                   placeholder={t`BIC`}
                                   disabled={!canEdit}
                                   {...register('bank_bic')} />
                        </div>
                    </div>

                    <div className="divider"><Trans>Angaben für die Buchhaltung (EAR)</Trans></div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Steuernummer</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`z. B. 12/345/67890`}
                                   disabled={!canEdit}
                                   {...register('steuernummer')} />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Finanzamt</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`Zuständiges Finanzamt`}
                                   disabled={!canEdit}
                                   {...register('finanzamt')} />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>UID-Nummer</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`ATU...`}
                                   disabled={!canEdit}
                                   {...register('uid')} />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Rechtsform</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`z. B. Einzelunternehmen`}
                                   disabled={!canEdit}
                                   {...register('rechtsform')} />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Branchenkennzahl</Trans></span></label>
                            <input type="text"
                                   className="input input-bordered"
                                   placeholder={t`z. B. 742`}
                                   disabled={!canEdit}
                                   {...register('branchenkennzahl')} />
                        </div>
                    </div>

                    <div className="mt-6 border-t border-base-300 pt-6 flex items-center gap-4">
                        <button type="submit"
                                disabled={isSubmitting || !canEdit}
                                className="btn btn-primary px-8">
                            {isSubmitting ? <span className="loading loading-spinner loading-sm"></span> : null}
                            <Trans>Bankdaten speichern</Trans>
                        </button>
                        {!canEdit && (
                            <span className="text-sm opacity-60"><Trans>Nur Super-Admins können diese Daten bearbeiten.</Trans></span>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
}

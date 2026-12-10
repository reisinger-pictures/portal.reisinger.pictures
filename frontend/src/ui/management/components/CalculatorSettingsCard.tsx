import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useEffect, useState} from 'react';
import {useLicenseTerms} from '../../../logic/useLicenseTerms';
import {useUI} from '../../components/UIContext';
import {useForm} from 'react-hook-form';
import {zodResolver} from '@hookform/resolvers/zod';
import {z} from 'zod';
import {
    DEFAULT_BASE_PRICE, DEFAULT_HOURLY_RATE, DEFAULT_IMAGES_PER_HOUR,
    DEFAULT_OUTDOOR_IMAGES_PER_HOUR, DEFAULT_FLATRATE_MULTIPLIER,
    DEFAULT_SRP_BASE_PRICE, DEFAULT_SRP_SETUP_FEE,
    DEFAULT_SRP_PRIVACY_FEE, DEFAULT_SRP_EXTRA_IMAGE_FEE,
    safeParseFloat, safeParseInt
} from '../../../logic/shootingCalculator';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';

// ES-06: the six money fields are German euro text in the form (1.234,56);
// counts and the surcharge percent stay plain numbers.
const euroText = () => z.string().refine(
    (val) => {
        const cents = parseGermanEuroCents(val);
        return cents !== null && cents >= 0;
    },
    { message: t`Bitte einen Betrag in Euro angeben, z. B. 1.234,56` }
);

const createCalculatorSettingsSchema = () => z.object({
    calc_base_price: euroText(),
    calc_hourly_rate: euroText(),
    calc_images_per_hour: z.number().int(t`Muss eine ganze Zahl sein`).min(1, t`Mindestens 1 Bild`),
    calc_outdoor_images_per_hour: z.number().int(t`Muss eine ganze Zahl sein`).min(1, t`Mindestens 1 Bild`),
    calc_flatrate_surcharge: z.number().min(0, t`Muss positiv sein`).max(900, t`Maximal 900%`),
    srp_base_price: euroText(),
    srp_setup_fee: euroText(),
    srp_privacy_fee: euroText(),
    srp_extra_image_fee: euroText()
});

type CalculatorSettingsFormValues = z.infer<ReturnType<typeof createCalculatorSettingsSchema>>;

/**
 * The slice of `/api/settings/license-terms` this card reads, in the API's own
 * typing: money as cent integers, counts and the surcharge factor as the
 * stored `settings.value` text.
 *
 * Narrower than `LicenseTerms` on purpose — that type's index signature has to
 * admit both, and this card knows which of its nine fields is which. Typing the
 * parameter precisely is what stops a count being read as money (or the other
 * way round) the next time somebody edits this form.
 */
interface CalculatorSettingsTerms {
    calc_base_price?: number;
    calc_hourly_rate?: number;
    calc_images_per_hour?: string;
    calc_outdoor_images_per_hour?: string;
    calc_flatrate_multiplier?: string;
    srp_base_price?: number;
    srp_setup_fee?: number;
    srp_privacy_fee?: number;
    srp_extra_image_fee?: number;
}

/**
 * The API serves every money field in **cents**; this form edits German euro
 * text. Both money groups therefore cross the same boundary in the same two
 * places — `mapApiToForm` formats cents as euro text, `mapFormToApi` parses
 * back to whole cents — and every `DEFAULT_*` money fallback is cents too,
 * so the same conversion applies whether a term is present or missing.
 * (ES-01: the SRP fallbacks used to be euros; a missing `srp_*` term then
 * hydrated at 1/100 of its price and saved back as that many cents.)
 */
const centsToGermanEuro = (termsValue: number | undefined, fallbackCents: number): string =>
    formatGermanEuroInput(Math.round(safeParseFloat(termsValue, fallbackCents)));

function mapApiToForm(terms: CalculatorSettingsTerms): CalculatorSettingsFormValues {
    const flatrateMultiplier = safeParseFloat(terms.calc_flatrate_multiplier, parseFloat(DEFAULT_FLATRATE_MULTIPLIER));
    return {
        calc_base_price: centsToGermanEuro(terms.calc_base_price, DEFAULT_BASE_PRICE),
        calc_hourly_rate: centsToGermanEuro(terms.calc_hourly_rate, DEFAULT_HOURLY_RATE),
        calc_images_per_hour: safeParseInt(terms.calc_images_per_hour, DEFAULT_IMAGES_PER_HOUR),
        calc_outdoor_images_per_hour: safeParseInt(terms.calc_outdoor_images_per_hour, parseFloat(DEFAULT_OUTDOOR_IMAGES_PER_HOUR)),
        calc_flatrate_surcharge: Math.round((flatrateMultiplier - 1) * 100),
        srp_base_price: centsToGermanEuro(terms.srp_base_price, DEFAULT_SRP_BASE_PRICE),
        srp_setup_fee: centsToGermanEuro(terms.srp_setup_fee, DEFAULT_SRP_SETUP_FEE),
        srp_privacy_fee: centsToGermanEuro(terms.srp_privacy_fee, DEFAULT_SRP_PRIVACY_FEE),
        srp_extra_image_fee: centsToGermanEuro(terms.srp_extra_image_fee, DEFAULT_SRP_EXTRA_IMAGE_FEE),
    };
}

function mapFormToApi(data: CalculatorSettingsFormValues): Record<string, number | string> {
    return {
        calc_base_price: parseGermanEuroCents(data.calc_base_price) ?? 0,
        calc_hourly_rate: parseGermanEuroCents(data.calc_hourly_rate) ?? 0,
        calc_images_per_hour: data.calc_images_per_hour,
        calc_outdoor_images_per_hour: data.calc_outdoor_images_per_hour,
        calc_flatrate_multiplier: 1 + (data.calc_flatrate_surcharge / 100),
        srp_base_price: parseGermanEuroCents(data.srp_base_price) ?? 0,
        srp_setup_fee: parseGermanEuroCents(data.srp_setup_fee) ?? 0,
        srp_privacy_fee: parseGermanEuroCents(data.srp_privacy_fee) ?? 0,
        srp_extra_image_fee: parseGermanEuroCents(data.srp_extra_image_fee) ?? 0,
    };
}

export default function CalculatorSettingsCard() {
    "use no memo";
    const {terms, updateTerms} = useLicenseTerms();
    const {showToast} = useUI();
    const [saveStatus, setSaveStatus] = useState('');
    const calculatorSettingsSchema = createCalculatorSettingsSchema();

    const {register, handleSubmit, reset, formState: {isSubmitting, isDirty, errors}} = useForm<CalculatorSettingsFormValues>({
        resolver: zodResolver(calculatorSettingsSchema),
        defaultValues: {
            // The form edits German euro text; the fallbacks are the cent
            // amounts the calculator itself uses, formatted at this boundary.
            calc_base_price: formatGermanEuroInput(DEFAULT_BASE_PRICE),
            calc_hourly_rate: formatGermanEuroInput(DEFAULT_HOURLY_RATE),
            calc_images_per_hour: DEFAULT_IMAGES_PER_HOUR,
            calc_outdoor_images_per_hour: parseFloat(DEFAULT_OUTDOOR_IMAGES_PER_HOUR), calc_flatrate_surcharge: 20,
            srp_base_price: formatGermanEuroInput(DEFAULT_SRP_BASE_PRICE), srp_setup_fee: formatGermanEuroInput(DEFAULT_SRP_SETUP_FEE),
            srp_privacy_fee: formatGermanEuroInput(DEFAULT_SRP_PRIVACY_FEE), srp_extra_image_fee: formatGermanEuroInput(DEFAULT_SRP_EXTRA_IMAGE_FEE)
        }
    });

    // Until the terms are real the fields stay disabled (below) instead of
    // presenting the invented defaults above as editable, savable values.
    const termsPending = !terms;

    useEffect(() => {
        // Never overwrite what the admin is typing: a terms answer (or a later
        // revalidation) landing after edits must not silently discard them and
        // save the stale values instead (ES-02, pattern Brand/Profile cards).
        if (terms && !isDirty) {
            reset(mapApiToForm(terms));
        }
    }, [terms, isDirty, reset]);

    const onSubmit = async (data: CalculatorSettingsFormValues) => {
        try {
            await updateTerms({
                ...mapFormToApi(data),
                mult_commercial: terms?.mult_commercial || '2.0',
                mult_unlimited: terms?.mult_unlimited || '1.5',
                mult_international: terms?.mult_international || '1.5'
            });
            setSaveStatus(t`Kalkulator-Einstellungen gespeichert.`);
            showToast('success', t`Kalkulator-Einstellungen gespeichert.`);
        } catch {
            setSaveStatus('');
            showToast('error', t`Fehler beim Speichern.`);
        }
    };

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6 md:p-8">
                <h2 className="card-title text-2xl mb-4 flex items-center gap-2">
                    <span className="iconify mdi--calculator text-primary text-3xl"></span> <Trans>Paket-Rechner Konfiguration</Trans>
                </h2>
                <p className="text-sm opacity-70 mb-6">
                    <Trans>Definiere die Parameter für den manuellen "Paket-Kalkulator" in Angeboten und Rechnungen.</Trans>
                </p>
                {termsPending && <span className="loading loading-spinner loading-md"></span>}
                <form onSubmit={handleSubmit(onSubmit)} onChange={() => setSaveStatus('')}>
                    <div className="mb-4 font-bold border-b border-base-300 pb-2 text-primary"><Trans>Standard Tarif</Trans></div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
                        <div className="form-control">
                            <label className="label" htmlFor="calc-base-price"><span
                                className="label-text font-bold"><Trans>Grundpreis</Trans></span></label>
                            <div className="join w-full">
                                <input id="calc-base-price" type="text" inputMode="decimal" aria-invalid={errors.calc_base_price ? true : undefined} aria-describedby={errors.calc_base_price ? 'calc-base-price-error' : undefined} className={`input input-bordered join-item w-full ${errors.calc_base_price ? 'input-error' : ''}`} {...register('calc_base_price')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.calc_base_price && <span id="calc-base-price-error" role="alert" className="text-error text-xs mt-1">{errors.calc_base_price.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="calc-hourly-rate"><span
                                className="label-text font-bold"><Trans>Stundensatz</Trans></span></label>
                            <div className="join w-full">
                                <input id="calc-hourly-rate" type="text" inputMode="decimal" aria-invalid={errors.calc_hourly_rate ? true : undefined} aria-describedby={errors.calc_hourly_rate ? 'calc-hourly-rate-error' : undefined} className={`input input-bordered join-item w-full ${errors.calc_hourly_rate ? 'input-error' : ''}`} {...register('calc_hourly_rate')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.calc_hourly_rate && <span id="calc-hourly-rate-error" role="alert" className="text-error text-xs mt-1">{errors.calc_hourly_rate.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="calc-images-per-hour"><span
                                className="label-text font-bold">Bilder pro Stunde</span></label>
                            <div className="join w-full">
                                <input id="calc-images-per-hour" type="number" step="1" min="1" className="input input-bordered join-item w-full" {...register('calc_images_per_hour', {valueAsNumber: true})} disabled={termsPending} />
                                <span className="join-badge">Stk</span>
                            </div>
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="calc-outdoor-images-per-hour"><span
                                className="label-text font-bold"><Trans>Outdoor-Bilder/Std.</Trans></span></label>
                            <div className="join w-full">
                                <input id="calc-outdoor-images-per-hour" type="number" step="1" min="1" className="input input-bordered join-item w-full" {...register('calc_outdoor_images_per_hour', {valueAsNumber: true})} disabled={termsPending} />
                                <span className="join-badge">Stk</span>
                            </div>
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="calc-flatrate-surcharge"><span
                                className="label-text font-bold"><Trans>Reportage-Aufschlag</Trans></span></label>
                            <div className="join w-full">
                                <input id="calc-flatrate-surcharge" type="number" step="1" min="0" max="900" className="input input-bordered join-item w-full" {...register('calc_flatrate_surcharge', {valueAsNumber: true})} disabled={termsPending} />
                                <span className="join-badge">%</span>
                            </div>
                        </div>
                    </div>

                    <div className="mb-4 font-bold border-b border-base-300 pb-2 text-primary"><Trans>Flex Tarif</Trans></div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                        <div className="form-control">
                            <label className="label" htmlFor="srp-base-price"><span
                                className="label-text font-bold"><Trans>Basispreis</Trans></span></label>
                            <div className="join w-full">
                                <input id="srp-base-price" type="text" inputMode="decimal" aria-invalid={errors.srp_base_price ? true : undefined} aria-describedby={errors.srp_base_price ? 'srp-base-price-error' : undefined} className={`input input-bordered join-item w-full ${errors.srp_base_price ? 'input-error' : ''}`} {...register('srp_base_price')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.srp_base_price && <span id="srp-base-price-error" role="alert" className="text-error text-xs mt-1">{errors.srp_base_price.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="srp-setup-fee"><span className="label-text font-bold"><Trans>Einrichtungsgebühr</Trans></span></label>
                            <div className="join w-full">
                                <input id="srp-setup-fee" type="text" inputMode="decimal" aria-invalid={errors.srp_setup_fee ? true : undefined} aria-describedby={errors.srp_setup_fee ? 'srp-setup-fee-error' : undefined} className={`input input-bordered join-item w-full ${errors.srp_setup_fee ? 'input-error' : ''}`} {...register('srp_setup_fee')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.srp_setup_fee && <span id="srp-setup-fee-error" role="alert" className="text-error text-xs mt-1">{errors.srp_setup_fee.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="srp-extra-image-fee"><span
                                className="label-text font-bold"><Trans>Extra-Bild</Trans></span></label>
                            <div className="join w-full">
                                <input id="srp-extra-image-fee" type="text" inputMode="decimal" aria-invalid={errors.srp_extra_image_fee ? true : undefined} aria-describedby={errors.srp_extra_image_fee ? 'srp-extra-image-fee-error' : undefined} className={`input input-bordered join-item w-full ${errors.srp_extra_image_fee ? 'input-error' : ''}`} {...register('srp_extra_image_fee')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.srp_extra_image_fee && <span id="srp-extra-image-fee-error" role="alert" className="text-error text-xs mt-1">{errors.srp_extra_image_fee.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor="srp-privacy-fee"><span
                                className="label-text font-bold"><Trans>Datenschutz-Aufschlag</Trans></span></label>
                            <div className="join w-full">
                                <input id="srp-privacy-fee" type="text" inputMode="decimal" aria-invalid={errors.srp_privacy_fee ? true : undefined} aria-describedby={errors.srp_privacy_fee ? 'srp-privacy-fee-error' : undefined} className={`input input-bordered join-item w-full ${errors.srp_privacy_fee ? 'input-error' : ''}`} {...register('srp_privacy_fee')} disabled={termsPending} />
                                <span className="join-badge">€</span>
                            </div>
                            {errors.srp_privacy_fee && <span id="srp-privacy-fee-error" role="alert" className="text-error text-xs mt-1">{errors.srp_privacy_fee.message}</span>}
                        </div>
                    </div>

                    <div className="mt-6 border-t border-base-300 pt-6">
                        <button type="submit" disabled={isSubmitting || termsPending || !isDirty} className="btn btn-primary px-8"><Trans>Einstellungen anwenden</Trans>
                        </button>
                    </div>
                    {saveStatus !== '' && <p role="status" className="mt-3 text-sm text-success">{saveStatus}</p>}
                </form>
            </div>
        </div>
    );
}

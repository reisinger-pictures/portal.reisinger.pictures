import { useEffect, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { sortGerman } from '../../../logic/sortGerman';
import {
    calculateEaTravel,
    EUR_MONTHS,
    type EaReference,
    type EaTravelResult,
} from '../../../logic/useEa';
import {
    createEaTravelTrip,
    deleteEaTravelTrip,
    useEaTravelTrips,
    type EaTravelTrip,
} from '../../../logic/eaTravelApi';
import { useUI } from '../../components/UIContext';

const cents = (value: number): string => formatEuro(value / 100);

/**
 * EUE-081: die optionalen Ist-Kosten sind deutscher Euro-Text. Die Grenze bleibt
 * die serverseitige Obergrenze von 1.000.000.000 ct (10.000.000,00 €); ein leeres
 * Feld bedeutet weiterhin „nicht angegeben“.
 */
const optionalActualCentsValid = (value: string): boolean => {
    const amount = parseGermanEuroCents(value);
    return amount === null ? value.trim() === '' : amount >= 0 && amount <= 1000000000;
};

interface Props {
    reference?: EaReference;
    /** Business year from the cockpit; 2026 is the first bookable year. */
    year?: number;
    /** Month from the cockpit — the saved trip belongs to it (FR line). */
    month?: number;
}

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx). The bounds mirror the API
// rules (#120/D-104), so an invalid entry is rejected before the request.
const createTravelSchema = () => z.object({
    // Empty means "first vehicle of the reference"; the derive step fills it.
    vehicle: z.string(),
    kilometres: z.string().refine((value) => {
        const kilometres = Number(value);
        return value.trim() !== '' && Number.isInteger(kilometres)
            && kilometres >= 0 && kilometres <= 1000000;
    }, t`Bitte eine Kilometerzahl zwischen 0 und 1.000.000 angeben`),
    passengers: z.string().refine((value) => {
        const passengers = Number(value);
        return value.trim() !== '' && Number.isInteger(passengers)
            && passengers >= 0 && passengers <= 6;
    }, t`Bitte 0 bis 6 Mitfahrer angeben`),
    country: z.string().min(1, t`Bitte ein Reiseziel wählen`),
    days: z.string().refine((value) => {
        const days = Number(value);
        return value.trim() !== '' && Number.isInteger(days) && days >= 1 && days <= 366;
    }, t`Bitte 1 bis 366 Reisetage angeben`),
    meals: z.string().refine((value) => ['0', '1', '2'].includes(value),
        t`Bitte null bis zwei Mahlzeiten wählen`),
    withReceipts: z.boolean(),
    businessShare: z.string().refine((value) => {
        const share = Number(value);
        return value.trim() !== '' && Number.isInteger(share)
            && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // EUE-072/071: leere Felder bedeuten "nicht angegeben"; der Server leitet
    // dann keinen Anteil ab und prüft die Hin-/Rückfahrt nicht aus Zeiten.
    businessTimeMinutes: z.string().refine((value) => value.trim() === ''
        || (Number.isInteger(Number(value)) && Number(value) >= 0),
    t`Bitte ganze Minuten für die betriebliche Reisezeit angeben`),
    privateTimeMinutes: z.string().refine((value) => value.trim() === ''
        || (Number.isInteger(Number(value)) && Number(value) >= 0),
    t`Bitte ganze Minuten für die private Reisezeit angeben`),
    travelMinutes: z.string().refine((value) => value.trim() === ''
        || (Number.isInteger(Number(value)) && Number(value) >= 0),
    t`Bitte ganze Minuten für die Fahrtzeit angeben`),
    outboundReturn: z.boolean(),
    // EUE-081: optionale Ist-Kosten als Euro-Text, leer bedeutet Pauschale.
    actualDriveCents: z.string().refine(optionalActualCentsValid,
        t`Tatsächliche Fahrtkosten bitte als gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € angeben`),
    actualNightCents: z.string().refine(optionalActualCentsValid,
        t`Tatsächliche Nächtigungskosten bitte als gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € angeben`),
    // #127: private trips are persisted with purpose = Privat and 0 % share.
    purpose: z.enum(['Geschäftlich', 'Privat']),
    // EUE-077: optional at save time — an empty number is assigned by the
    // server. Only the maximum is validated here.
    receiptNo: z.string().max(64, t`Die Belegnummer darf höchstens 64 Zeichen lang sein`),
    // D-126: the overnight part may carry its own receipt and then becomes its
    // own booking/eigenbeleg. Without the toggle it stays part of the trip.
    nightOwnReceipt: z.boolean(),
    nightReceiptNo: z.string().max(64, t`Die Belegnummer darf höchstens 64 Zeichen lang sein`),
}).superRefine((values, ctx) => {
    if (!values.nightOwnReceipt) return;

    if (values.nightReceiptNo.trim() === '') {
        ctx.addIssue({
            code: 'custom',
            path: ['nightReceiptNo'],
            message: t`Bitte eine Belegnummer für die Übernachtung angeben.`,
        });
    } else if (values.nightReceiptNo.trim() === values.receiptNo.trim()) {
        ctx.addIssue({
            code: 'custom',
            path: ['nightReceiptNo'],
            message: t`Die Belegnummer der Übernachtung muss sich von der Reise unterscheiden.`,
        });
    }
});

type TravelFormValues = z.infer<ReturnType<typeof createTravelSchema>>;

const INITIAL: TravelFormValues = {
    vehicle: '',
    kilometres: '100',
    passengers: '0',
    country: 'Österreich',
    days: '1',
    meals: '0',
    withReceipts: true,
    businessShare: '100',
    businessTimeMinutes: '',
    privateTimeMinutes: '',
    travelMinutes: '',
    outboundReturn: false,
    actualDriveCents: '',
    actualNightCents: '',
    purpose: 'Geschäftlich',
    receiptNo: '',
    nightOwnReceipt: false,
    nightReceiptNo: '',
};

// The receipt number belongs to the save step: editing it must not invalidate
// the calculation that is being saved, so it is registered separately.
type TravelField = 'vehicle' | 'kilometres' | 'passengers' | 'country' | 'days'
    | 'meals' | 'withReceipts' | 'businessShare' | 'businessTimeMinutes'
    | 'privateTimeMinutes' | 'travelMinutes' | 'outboundReturn'
    | 'actualDriveCents' | 'actualNightCents';

const optionalInteger = (value: string): number | undefined => value.trim() === ''
    ? undefined
    : Number(value);

export default function EaTravelPanel({reference, year = 2026, month = 1}: Props) {
    const trips = useEaTravelTrips(year, month);
    const [result, setResult] = useState<EaTravelResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saveMessage, setSaveMessage] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);
    const [deletingId, setDeletingId] = useState<number | null>(null);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    // #212: the last calculation stays visible after an edit but is marked
    // stale; saving a stale result is blocked until it is recalculated.
    const [isStale, setIsStale] = useState(false);
    const {confirm} = useUI();
    // #248: the visible select and the vehicle used by the calculation must be
    // the same value. The reference can arrive after mount (tab switch, reload),
    // so its first vehicle is both the form default and the sync target below.
    const vehicles = reference?.vehicle_types ?? [];
    const firstVehicle = vehicles[0]?.name ?? '';
    const {
        register,
        control,
        handleSubmit,
        setValue,
        resetField,
        formState: {errors, isValid},
    } = useForm<TravelFormValues>({
        resolver: zodResolver(createTravelSchema()),
        defaultValues: {...INITIAL, vehicle: firstVehicle},
        // `onChange` keeps `isValid` live for the disabled buttons. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    const countries = reference?.travel.countries ?? [];
    // #235: only the <select> is sorted — the default vehicle used by the
    // calculation, submit and validation stays the API-first `vehicles[0]`.
    const sortedVehicleOptions = sortGerman(vehicles, (entry) => entry.name);
    // #235: Österreich is the justified default destination; the rest are sorted.
    const sortedCountries = sortGerman(countries, (entry) => entry.country);
    const sortedCountryOptions = [
        ...sortedCountries.filter((entry) => entry.country === 'Österreich'),
        ...sortedCountries.filter((entry) => entry.country !== 'Österreich'),
    ];
    const vehicleInput = useWatch({control, name: 'vehicle'});

    // #248: RHF keeps its own field value; mirror a late-arriving reference into
    // it once so the select is never empty while the button stays enabled. No
    // calculation rule changes — the fallback in `travelInput` is untouched.
    useEffect(() => {
        if (firstVehicle !== '' && vehicleInput === '') {
            setValue('vehicle', firstVehicle, {shouldValidate: true});
        }
    }, [firstVehicle, vehicleInput, setValue]);

    const purpose = useWatch({control, name: 'purpose'});
    const receiptNo = useWatch({control, name: 'receiptNo'});
    const nightOwnReceipt = useWatch({control, name: 'nightOwnReceipt'});
    const nightReceiptNo = useWatch({control, name: 'nightReceiptNo'});
    const daysInput = useWatch({control, name: 'days'});
    const businessTimeMinutes = useWatch({control, name: 'businessTimeMinutes'});
    const privateTimeMinutes = useWatch({control, name: 'privateTimeMinutes'});
    const vehicle = vehicleInput === '' ? (vehicles[0]?.name ?? '') : vehicleInput;
    // #144: a vehicle that is not in `reference.vehicle_types` has no rate in
    // the catalogue. There is no silent fallback: the panel says so and blocks
    // the request instead of booking PKW kilometres for an unknown type.
    const vehicleUnknown = reference !== undefined
        && (vehicles.length === 0 || (vehicleInput !== '' && !vehicles.some((entry) => entry.name === vehicleInput)));
    const isPrivate = purpose === 'Privat';
    // #207: ONE documented priority for the business share, mirroring
    // EaTravelController::compute / ::resolveBusinessShare on the server:
    // 1. `Privat` always forces 0 % (EUE-073) — the field is not a required
    //    input then, it only documents the value sent in the request.
    // 2. With BOTH time fields filled the server derives the share from BT/PT
    //    in the 5-% grid and overrides the posted value; the manual field is
    //    locked and the result labels the value as derived.
    // 3. Otherwise the manual field is the source. Purpose only supplies its
    //    default (100/0); a single or empty time field never derives a share.
    const hasBothTimes = businessTimeMinutes.trim() !== '' && privateTimeMinutes.trim() !== '';
    const shareLocked = isPrivate || hasBothTimes;
    const shareRuleText = isPrivate
        ? t`Privat: Der Anteil ist fest 0 %; ein Pflichtfeld entfällt.`
        : hasBothTimes
            ? t`Beide Zeitfelder gefüllt: Der Anteil wird aus der Reisezeit abgeleitet, das Feld ist gesperrt.`
            : t`Ohne beide Zeitfelder gilt der hier eingestellte Anteil im 5-%-Raster.`;
    const monthLabel = EUR_MONTHS[month - 1] ?? String(month);
    const nightReceiptValid = !nightOwnReceipt
        || (nightReceiptNo.trim() !== '' && nightReceiptNo.trim() !== receiptNo.trim());
    // #142: EUE-070 caps the day allowance at five days and the night
    // allowance at 15 nights; the amounts shown are the capped server values.
    const daysCount = Number(daysInput);
    const ruleStatus = daysCount > 15
        ? t`5-Tage-/15-Nächte-Regel: Tagesgeld für 5 Tage und Nächtigung für 15 Nächte gekappt.`
        : daysCount > 5
            ? t`5-Tage-Regel: Das Tagesgeld ist auf die ersten 5 Tage begrenzt.`
            : t`5-Tage-/15-Nächte-Regel: innerhalb der Grenzen von 5 Tagen und 15 Nächten.`;
    // The calculate button needs the trip facts; the save button additionally
    // a calculation that still matches the inputs (#212). A missing receipt
    // number is no blocker — the server assigns one when saving.
    const canCalculate = isValid && vehicle !== '' && !vehicleUnknown;
    const canSave = canCalculate && nightReceiptValid && !isStale;

    // #212: a disabled button names the field or condition that blocks it.
    // The labels are the German labels of the corresponding controls.
    const fieldLabels: Record<keyof TravelFormValues, string> = {
        vehicle: t`Fahrzeug`,
        kilometres: t`Kilometer`,
        passengers: t`Mitfahrer`,
        country: t`Reiseziel`,
        purpose: t`Reiseveranlassung`,
        days: t`Tage`,
        meals: t`Mahlzeiten`,
        withReceipts: t`Belege vorhanden`,
        businessShare: t`Betriebsanteil (%)`,
        businessTimeMinutes: t`Betriebliche Zeit (Minuten)`,
        privateTimeMinutes: t`Private Zeit (Minuten)`,
        travelMinutes: t`Fahrtzeit (Minuten)`,
        outboundReturn: t`Hin-/Rückfahrt`,
        actualDriveCents: t`Tatsächliche Fahrtkosten (€)`,
        actualNightCents: t`Tatsächliche Nächtigungskosten (€)`,
        receiptNo: t`Belegnummer`,
        nightOwnReceipt: t`Übernachtung mit eigenem Beleg`,
        nightReceiptNo: t`Belegnummer Übernachtung`,
    };
    const invalidFields = Object.keys(errors) as Array<keyof TravelFormValues>;
    const fieldBlocker = (name: keyof TravelFormValues) => {
        const label = fieldLabels[name];
        return t`Bitte ${label} prüfen.`;
    };
    const calculateBlockers = [
        ...(vehicle === '' ? [t`Bitte ein Fahrzeug auswählen.`] : []),
        ...(vehicleUnknown ? [t`Bitte ein im Katalog definiertes Transportmittel wählen.`] : []),
        ...invalidFields.map(fieldBlocker),
    ];
    const saveBlockers = [
        ...(isStale ? [t`Ergebnis veraltet: bitte neu berechnen.`] : []),
        ...(!nightReceiptValid ? [t`Bitte eine eigene Belegnummer für die Übernachtung angeben.`] : []),
        ...invalidFields.map(fieldBlocker),
    ];

    // #212: a changed input no longer discards the calculation silently. The
    // result stays visible, is marked as outdated and cannot be saved until it
    // has been recalculated — never "save the numbers shown before the edit".
    const markStale = () => {
        setIsStale(true);
        setError(null);
        setSaveError(null);
        setSaveMessage(null);
    };

    const field = (name: TravelField) => register(name, {onChange: markStale});

    // #127/#207: a private trip is never deductible; purpose supplies the
    // manual default (0 or 100) when no two time fields are filled.
    const purposeField = register('purpose', {
        onChange: (event) => {
            const privateTrip = event.target.value === 'Privat';
            setValue('businessShare', privateTrip ? '0' : '100', {shouldValidate: true});
            markStale();
        },
    });

    const travelInput = (values: TravelFormValues) => {
        // EUE-081: der Euro-Text wird erst hier in die Whole-Cent-Payload
        // übersetzt; ein leeres Feld bleibt undefiniert und damit der Pauschale.
        const actualDriveCents = parseGermanEuroCents(values.actualDriveCents);
        const actualNightCents = parseGermanEuroCents(values.actualNightCents);
        return {
            year,
            month,
            vehicle: values.vehicle === '' ? (vehicles[0]?.name ?? '') : values.vehicle,
            kilometres: Number(values.kilometres),
            passengers: Number(values.passengers),
            country: values.country,
            purpose: values.purpose,
            days: Number(values.days),
            meals: Number(values.meals),
            with_receipts: values.withReceipts,
            business_share: Number(values.businessShare),
            ...(optionalInteger(values.businessTimeMinutes) === undefined ? {} : {
                business_time_minutes: optionalInteger(values.businessTimeMinutes),
            }),
            ...(optionalInteger(values.privateTimeMinutes) === undefined ? {} : {
                private_time_minutes: optionalInteger(values.privateTimeMinutes),
            }),
            ...(optionalInteger(values.travelMinutes) === undefined ? {} : {
                travel_minutes: optionalInteger(values.travelMinutes),
            }),
            outbound_return: values.outboundReturn,
            ...(actualDriveCents === null ? {} : {actual_drive_cents: actualDriveCents}),
            ...(actualNightCents === null ? {} : {actual_night_cents: actualNightCents}),
        };
    };

    const calculate = async (values: TravelFormValues) => {
        if (isLoading) return;

        setIsLoading(true);
        setError(null);
        setSaveError(null);
        setSaveMessage(null);
        setIsStale(false);

        try {
            const response = await calculateEaTravel(travelInput(values));
            setResult(response);
            // The overnight fields disappear when the new calculation has no
            // night part. Unmounted RHF fields keep their value, so reset both
            // explicitly: otherwise a stale `nightReceiptNo` stays registered,
            // keeps `canSave` true and would be sent without a visible field.
            if (response.night_cents === 0) {
                resetField('nightOwnReceipt');
                resetField('nightReceiptNo');
            }
        } catch {
            setResult(null);
            setError(t`Die Reisekosten konnten nicht berechnet werden. Prüfen Sie Fahrzeug, Land und Zeitraum und versuchen Sie es erneut.`);
        } finally {
            setIsLoading(false);
        }
    };

    const save = async (values: TravelFormValues) => {
        if (!result || isSaving || !canSave) return;

        setIsSaving(true);
        setSaveError(null);
        setSaveMessage(null);

        try {
            const response = await createEaTravelTrip({
                ...travelInput(values),
                receipt_no: values.receiptNo.trim() || null,
                // Only send the overnight receipt when the shown calculation
                // actually has a night part and the toggle is set. A stale
                // form value from an earlier calculation must not reach the
                // API (it would answer 422 without a visible field).
                night_receipt_no: result.night_cents > 0 && values.nightOwnReceipt
                    ? values.nightReceiptNo.trim()
                    : null,
            });
            setResult(null);
            setIsStale(false);
            resetField('receiptNo');
            resetField('nightReceiptNo');
            resetField('nightOwnReceipt');
            // The number comes from the save response — never invent one here.
            const savedReceiptNo = response.trip.receipt_no ?? response.receipt_no ?? '';
            setSaveMessage(t`Reise gespeichert und gebucht. Belegnummer: ${savedReceiptNo}.`);
            await trips.mutate();
        } catch {
            setSaveError(t`Die Reise konnte nicht gespeichert werden. Prüfen Sie die Belegnummer – sie darf nur einmal vergeben sein – und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    // #207: the server returns a share for every calculation, but it is a
    // *derived* share only when both time fields were sent. Showing it for a
    // manual value would make the manual input look like a derived one.
    const showDerivedShare = hasBothTimes && result?.business_share !== undefined;
    const derivedShare = result?.business_share === undefined ? null : String(result.business_share);
    const actualDriveLabel = result?.actual_drive_cents == null
        ? null
        : cents(result.actual_drive_cents);
    const actualNightLabel = result?.actual_night_cents == null
        ? null
        : cents(result.actual_night_cents);

    const remove = async (trip: EaTravelTrip) => {
        if (deletingId !== null) return;

        const label = trip.receipt_no ?? `#${trip.id}`;
        const amount = cents(trip.total_cents);
        const tripMonth = trip.month ?? month;
        const tripMonthLabel = EUR_MONTHS[tripMonth - 1] ?? String(tripMonth);
        const tripYear = trip.year;
        // #209: the styled project dialog replaces the native browser prompt
        // and names the financially relevant facts before the deletion.
        const confirmed = await confirm({
            title: t`Reise löschen?`,
            message: t`Soll die Reise ${label} mit ${amount} für ${tripMonthLabel} ${tripYear} wirklich gelöscht werden?`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        });
        if (!confirmed) return;

        setDeletingId(trip.id);
        setDeleteError(null);

        try {
            await deleteEaTravelTrip(trip.id);
            await trips.mutate();
        } catch {
            setDeleteError(t`Die Reise konnte nicht gelöscht werden. Versuchen Sie es erneut.`);
        } finally {
            setDeletingId(null);
        }
    };

    return (
        <>
            <div className="card bg-base-100 border border-base-300 shadow-sm">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Reisekosten</Trans></h2>
                    <p className="text-sm opacity-70">
                        <Trans>Kilometergeld, Tagesgeld und Nächtigung mit Betriebsanteil. Ab dem 5. Tag entfällt das Tagesgeld, ab dem 15. Tag die Nächtigung.</Trans>
                    </p>

                    {/* #206: the 15 controls are grouped by what the user is
                        describing. Each section keeps a four-column grid on
                        desktop and one short column on mobile. */}
                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-fahrt">
                        <legend className="text-sm font-semibold text-primary"><Trans>Fahrt</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Fahrzeug</Trans></span>
                                <select className="select select-bordered" {...field('vehicle')} required>
                                    {sortedVehicleOptions.map((entry) => (
                                        <option key={entry.name} value={entry.name}>{entry.name}</option>
                                    ))}
                                </select>
                                {errors.vehicle && <span className="text-error-strong text-xs mt-1">{errors.vehicle.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Kilometer</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    className="input input-bordered"
                                    {...field('kilometres')}
                                    required
                                />
                                {errors.kilometres && <span className="text-error-strong text-xs mt-1">{errors.kilometres.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Mitfahrer</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    max={6}
                                    className="input input-bordered"
                                    {...field('passengers')}
                                />
                                {errors.passengers && <span className="text-error-strong text-xs mt-1">{errors.passengers.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Reiseziel</Trans></span>
                                <select className="select select-bordered" {...field('country')} required>
                                    {sortedCountryOptions.map((entry) => (
                                        <option key={entry.country} value={entry.country}>{entry.country}</option>
                                    ))}
                                </select>
                                {errors.country && <span className="text-error-strong text-xs mt-1">{errors.country.message}</span>}
                            </label>
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-aufenthalt">
                        <legend className="text-sm font-semibold text-primary"><Trans>Aufenthalt</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Tage</Trans></span>
                                    <input
                                        type="number"
                                        min={1}
                                        max={366}
                                        className="input input-bordered"
                                        {...field('days')}
                                        required
                                    />
                                    {errors.days && <span className="text-error-strong text-xs mt-1">{errors.days.message}</span>}
                                </label>
                                {/* #208: the cap belongs to the field that causes
                                    it, not only to the card header or the result. */}
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Tagesgeld für 5 Tage, Nächtigung für 15 Nächte.</Trans>
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Mahlzeiten</Trans></span>
                                    {/* #235: numeric count order (0/1/2) is factual. */}
                                    <select className="select select-bordered" {...field('meals')}>
                                        <option value="0"><Trans>keine</Trans></option>
                                        <option value="1"><Trans>eine</Trans></option>
                                        <option value="2"><Trans>zwei</Trans></option>
                                    </select>
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Die Anzahl der Mahlzeiten kürzt das Tagesgeld.</Trans>
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Belege vorhanden</Trans></span>
                                    <input
                                        type="checkbox"
                                        className="toggle toggle-primary mt-2"
                                        {...field('withReceipts')}
                                    />
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Ohne Beleg gilt die reduzierte Nächtigungspauschale; Ist-Kosten ersetzen die Pauschale.</Trans>
                                </span>
                            </div>
                            <div className="self-end flex flex-col">
                                <label className="label cursor-pointer justify-start gap-3 p-0">
                                    <input
                                        type="checkbox"
                                        className="checkbox checkbox-primary"
                                        {...field('outboundReturn')}
                                    />
                                    <span className="label-text"><Trans>Hin-/Rückfahrt</Trans></span>
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Für Hin-/Rückfahrt entfällt das Tagesgeld.</Trans>
                                </span>
                            </div>
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-share">
                        <legend className="text-sm font-semibold text-primary"><Trans>Betriebsanteil und Zeiten</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Reiseveranlassung</Trans></span>
                                {/* #235: Geschäftlich/Privat is already alphabetical. */}
                                <select className="select select-bordered" {...purposeField} required>
                                    <option value="Geschäftlich"><Trans>Geschäftlich</Trans></option>
                                    <option value="Privat"><Trans>Privat</Trans></option>
                                </select>
                            </label>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={100}
                                        step={5}
                                        className={shareLocked ? 'input input-bordered bg-base-200' : 'input input-bordered'}
                                        {...field('businessShare')}
                                        readOnly={shareLocked}
                                        required={!isPrivate}
                                        aria-describedby="ea-travel-share-rule"
                                    />
                                    {errors.businessShare && <span className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                                </label>
                                <span id="ea-travel-share-rule" className="text-xs opacity-70 mt-1" data-testid="ea-travel-share-rule">
                                    {shareRuleText}
                                </span>
                            </div>
                            <label className="form-control">
                                <span className="label-text"><Trans>Betriebliche Zeit (Minuten)</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    className="input input-bordered"
                                    {...field('businessTimeMinutes')}
                                />
                                {errors.businessTimeMinutes && <span className="text-error-strong text-xs mt-1">{errors.businessTimeMinutes.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Private Zeit (Minuten)</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    className="input input-bordered"
                                    {...field('privateTimeMinutes')}
                                />
                                {errors.privateTimeMinutes && <span className="text-error-strong text-xs mt-1">{errors.privateTimeMinutes.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Fahrtzeit (Minuten)</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    className="input input-bordered"
                                    {...field('travelMinutes')}
                                />
                                {errors.travelMinutes && <span className="text-error-strong text-xs mt-1">{errors.travelMinutes.message}</span>}
                            </label>
                            {/* #208: both derivations are explained next to the
                                fields that trigger them, before any input. */}
                            <div className="md:col-span-4">
                                <p className="text-xs opacity-70" data-testid="ea-travel-time-hint">
                                    <Trans>Mit betrieblicher und privater Zeit leitet der Server den Betriebsanteil im 5-%-Raster ab.</Trans>
                                </p>
                            </div>
                            {isPrivate && (
                                <div className="md:col-span-4">
                                    <div className="alert alert-info" role="status" data-testid="ea-travel-private-hint">
                                        <span><Trans>Private Reisen sind nicht abziehbar. Der Betriebsanteil ist deshalb 0 %.</Trans></span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-actual-costs">
                        <legend className="text-sm font-semibold text-primary"><Trans>Optionale Ist-Kosten</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Tatsächliche Fahrtkosten (€)</Trans></span>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    className="input input-bordered"
                                    {...field('actualDriveCents')}
                                />
                                {errors.actualDriveCents && <span className="text-error-strong text-xs mt-1">{errors.actualDriveCents.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Tatsächliche Nächtigungskosten (€)</Trans></span>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    className="input input-bordered"
                                    {...field('actualNightCents')}
                                />
                                {errors.actualNightCents && <span className="text-error-strong text-xs mt-1">{errors.actualNightCents.message}</span>}
                            </label>
                            <div className="md:col-span-4">
                                <p className="text-xs opacity-70 mt-3" data-testid="ea-travel-actual-costs-hint">
                                    <Trans>Ist-Kosten ersetzen die jeweilige Pauschale; das Tagesgeld bleibt unverändert.</Trans>
                                </p>
                            </div>
                        </div>
                    </fieldset>

                    {/* #206: Berechnung, Ergebnis und Speichern gehören
                        zusammen und stehen am Ende der kompakten Abschnitte. */}
                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-beleg">
                        <legend className="text-sm font-semibold text-primary"><Trans>Beleg und Speichern</Trans></legend>
                        {vehicleUnknown && (
                            <div className="alert alert-warning mt-2" role="status" data-testid="ea-travel-vehicle-unknown">
                                <span><Trans>Transportmittel ist im Katalog nicht definiert.</Trans></span>
                            </div>
                        )}

                        <div className="mt-2">
                            <button type="button" className="btn btn-primary btn-sm"
                                onClick={() => void handleSubmit(calculate)()}
                                disabled={!canCalculate || isLoading}
                                aria-describedby={calculateBlockers.length > 0 ? 'ea-travel-calculate-blocker' : undefined}>
                                <Trans>Reisekosten berechnen</Trans>
                            </button>
                            {calculateBlockers.length > 0 && (
                                <p className="text-xs text-error-strong mt-1" id="ea-travel-calculate-blocker"
                                    role="status" data-testid="ea-travel-calculate-blocker">
                                    {calculateBlockers.join(' ')}
                                </p>
                            )}
                        </div>

                        {error && (
                            <div className="alert alert-error mt-4" role="alert">
                                <span>{error}</span>
                            </div>
                        )}

                        {result && (
                            <div className="mt-6">
                                {/* #212: the calculation remains visible after an
                                    edit. Its warning and the disabled save button
                                    say that it no longer matches the inputs. */}
                                {isStale && (
                                    <div className="alert alert-warning" role="status" data-testid="ea-travel-stale">
                                        <span><Trans>Ergebnis veraltet: Die Eingaben haben sich geändert. Bitte neu berechnen, bevor Sie speichern.</Trans></span>
                                    </div>
                                )}
                                {/* `data-testid` scope: the month overview above also
                                    renders euro amounts, and a bare text lookup for
                                    `50,00 €` in `<main>` also matches `250,00 €`
                                    because that string contains it (CI, Mobile
                                    EA/Public shard). The result group names which
                                    figure an assertion checks. */}
                                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4"
                                    data-testid="ea-travel-result">
                                    <div>
                                        <dt className="text-sm opacity-60"><Trans>Kilometergeld</Trans></dt>
                                        <dd className="text-xl font-semibold" data-testid="ea-travel-kilometre">
                                            {cents(result.kilometre_cents)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-sm opacity-60"><Trans>Tagesgeld</Trans></dt>
                                        <dd className="text-xl font-semibold">{cents(result.day_cents)}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-sm opacity-60"><Trans>Nächtigung</Trans></dt>
                                        <dd className="text-xl font-semibold">{cents(result.night_cents)}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-sm opacity-60"><Trans>Gesamtbetrag der Reise</Trans></dt>
                                        <dd className="text-xl font-semibold" data-testid="ea-travel-total">
                                            {cents(result.total_cents)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-sm opacity-60"><Trans>Betrieblicher Anteil</Trans></dt>
                                        <dd className="text-xl font-semibold text-primary">{cents(result.business_cents)}</dd>
                                    </div>
                                </dl>
                                <div className="mt-4 rounded-box border border-base-300 bg-base-200 px-4 py-3"
                                    role="status" data-testid="ea-travel-rule-status">
                                    <p className="text-sm">{ruleStatus}</p>
                                    {showDerivedShare && (
                                        <p className="text-sm" data-testid="ea-travel-derived-share">
                                            <Trans>Betriebsanteil aus Reisezeit: {derivedShare} % (5-%-Raster).</Trans>
                                        </p>
                                    )}
                                    {result.outbound_return === true && (
                                        <p className="text-sm" data-testid="ea-travel-outbound-status">
                                            <Trans>Hin-/Rückfahrt: kein Tagesgeld.</Trans>
                                        </p>
                                    )}
                                    {actualDriveLabel !== null && (
                                        <p className="text-sm" data-testid="ea-travel-actual-drive">
                                            <Trans>Ist-Fahrtkosten: {actualDriveLabel}.</Trans>
                                        </p>
                                    )}
                                    {actualNightLabel !== null && (
                                        <p className="text-sm" data-testid="ea-travel-actual-night">
                                            <Trans>Ist-Nächtigungskosten: {actualNightLabel}.</Trans>
                                        </p>
                                    )}
                                </div>
                            </div>
                        )}

                        {result && (
                            <div className="mt-6 border-t border-base-300 pt-4">
                                <h3 className="font-semibold"><Trans>Reise speichern</Trans></h3>
                                <p className="text-sm opacity-70 mt-1">
                                    <Trans>Beim Speichern entstehen die Ausgabe und der Eigenbeleg für {monthLabel} {year}. Die Belegnummer kennzeichnet die Reise; die Übernachtung kann einen eigenen Beleg haben.</Trans>
                                </p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                                    <div className="flex flex-col">
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Belegnummer</Trans></span>
                                            <input
                                                type="text"
                                                className="input input-bordered"
                                                maxLength={64}
                                                aria-label={t`Belegnummer`}
                                                {...register('receiptNo')}
                                            />
                                        </label>
                                        {/* #212: no pre-touched red error. An
                                            empty number is allowed; the hint
                                            explains the server assignment. */}
                                        <span className="text-xs opacity-70 mt-1" data-testid="ea-travel-receipt-hint">
                                            <Trans>Die Belegnummer kennzeichnet die gespeicherte Reise und ihren Eigenbeleg. Bleibt das Feld leer, vergibt der Server beim Speichern automatisch eine Nummer.</Trans>
                                        </span>
                                        {errors.receiptNo && <span className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                                    </div>

                                    {result.night_cents > 0 && (
                                        <div className="rounded-box border border-base-300 bg-base-200 p-3 md:col-span-2">
                                            <label className="label cursor-pointer justify-start gap-3 p-0">
                                                <input
                                                    type="checkbox"
                                                    className="checkbox checkbox-primary"
                                                    {...register('nightOwnReceipt', {
                                                        onChange: (event) => {
                                                            if (!event.target.checked) setValue('nightReceiptNo', '');
                                                        },
                                                    })}
                                                />
                                                <span className="label-text"><Trans>Übernachtung mit eigenem Beleg</Trans></span>
                                            </label>
                                            <p className="text-xs opacity-70 mt-1" data-testid="ea-travel-night-own-receipt-hint">
                                                <Trans>Eigener Beleg: eigene Buchung und eigener Eigenbeleg; ohne ihn bleibt die Übernachtung Teil der Reise. Die Nummer muss sich von der Reisebelegnummer unterscheiden; der Server prüft auch die automatisch vergebene Nummer.</Trans>
                                            </p>
                                            {nightOwnReceipt && (
                                                <label className="form-control mt-3">
                                                    <span className="label-text"><Trans>Belegnummer Übernachtung</Trans></span>
                                                    <input
                                                        type="text"
                                                        className="input input-bordered"
                                                        maxLength={64}
                                                        aria-label={t`Belegnummer Übernachtung`}
                                                        {...register('nightReceiptNo')}
                                                        required
                                                    />
                                                    {!nightReceiptValid && (
                                                        <span className="text-error-strong text-xs mt-1" data-testid="ea-travel-night-receipt-error">
                                                            <Trans>Bitte eine eigene Belegnummer für die Übernachtung angeben.</Trans>
                                                        </span>
                                                    )}
                                                    {errors.nightReceiptNo && <span className="text-error-strong text-xs mt-1">{errors.nightReceiptNo.message}</span>}
                                                </label>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {saveError && (
                                    <div className="alert alert-error mt-4" role="alert">
                                        <span>{saveError}</span>
                                    </div>
                                )}

                                <div className="mt-4 flex items-center gap-3">
                                    <button type="button" className="btn btn-primary btn-sm"
                                        onClick={() => void handleSubmit(save)()}
                                        disabled={!canSave || isSaving}
                                        aria-describedby={saveBlockers.length > 0 ? 'ea-travel-save-blocker' : undefined}>
                                        <Trans>Reise speichern</Trans>
                                    </button>
                                    {saveBlockers.length > 0 && (
                                        <p className="text-xs text-error-strong" id="ea-travel-save-blocker"
                                            role="status" data-testid="ea-travel-save-blocker">
                                            {saveBlockers.join(' ')}
                                        </p>
                                    )}
                                    {isSaving && <span className="loading loading-spinner loading-sm" role="status"/>}
                                </div>
                            </div>
                        )}

                        {saveMessage && (
                            <div className="alert alert-success mt-4" role="status">
                                <span>{saveMessage}</span>
                            </div>
                        )}
                    </fieldset>
                </div>
            </div>

            <div className="card bg-base-100 border border-base-300 shadow-sm">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Gespeicherte Reisen</Trans></h2>
                    <p className="text-sm opacity-70">
                        <Trans>Reisen des Brands für {monthLabel} {year}. Sie zählen im Monatsbericht als Ausgabe.</Trans>
                    </p>

                    {trips.isLoading && (
                        <span className="loading loading-spinner loading-md mt-4" role="status"/>
                    )}

                    {trips.error && (
                        <div className="alert alert-error mt-4" role="alert">
                            <span><Trans>Die gespeicherten Reisen konnten nicht geladen werden.</Trans></span>
                            <button type="button" className="btn btn-sm" onClick={() => void trips.mutate()}>
                                <Trans>Erneut laden</Trans>
                            </button>
                        </div>
                    )}

                    {deleteError && (
                        <div className="alert alert-error mt-4" role="alert">
                            <span>{deleteError}</span>
                        </div>
                    )}

                    {trips.data && trips.data.trips.length === 0 && (
                        <p className="opacity-70 mt-4"><Trans>Noch keine Reise für diesen Monat gespeichert.</Trans></p>
                    )}

                    {trips.data && trips.data.trips.length > 0 && (
                        <div className="overflow-x-auto mt-4">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Belegnummer</Trans></th>
                                        <th><Trans>Fahrzeug</Trans></th>
                                        <th><Trans>Reiseziel</Trans></th>
                                        <th className="text-right"><Trans>Tage</Trans></th>
                                        <th className="text-right"><Trans>Kilometer</Trans></th>
                                        <th className="text-right"><Trans>Gesamt</Trans></th>
                                        <th className="text-right"><Trans>Betrieblich</Trans></th>
                                        <th><span className="sr-only"><Trans>Aktion</Trans></span></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trips.data.trips.map((trip) => {
                                        const tripLabel = trip.receipt_no ?? String(trip.id);
                                        return (
                                        <tr key={trip.id} data-testid={`ea-travel-trip-${trip.id}`}>
                                            <td>{trip.receipt_no ?? '—'}</td>
                                            <td>{trip.vehicle}</td>
                                            <td>{trip.country}</td>
                                            <td className="text-right">{trip.days}</td>
                                            <td className="text-right">{trip.kilometres.toLocaleString('de-AT')}</td>
                                            <td className="text-right">{cents(trip.total_cents)}</td>
                                            <td className="text-right">{cents(trip.business_cents)}</td>
                                            <td className="text-right">
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost btn-xs text-error-strong"
                                                    onClick={() => void remove(trip)}
                                                    disabled={deletingId !== null}
                                                    aria-label={t`Reise ${tripLabel} löschen`}
                                                >
                                                    <Trans>Löschen</Trans>
                                                </button>
                                            </td>
                                        </tr>
                                        );
                                    })}
                                </tbody>
                                <tfoot>
                                    <tr>
                                        <th colSpan={5}><Trans>Summe</Trans></th>
                                        <th className="text-right">{cents(trips.data.total_cents)}</th>
                                        <th className="text-right">{cents(trips.data.business_cents)}</th>
                                        <th></th>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}

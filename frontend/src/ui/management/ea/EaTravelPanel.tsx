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
    uploadEaDocument,
    EUR_MONTHS,
    type EaReference,
    type EaTravelDayRow,
    type EaTravelNightRow,
    type EaTravelResult,
} from '../../../logic/useEa';
import {
    createEaTravelTrip,
    deleteEaTravelTrip,
    isDuplicateTravelReceiptNo,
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

const wholeNumber = (value: string, fallback: number): number =>
    /^\d+$/.test(value.trim()) ? Number(value.trim()) : fallback;

/** Aufgeschlüsselte Ist-Kosten je Nacht (Index 0 = Nacht 1); null = Pauschale. */
const itemisedNightCosts = (values: TravelFormValues, nights: number): Array<number | null> | undefined => {
    const entries = values.nightCosts.slice(0, nights).map(parseGermanEuroCents);
    return entries.every((value) => value === null) ? undefined : entries;
};

interface Props {
    reference?: EaReference;
    /** Business year from the cockpit; 2026 is the first bookable year. */
    year?: number;
    /** Month from the cockpit — the saved trip belongs to it (FR line). */
    month?: number;
    /**
     * #305: ein im Intake geprüfter Beleg. Er wird erst beim ausdrücklichen
     * Speichern hochgeladen und per `document_id` verknüpft; ein Drop allein
     * schreibt nichts und füllt keine Belegnummer vor.
     */
    intakeFile?: File | null;
    /**
     * #305: Version der Datei aus der Elternkomponente. Sie wechselt bei jedem
     * neuen Intake — auch wenn der Reisen-Tab schon geöffnet ist und das Panel
     * deshalb nicht neu gemountet wird.
     */
    intakeVersion?: number;
}

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx). The bounds mirror the API
// rules (#120/D-104), so an invalid entry is rejected before the request.
const createTravelSchema = () => z.object({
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
    // Issue #285: ganze Einheiten, keine Prozentangabe und keine Zeitableitung.
    nights: z.string().refine((value) => {
        const nights = Number(value);
        return value.trim() !== '' && Number.isInteger(nights) && nights >= 0 && nights <= 366;
    }, t`Bitte 0 bis 366 Nächte angeben`),
    businessDays: z.string().refine((value) => {
        const days = Number(value);
        return value.trim() !== '' && Number.isInteger(days) && days >= 0 && days <= 366;
    }, t`Bitte 0 bis 366 Geschäftstage angeben`),
    businessNights: z.string().refine((value) => {
        const nights = Number(value);
        return value.trim() !== '' && Number.isInteger(nights) && nights >= 0 && nights <= 366;
    }, t`Bitte 0 bis 366 Geschäftsnächte angeben`),
    meals: z.string().refine((value) => ['0', '1', '2'].includes(value),
        t`Bitte null bis zwei Mahlzeiten wählen`),
    withReceipts: z.boolean(),
    // EUE-071/080: Fahrtzeit ist beschreibend und entscheidet über die
    // Hin-/Rückfahrt; sie leitet keinen Betriebsanteil ab.
    travelMinutes: z.string().refine((value) => value.trim() === ''
        || (Number.isInteger(Number(value)) && Number(value) >= 0),
    t`Bitte ganze Minuten für die Fahrtzeit angeben`),
    outboundReturn: z.boolean(),
    // EUE-081: optionale Ist-Kosten als Euro-Text, leer bedeutet Pauschale.
    actualDriveCents: z.string().refine(optionalActualCentsValid,
        t`Tatsächliche Fahrtkosten bitte als gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € angeben`),
    actualNightCents: z.string().refine(optionalActualCentsValid,
        t`Tatsächliche Nächtigungskosten bitte als gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € angeben`),
    nightCosts: z.array(z.string()),
    purpose: z.enum(['Geschäftlich', 'Privat']),
    receiptNo: z.string().max(64, t`Die Belegnummer darf höchstens 64 Zeichen lang sein`),
    nightOwnReceipt: z.boolean(),
    nightReceiptNo: z.string().max(64, t`Die Belegnummer darf höchstens 64 Zeichen lang sein`),
}).superRefine((values, ctx) => {
    const days = Number(values.days);
    const nights = Number(values.nights);

    if (Number.isInteger(nights) && nights > days) {
        ctx.addIssue({
            code: 'custom',
            path: ['nights'],
            message: t`Die Nächte dürfen die Reisetage nicht überschreiten.`,
        });
    }

    if (Number.isInteger(Number(values.businessDays)) && Number(values.businessDays) > days) {
        ctx.addIssue({
            code: 'custom',
            path: ['businessDays'],
            message: t`Geschäftliche Tage dürfen die Reisetage nicht überschreiten.`,
        });
    }

    if (Number.isInteger(Number(values.businessNights)) && Number(values.businessNights) > nights) {
        ctx.addIssue({
            code: 'custom',
            path: ['businessNights'],
            message: t`Geschäftliche Nächte dürfen die Nächte nicht überschreiten.`,
        });
    }

    for (let index = 0; index < Math.max(0, nights); index++) {
        if (!optionalActualCentsValid(values.nightCosts[index] ?? '')) {
            ctx.addIssue({
                code: 'custom',
                path: ['nightCosts', index],
                message: t`Bitte einen gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € je Nacht angeben`,
            });
        }
    }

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
    nights: '0',
    businessDays: '1',
    businessNights: '0',
    meals: '0',
    withReceipts: true,
    travelMinutes: '',
    outboundReturn: false,
    actualDriveCents: '',
    actualNightCents: '',
    nightCosts: [],
    purpose: 'Geschäftlich',
    receiptNo: '',
    nightOwnReceipt: false,
    nightReceiptNo: '',
};

// The receipt number belongs to the save step: editing it must not invalidate
// the calculation that is being saved, so it is registered separately.
type TravelField = 'vehicle' | 'kilometres' | 'passengers' | 'country' | 'days'
    | 'nights' | 'businessDays' | 'businessNights' | 'meals' | 'withReceipts'
    | 'travelMinutes' | 'outboundReturn' | 'actualDriveCents' | 'actualNightCents';

const optionalInteger = (value: string): number | undefined => value.trim() === ''
    ? undefined
    : Number(value);

interface OverviewProps {
    result: EaTravelResult;
    dayPlan: EaTravelDayRow[];
    nightPlan: EaTravelNightRow[];
    days: number;
    nights: number;
    businessDays: number;
    businessNights: number;
}

/** Issue #285: inline Übersicht — Tabelle auf Desktop, Karten auf dem Telefon. */
function TravelOverview({result, dayPlan, nightPlan, days, nights, businessDays, businessNights}: OverviewProps) {
    if (dayPlan.length === 0 && nightPlan.length === 0) {
        return <p className="text-sm opacity-70 mt-4"><Trans>Keine Tages-/Nachtaufteilung gespeichert</Trans></p>;
    }

    const usage = (business: boolean) => business ? t`Geschäftlich` : t`Privat`;
    const hint = (reason: string | null) => reason ?? '—';
    const privateDayCount = days - businessDays;
    const privateNightCount = nights - businessNights;
    const privateDayUnit = privateDayCount === 1 ? t`Tag` : t`Tage`;
    const dayTotalUnit = days === 1 ? t`Tag` : t`Tagen`;
    const nightTotalUnit = nights === 1 ? t`Nacht` : t`Nächten`;
    const privateNightUnit = privateNightCount === 1 ? t`Nacht` : t`Nächte`;
    const dayTotal = cents(result.day_cents);
    const nightTotal = cents(result.night_cents);
    const grandTotal = cents(result.total_cents);
    const businessTotal = cents(result.business_cents);

    return (
        <div className="mt-5 space-y-5" data-testid="ea-travel-overview">
            <section data-testid="ea-travel-day-overview">
                <h4 className="font-semibold"><Trans>Tagesgeld je Tag</Trans></h4>
                <div className="hidden sm:block">
                    <table className="table table-sm">
                        <thead>
                            <tr>
                                <th><Trans>Tag</Trans></th>
                                <th><Trans>Nutzung</Trans></th>
                                <th className="text-right"><Trans>Betrag</Trans></th>
                                <th><Trans>Hinweis</Trans></th>
                            </tr>
                        </thead>
                        <tbody>
                            {dayPlan.map((row) => (
                                <tr key={row.day} data-testid={`ea-travel-day-row-${row.day}`}>
                                    <td>{row.day}</td>
                                    <td>{usage(row.business)}</td>
                                    <td className="text-right">{cents(row.cents)}</td>
                                    <td>{hint(row.reason)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="font-semibold">
                                <th colSpan={4}>
                                    {t`Geschäftlich: ${businessDays} von ${days} ${dayTotalUnit} · Privat: ${privateDayCount} ${privateDayUnit} · Tagesgeld ${dayTotal}`}
                                </th>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <div className="sm:hidden space-y-2 mt-2">
                    {dayPlan.map((row) => (
                        <div key={row.day} className="rounded-box border border-base-300 p-3"
                            data-testid={`ea-travel-day-card-${row.day}`}>
                            <p><strong><Trans>Tag</Trans></strong> {row.day}</p>
                            <p><strong><Trans>Nutzung</Trans></strong> {usage(row.business)}</p>
                            <p><strong><Trans>Betrag</Trans></strong> {cents(row.cents)}</p>
                            <p><strong><Trans>Hinweis</Trans></strong> {hint(row.reason)}</p>
                        </div>
                    ))}
                    <p className="text-sm font-semibold" data-testid="ea-travel-day-total-mobile">
                        {t`Geschäftlich: ${businessDays} von ${days} ${dayTotalUnit} · Privat: ${privateDayCount} ${privateDayUnit} · Tagesgeld ${dayTotal}`}
                    </p>
                </div>
            </section>

            <section data-testid="ea-travel-night-overview">
                <h4 className="font-semibold"><Trans>Nächtigung je Nacht</Trans></h4>
                <div className="hidden sm:block">
                    <table className="table table-sm">
                        <thead>
                            <tr>
                                <th><Trans>Nacht</Trans></th>
                                <th><Trans>Nutzung</Trans></th>
                                <th className="text-right"><Trans>Ist-Kosten</Trans></th>
                                <th className="text-right"><Trans>Betrag</Trans></th>
                                <th><Trans>Hinweis</Trans></th>
                            </tr>
                        </thead>
                        <tbody>
                            {nightPlan.map((row) => (
                                <tr key={row.night} data-testid={`ea-travel-night-row-${row.night}`}>
                                    <td>{row.night}</td>
                                    <td>{usage(row.business)}</td>
                                    <td className="text-right">{row.actual_cents === null ? '—' : cents(row.actual_cents)}</td>
                                    <td className="text-right">{cents(row.cents)}</td>
                                    <td>{hint(row.reason)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="font-semibold">
                                <th colSpan={5}>
                                    {t`Geschäftlich: ${businessNights} von ${nights} ${nightTotalUnit} · Privat: ${privateNightCount} ${privateNightUnit} · Nächtigung ${nightTotal}`}
                                </th>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <div className="sm:hidden space-y-2 mt-2">
                    {nightPlan.map((row) => (
                        <div key={row.night} className="rounded-box border border-base-300 p-3"
                            data-testid={`ea-travel-night-card-${row.night}`}>
                            <p><strong><Trans>Nacht</Trans></strong> {row.night}</p>
                            <p><strong><Trans>Nutzung</Trans></strong> {usage(row.business)}</p>
                            <p><strong><Trans>Ist-Kosten</Trans></strong> {row.actual_cents === null ? '—' : cents(row.actual_cents)}</p>
                            <p><strong><Trans>Betrag</Trans></strong> {cents(row.cents)}</p>
                            <p><strong><Trans>Hinweis</Trans></strong> {hint(row.reason)}</p>
                        </div>
                    ))}
                    <p className="text-sm font-semibold" data-testid="ea-travel-night-total-mobile">
                        {t`Geschäftlich: ${businessNights} von ${nights} ${nightTotalUnit} · Privat: ${privateNightCount} ${privateNightUnit} · Nächtigung ${nightTotal}`}
                    </p>
                </div>
            </section>

            <p className="text-sm font-semibold" data-testid="ea-travel-overview-total">
                {t`Gesamt ${grandTotal} · Davon betrieblich ${businessTotal}`}
            </p>
        </div>
    );
}

export default function EaTravelPanel({
    reference, year = 2026, month = 1, intakeFile = null, intakeVersion = 0,
}: Props) {
    const trips = useEaTravelTrips(year, month);
    // #305: Der geprüfte Beleg kommt als Prop, nicht als Mount-Snapshot. Die
    // Version, die ein erfolgreicher Save verbraucht hat, ist echter
    // Interaktionszustand; der offene Beleg selbst wird während des Renderns
    // aus Prop und verbrauchter Version abgeleitet (kein Effect, kein Remount).
    const [consumedIntakeVersion, setConsumedIntakeVersion] = useState<number | null>(null);
    const pendingIntakeFile = intakeFile !== null && consumedIntakeVersion !== intakeVersion
        ? intakeFile
        : null;
    // Ein nach dem Speichern fehlgeschlagener Upload bleibt für den erneuten
    // Versuch erhalten: derselbe Beleg wird nicht ein zweites Mal hochgeladen.
    const [uploadedIntake, setUploadedIntake] = useState<{version: number; documentId: number} | null>(null);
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
    // Review F2: `Nächte` folgt nur solange `Tage − 1`, wie das Feld nicht vom
    // Nutzer angefasst wurde. Das ist Interaktionszustand, kein aus dem Render
    // ableitbarer Wert (React-Compiler-Regel).
    const [nightsTouched, setNightsTouched] = useState(false);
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
        getValues,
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
    const nightsInput = useWatch({control, name: 'nights'});
    const businessDaysInput = useWatch({control, name: 'businessDays'});
    const businessNightsInput = useWatch({control, name: 'businessNights'});
    const vehicle = vehicleInput === '' ? (vehicles[0]?.name ?? '') : vehicleInput;
    // #144: a vehicle that is not in `reference.vehicle_types` has no rate in
    // the catalogue. There is no silent fallback: the panel says so and blocks
    // the request instead of booking PKW kilometres for an unknown type.
    const vehicleUnknown = reference !== undefined
        && (vehicles.length === 0 || (vehicleInput !== '' && !vehicles.some((entry) => entry.name === vehicleInput)));
    const isPrivate = purpose === 'Privat';

    // Issue #285: die Privatwerte sind abgeleitet und nirgends eingebbar.
    const daysCount = wholeNumber(daysInput, 1);
    const nightsCount = wholeNumber(nightsInput, Math.max(0, daysCount - 1));
    const businessDaysCount = isPrivate ? 0 : wholeNumber(businessDaysInput, daysCount);
    const businessNightsCount = isPrivate ? 0 : wholeNumber(businessNightsInput, nightsCount);
    const privateDays = Math.max(0, daysCount - businessDaysCount);
    const privateNights = Math.max(0, nightsCount - businessNightsCount);

    const monthLabel = EUR_MONTHS[month - 1] ?? String(month);
    const nightReceiptValid = !nightOwnReceipt
        || (nightReceiptNo.trim() !== '' && nightReceiptNo.trim() !== receiptNo.trim());
    // #448: no edit mode in this panel (create only), hence `null` — the
    // exclusion itself is pinned by `isDuplicateTravelReceiptNo` tests.
    const duplicateReceiptNo = isDuplicateTravelReceiptNo(receiptNo, trips.data?.trips ?? [], null);
    // The calculate button needs the trip facts; the save button additionally
    // a calculation that still matches the inputs (#212). A missing receipt
    // number is no blocker — the server assigns one when saving.
    const canCalculate = isValid && vehicle !== '' && !vehicleUnknown;
    const canSave = canCalculate && nightReceiptValid && !duplicateReceiptNo && !isStale;

    // #212: a disabled button names the field or condition that blocks it.
    // The labels are the German labels of the corresponding controls.
    const fieldLabels: Record<keyof TravelFormValues, string> = {
        vehicle: t`Fahrzeug`,
        kilometres: t`Kilometer`,
        passengers: t`Mitfahrer`,
        country: t`Reiseziel`,
        purpose: t`Reiseveranlassung`,
        days: t`Reisetage`,
        nights: t`Nächte`,
        businessDays: t`Geschäftliche Tage`,
        businessNights: t`Geschäftliche Nächte`,
        nightCosts: t`Ist-Kosten je Nacht`,
        meals: t`Mahlzeiten`,
        withReceipts: t`Belege vorhanden`,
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
        ...(duplicateReceiptNo ? [t`Diese Belegnummer ist bereits für eine andere Reise vergeben.`] : []),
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

    // Issue #285: die Reisetage füllen die Nächte mit `Tage − 1` aus, solange
    // das Nachtfeld unberührt ist; beide Geschäftszahlen werden dabei in die
    // neuen Grenzen geklemmt.
    const daysField = register('days', {
        onChange: (event) => {
            const value = Number(event.target.value);

            if (Number.isInteger(value) && value >= 1 && value <= 366) {
                const defaultNights = Math.max(0, value - 1);

                if (!nightsTouched) {
                    setValue('nights', String(defaultNights), {shouldValidate: true});
                }

                if (wholeNumber(getValues('businessDays'), 0) > value) {
                    setValue('businessDays', String(value), {shouldValidate: true});
                }

                if (wholeNumber(getValues('businessNights'), 0) > defaultNights) {
                    setValue('businessNights', String(defaultNights), {shouldValidate: true});
                }
            }

            markStale();
        },
    });
    const nightsField = register('nights', {
        onChange: (event) => {
            setNightsTouched(true);
            const value = Number(event.target.value);

            if (Number.isInteger(value) && value >= 0
                && wholeNumber(getValues('businessNights'), 0) > value) {
                setValue('businessNights', String(value), {shouldValidate: true});
            }

            markStale();
        },
    });
    const purposeField = register('purpose', {onChange: markStale});

    const travelInput = (values: TravelFormValues) => {
        // EUE-081: der Euro-Text wird erst hier in die Whole-Cent-Payload
        // übersetzt; ein leeres Feld bleibt undefiniert und damit der Pauschale.
        const actualDriveCents = parseGermanEuroCents(values.actualDriveCents);
        const bulkNightCents = parseGermanEuroCents(values.actualNightCents);
        const itemised = itemisedNightCosts(values, nightsCount);
        return {
            year,
            month,
            vehicle: values.vehicle === '' ? (vehicles[0]?.name ?? '') : values.vehicle,
            kilometres: Number(values.kilometres),
            passengers: Number(values.passengers),
            country: values.country,
            purpose: values.purpose,
            days: Number(values.days),
            nights: nightsCount,
            business_days: isPrivate ? 0 : businessDaysCount,
            business_nights: isPrivate ? 0 : businessNightsCount,
            meals: Number(values.meals),
            with_receipts: values.withReceipts,
            outbound_return: values.outboundReturn,
            ...(optionalInteger(values.travelMinutes) === undefined ? {} : {
                travel_minutes: optionalInteger(values.travelMinutes),
            }),
            ...(actualDriveCents === null ? {} : {actual_drive_cents: actualDriveCents}),
            ...(itemised !== undefined
                ? {actual_night_cents: itemised}
                : bulkNightCents === null ? {} : {actual_night_cents: bulkNightCents}),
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

        const file = pendingIntakeFile;
        // Ein fehlgeschlagener Reise-Save lässt den bereits hochgeladenen
        // Beleg stehen. Der Retry verwendet ihn, statt dieselbe Datei erneut
        // hochzuladen (D-123 erlaubt doppelte Bytes, erzeugt aber keinen
        // zweiten BD-Datensatz).
        const reusableDocumentId = file !== null && uploadedIntake?.version === intakeVersion
            ? uploadedIntake.documentId
            : null;

        try {
            // #305: der geprüfte Beleg wird erst hier, als Teil des
            // ausdrücklichen Speicherns, hochgeladen. Scheitert der Upload,
            // entsteht keine Reise — ein halb verknüpfter Datensatz bleibt aus.
            let documentId: number | null = reusableDocumentId;

            if (file !== null && documentId === null) {
                // Der Upload verlangt eine eigene Belegnummer. Das ist die
                // Referenz der DATEI — weder die A-Nummer der Reise noch die
                // Lieferanten-Rechnungsnummer aus dem OCR.
                const documentReceiptNo = `BD-${year}-${String(month).padStart(2, '0')}-${Date.now().toString(36)}`;
                try {
                    const stored = await uploadEaDocument({
                        file, year, month, receipt_no: documentReceiptNo,
                    });
                    documentId = stored.document.id;
                    setUploadedIntake({version: intakeVersion, documentId});
                } catch {
                    setSaveError(t`Der geprüfte Beleg konnte nicht hochgeladen werden. Die Reise wurde nicht gespeichert.`);
                    return;
                }
            }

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
                ...(documentId === null ? {} : {document_id: documentId}),
            });
            setResult(null);
            setIsStale(false);
            resetField('receiptNo');
            resetField('nightReceiptNo');
            resetField('nightOwnReceipt');
            // The number comes from the save response — never invent one here.
            const savedReceiptNo = response.trip.receipt_no ?? response.receipt_no ?? '';
            const savedMessage = t`Reise gespeichert und gebucht. Belegnummer: ${savedReceiptNo}.`;
            const linkedFileName = file?.name ?? '';
            setSaveMessage(documentId === null
                ? savedMessage
                : `${savedMessage} ${t`Beleg ${linkedFileName} verknüpft.`}`);
            // Der Beleg ist verbraucht: ein zweites Speichern darf ihn nicht
            // erneut hochladen oder eine zweite Verknüpfung anlegen.
            if (file !== null) {
                setConsumedIntakeVersion(intakeVersion);
                setUploadedIntake(null);
            }
            await trips.mutate();
        } catch {
            setSaveError(t`Die Reise konnte nicht gespeichert werden. Prüfen Sie die Belegnummer – sie darf nur einmal vergeben sein – und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    const actualDriveLabel = result?.actual_drive_cents == null
        ? null
        : cents(result.actual_drive_cents);
    const actualNightLabel = result?.actual_night_cents == null
        ? null
        : cents(result.actual_night_cents);
    const ruleStatus = result?.status?.trim()
        ? result.status
        : t`Innerhalb der Grenzen von 5 Tagen und 15 Nächten.`;
    // #305: Lingui verlangt eine Variable statt eines Property-Zugriffs im Text.
    const intakeFileName = pendingIntakeFile?.name ?? '';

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
                        <Trans>Tagesgeld für Geschäftstage, Nächtigung für Geschäftsnächte. Abzugsfähig sind nur Geschäftstage und Geschäftsnächte; private Tage und Nächte bleiben ohne Abzug.</Trans>
                    </p>

                    {pendingIntakeFile !== null && (
                        <p className="alert alert-info mt-3" role="status" data-testid="ea-travel-intake-file">
                            <Trans>Der geprüfte Beleg {intakeFileName} wird erst beim ausdrücklichen Speichern der Reise hochgeladen und verknüpft.</Trans>
                        </p>
                    )}

                    {/* #206: the fields are grouped by what the user is
                        describing. Each section keeps a four-column grid on
                        desktop and one short column on mobile. */}
                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-fahrt">
                        <legend className="text-sm font-semibold text-primary"><Trans>Fahrt</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Fahrzeug</Trans></span>
                                <select className="select select-bordered min-h-11" {...field('vehicle')} required>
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
                                    className="input input-bordered min-h-11"
                                    aria-label={t`Kilometer`}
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
                                    className="input input-bordered min-h-11"
                                    aria-label={t`Mitfahrer`}
                                    {...field('passengers')}
                                />
                                {errors.passengers && <span className="text-error-strong text-xs mt-1">{errors.passengers.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Reiseziel</Trans></span>
                                <select className="select select-bordered min-h-11" {...field('country')} required>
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
                                    <span className="label-text"><Trans>Reisetage</Trans></span>
                                    <input
                                        type="number"
                                        min={1}
                                        max={366}
                                        className="input input-bordered min-h-11"
                                        aria-label={t`Reisetage`}
                                        {...daysField}
                                        required
                                    />
                                    {errors.days && <span className="text-error-strong text-xs mt-1">{errors.days.message}</span>}
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Das Tagesgeld ist auf 5 Geschäftstage begrenzt.</Trans>
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Nächte</Trans></span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={366}
                                        className="input input-bordered min-h-11"
                                        aria-label={t`Nächte`}
                                        {...nightsField}
                                        required
                                    />
                                    {errors.nights && <span className="text-error-strong text-xs mt-1">{errors.nights.message}</span>}
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Standard: Reisetage minus 1. Die 15-Nächte-Grenze gilt je Monat.</Trans>
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Geschäftliche Tage</Trans></span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={daysCount}
                                        className="input input-bordered min-h-11"
                                        aria-label={t`Geschäftliche Tage`}
                                        {...field('businessDays')}
                                        required
                                    />
                                    {errors.businessDays && <span className="text-error-strong text-xs mt-1">{errors.businessDays.message}</span>}
                                </label>
                                <span className="text-xs opacity-70 mt-1" data-testid="ea-travel-private-days">
                                    {t`Private Tage: ${privateDays} (abgeleitet)`}
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Geschäftliche Nächte</Trans></span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={nightsCount}
                                        className="input input-bordered min-h-11"
                                        aria-label={t`Geschäftliche Nächte`}
                                        {...field('businessNights')}
                                        required
                                    />
                                    {errors.businessNights && <span className="text-error-strong text-xs mt-1">{errors.businessNights.message}</span>}
                                </label>
                                <span className="text-xs opacity-70 mt-1" data-testid="ea-travel-private-nights">
                                    {t`Private Nächte: ${privateNights} (abgeleitet)`}
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Mahlzeiten</Trans></span>
                                    {/* #235: numeric count order (0/1/2) is factual. */}
                                    <select className="select select-bordered min-h-11" {...field('meals')}>
                                        <option value="0"><Trans>keine</Trans></option>
                                        <option value="1"><Trans>eine</Trans></option>
                                        <option value="2"><Trans>zwei</Trans></option>
                                    </select>
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Die Anzahl der Mahlzeiten kürzt das Tagesgeld aller Geschäftstage.</Trans>
                                </span>
                            </div>
                            <div className="flex flex-col">
                                <label className="form-control">
                                    <span className="label-text"><Trans>Belege vorhanden</Trans></span>
                                    <input
                                        type="checkbox"
                                        className="toggle toggle-primary mt-2 min-h-11"
                                        {...field('withReceipts')}
                                    />
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Ohne Beleg gilt die reduzierte Nächtigungspauschale; Ist-Kosten ersetzen die Pauschale.</Trans>
                                </span>
                            </div>
                            <div className="self-end flex flex-col md:col-span-2">
                                <label className="label cursor-pointer justify-start gap-3 p-0 min-h-11">
                                    <input
                                        type="checkbox"
                                        className="checkbox checkbox-primary"
                                        {...field('outboundReturn')}
                                    />
                                    <span className="label-text"><Trans>Hin-/Rückfahrt</Trans></span>
                                </label>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Für Hin-/Rückfahrt entfällt das Tagesgeld in jeder Zeile.</Trans>
                                </span>
                            </div>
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
                                    className="input input-bordered min-h-11"
                                    {...field('actualDriveCents')}
                                />
                                {errors.actualDriveCents && <span className="text-error-strong text-xs mt-1">{errors.actualDriveCents.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Tatsächliche Nächtigungskosten (€)</Trans></span>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    className="input input-bordered min-h-11"
                                    {...field('actualNightCents')}
                                />
                                {errors.actualNightCents && <span className="text-error-strong text-xs mt-1">{errors.actualNightCents.message}</span>}
                            </label>
                            <div className="md:col-span-4">
                                <p className="text-xs opacity-70 mt-3" data-testid="ea-travel-actual-costs-hint">
                                    <Trans>Ist-Kosten ersetzen die Pauschale nur in der betreffenden Nacht; es gibt keine prozentuale Aufteilung.</Trans>
                                </p>
                            </div>
                            {Array.from({length: nightsCount}, (_, index) => {
                                const nightNumber = index + 1;
                                const nightLabel = t`Ist-Kosten Nacht ${nightNumber} (€)`;
                                return (
                                    <label className="form-control" key={index}>
                                        <span className="label-text">{nightLabel}</span>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            className="input input-bordered min-h-11"
                                            aria-label={nightLabel}
                                            {...register(`nightCosts.${index}`, {onChange: markStale})}
                                        />
                                        {errors.nightCosts?.[index] && (
                                            <span className="text-error-strong text-xs mt-1">{errors.nightCosts[index]?.message}</span>
                                        )}
                                    </label>
                                );
                            })}
                        </div>
                    </fieldset>

                    {/* #206: Berechnung, Ergebnis und Speichern gehören
                        zusammen und stehen am Ende der kompakten Abschnitte. */}
                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-travel-section-beleg">
                        <legend className="text-sm font-semibold text-primary"><Trans>Reiseveranlassung und Speichern</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Reiseveranlassung</Trans></span>
                                <select className="select select-bordered min-h-11" {...purposeField} required>
                                    <option value="Geschäftlich"><Trans>Geschäftlich</Trans></option>
                                    <option value="Privat"><Trans>Privat</Trans></option>
                                </select>
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Fahrtzeit (Minuten)</Trans></span>
                                <input
                                    type="number"
                                    min={0}
                                    className="input input-bordered min-h-11"
                                    aria-label={t`Fahrtzeit (Minuten)`}
                                    {...field('travelMinutes')}
                                />
                                {errors.travelMinutes && <span className="text-error-strong text-xs mt-1">{errors.travelMinutes.message}</span>}
                            </label>
                            <div className="md:col-span-2">
                                <p className="text-xs opacity-70 mt-3" data-testid="ea-travel-split-hint">
                                    <Trans>Der betriebliche Anteil entsteht aus den Geschäftstagen und Geschäftsnächten; private Tage und Nächte bleiben ohne Abzug.</Trans>
                                </p>
                            </div>
                        </div>
                        {vehicleUnknown && (
                            <div className="alert alert-warning mt-2" role="status" data-testid="ea-travel-vehicle-unknown">
                                <span><Trans>Transportmittel ist im Katalog nicht definiert.</Trans></span>
                            </div>
                        )}

                        <div className="mt-2">
                            <button type="button" className="btn btn-primary min-h-11"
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

                                <TravelOverview
                                    result={result}
                                    dayPlan={result.day_plan ?? []}
                                    nightPlan={result.night_plan ?? []}
                                    days={result.days ?? daysCount}
                                    nights={result.nights ?? nightsCount}
                                    businessDays={result.business_days ?? businessDaysCount}
                                    businessNights={result.business_nights ?? businessNightsCount}
                                />

                                <div className="mt-6 border-t border-base-300 pt-4">
                                    <h3 className="font-semibold"><Trans>Reise speichern</Trans></h3>
                                    <p className="text-sm opacity-70 mt-1">
                                        <Trans>Beim Speichern entstehen die Ausgabe und die interne Ausgabe für {monthLabel} {year}. Die Belegnummer kennzeichnet die Reise; die Übernachtung kann einen eigenen Beleg haben.</Trans>
                                    </p>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                                        <div className="flex flex-col">
                                            <label className="form-control">
                                                <span className="label-text"><Trans>Belegnummer</Trans></span>
                                                <input
                                                    type="text"
                                                    className="input input-bordered min-h-11"
                                                    maxLength={64}
                                                    aria-label={t`Belegnummer`}
                                                    aria-invalid={duplicateReceiptNo ? true : undefined}
                                                    aria-describedby={duplicateReceiptNo
                                                        ? 'ea-travel-receipt-hint ea-travel-receipt-duplicate-error'
                                                        : undefined}
                                                    {...register('receiptNo')}
                                                />
                                            </label>
                                            {/* #212: no pre-touched red error. An
                                                empty number is allowed; the hint
                                                explains the server assignment. */}
                                            <span id="ea-travel-receipt-hint" className="text-xs opacity-70 mt-1" data-testid="ea-travel-receipt-hint">
                                                <Trans>Die Belegnummer kennzeichnet die gespeicherte Reise und ihre interne Ausgabe. Bleibt das Feld leer, vergibt der Server beim Speichern automatisch eine Nummer.</Trans>
                                            </span>
                                            {duplicateReceiptNo && (
                                                <span id="ea-travel-receipt-duplicate-error" className="text-error-strong text-xs mt-1" data-testid="ea-travel-receipt-duplicate-error">
                                                    <Trans>Diese Belegnummer ist bereits für eine andere Reise vergeben.</Trans>
                                                </span>
                                            )}
                                            {errors.receiptNo && <span className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                                        </div>

                                        {result.night_cents > 0 && (
                                            <div className="rounded-box border border-base-300 bg-base-200 p-3 md:col-span-2">
                                                <label className="label cursor-pointer justify-start gap-3 p-0 min-h-11">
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
                                                    <Trans>Eigener Beleg: eigene Buchung und eine eigene interne Ausgabe; ohne ihn bleibt die Übernachtung Teil der Reise. Die Nummer muss sich von der Reisebelegnummer unterscheiden; der Server prüft auch die automatisch vergebene Nummer.</Trans>
                                                </p>
                                                {nightOwnReceipt && (
                                                    <label className="form-control mt-3">
                                                        <span className="label-text"><Trans>Belegnummer Übernachtung</Trans></span>
                                                        <input
                                                            type="text"
                                                            className="input input-bordered min-h-11"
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

                                    <div className="form-actions mt-4">
                                        <button type="button" className="btn btn-primary min-h-11"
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
                            </div>
                        )}

                        {saveMessage && (
                            <div className="alert alert-success mt-4" role="status" data-testid="ea-travel-save-message">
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
                            <button type="button" className="btn btn-sm min-h-11" onClick={() => void trips.mutate()}>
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
                        <>
                        {/* SB-17: kompakte Karten halten Reisedaten und Löschen mobil erreichbar. */}
                        <div className="md:hidden mt-4 space-y-3" data-testid="ea-travel-cards">
                            {trips.data.trips.map((trip) => {
                                const tripLabel = trip.receipt_no ?? String(trip.id);
                                const noSplit = trip.day_plan === null || trip.day_plan.length === 0;
                                const splitDays = trip.business_days ?? 0;
                                const splitNights = trip.business_nights ?? 0;
                                return (
                                    <article key={trip.id} className="card card-compact bg-base-200 border border-base-300"
                                        data-testid={`ea-travel-trip-card-${trip.id}`}>
                                        <div className="card-body gap-2">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <span className="font-semibold">{tripLabel}</span>
                                                <span className="font-semibold">{cents(trip.total_cents)}</span>
                                            </div>
                                            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                                                <dt className="opacity-60"><Trans>Fahrzeug</Trans></dt>
                                                <dd className="text-right">{trip.vehicle}</dd>
                                                <dt className="opacity-60"><Trans>Reiseziel</Trans></dt>
                                                <dd className="text-right">{trip.country}</dd>
                                                <dt className="opacity-60"><Trans>Tage</Trans></dt>
                                                <dd className="text-right">{trip.days}</dd>
                                                <dt className="opacity-60"><Trans>Kilometer</Trans></dt>
                                                <dd className="text-right">{trip.kilometres.toLocaleString('de-AT')}</dd>
                                                <dt className="opacity-60"><Trans>Aufteilung</Trans></dt>
                                                <dd className="text-right" data-testid={`ea-travel-trip-card-split-${trip.id}`}>
                                                    {noSplit
                                                        ? <Trans>Keine Tages-/Nachtaufteilung gespeichert</Trans>
                                                        : <Trans>{splitDays} Geschäftstage · {splitNights} Geschäftsnächte</Trans>}
                                                </dd>
                                                <dt className="opacity-60"><Trans>Betrieblich</Trans></dt>
                                                <dd className="text-right">{cents(trip.business_cents)}</dd>
                                                {trip.document_name !== null && (
                                                    <>
                                                        <dt className="opacity-60"><Trans>Beleg</Trans></dt>
                                                        <dd className="text-right break-all"
                                                            data-testid={`ea-travel-trip-card-document-${trip.id}`}>{trip.document_name}</dd>
                                                    </>
                                                )}
                                            </dl>
                                            <button
                                                type="button"
                                                className="btn btn-ghost btn-xs text-error-strong min-h-11 self-start"
                                                onClick={() => void remove(trip)}
                                                disabled={deletingId !== null}
                                                aria-label={t`Reise ${tripLabel} löschen`}
                                            >
                                                <Trans>Löschen</Trans>
                                            </button>
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                        <div className="hidden md:block overflow-x-auto mt-4" data-testid="ea-travel-desktop-list">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Belegnummer</Trans></th>
                                        <th><Trans>Fahrzeug</Trans></th>
                                        <th><Trans>Reiseziel</Trans></th>
                                        <th className="text-right"><Trans>Tage</Trans></th>
                                        <th className="text-right"><Trans>Kilometer</Trans></th>
                                        <th><Trans>Aufteilung</Trans></th>
                                        <th className="text-right"><Trans>Gesamt</Trans></th>
                                        <th className="text-right"><Trans>Betrieblich</Trans></th>
                                        <th><span className="sr-only"><Trans>Aktion</Trans></span></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trips.data.trips.map((trip) => {
                                        const tripLabel = trip.receipt_no ?? String(trip.id);
                                        const documentName = trip.document_name;
                                        const noSplit = trip.day_plan === null || trip.day_plan.length === 0;
                                        const splitDays = trip.business_days ?? 0;
                                        const splitNights = trip.business_nights ?? 0;
                                        const splitLabel = t`${splitDays} Geschäftstage · ${splitNights} Geschäftsnächte`;
                                        return (
                                        <tr key={trip.id} data-testid={`ea-travel-trip-${trip.id}`}>
                                            <td>
                                                {trip.receipt_no ?? '—'}
                                                {documentName !== null && (
                                                    <span className="block text-xs opacity-70"
                                                          data-testid={`ea-travel-trip-document-${trip.id}`}>
                                                        {t`Beleg: ${documentName}`}
                                                    </span>
                                                )}
                                            </td>
                                            <td>{trip.vehicle}</td>
                                            <td>{trip.country}</td>
                                            <td className="text-right">{trip.days}</td>
                                            <td className="text-right">{trip.kilometres.toLocaleString('de-AT')}</td>
                                            <td data-testid={`ea-travel-trip-split-${trip.id}`}>
                                                {noSplit
                                                    ? <Trans>Keine Tages-/Nachtaufteilung gespeichert</Trans>
                                                    : splitLabel}
                                            </td>
                                            <td className="text-right">{cents(trip.total_cents)}</td>
                                            <td className="text-right">{cents(trip.business_cents)}</td>
                                            <td className="text-right">
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost btn-xs text-error-strong min-h-11"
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
                                        <th colSpan={6}><Trans>Summe</Trans></th>
                                        <th className="text-right">{cents(trips.data.total_cents)}</th>
                                        <th className="text-right">{cents(trips.data.business_cents)}</th>
                                        <th></th>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                        </>
                    )}
                </div>
            </div>
        </>
    );
}

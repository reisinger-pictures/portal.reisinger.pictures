import { useEffect, useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { firstServerValidationError, localTodayIsoDate } from '../../../logic/eaInputGuards';
import { createEaHour, EUR_MONTHS as MONTHS, useEaHours, useEaReference } from '../../../logic/useEa';
import { sortGerman } from '../../../logic/sortGerman';

interface Props {
    year: number;
    month: number;
}

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createHoursSchema = () => z.object({
    // D-116 (#119): date and time are the input; month and day are derived by
    // the server. The form never sends a bare day again.
    date: z.string().refine((value) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const [year, month, day] = value.split('-').map(Number);
        const parsed = new Date(year, month - 1, day);
        return parsed.getFullYear() === year
            && parsed.getMonth() === month - 1
            && parsed.getDate() === day;
    }, t`Bitte ein gültiges Datum angeben`),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, t`Bitte eine Uhrzeit als HH:MM angeben`),
    hours: z.string().refine((value) => {
        const minutes = Math.round(Number(value.replace(',', '.')) * 60);
        return Number.isFinite(minutes) && minutes > 0;
    }, t`Geben Sie eine positive Stundenzahl an`),
    project: z.string(),
    description: z.string(),
});

type HoursFormValues = z.infer<ReturnType<typeof createHoursSchema>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** #404: die deutsche Servermeldung (422) unverändert zeigen, Feldmeldung zuerst. */
const readServerError = (cause: unknown, fallback: string): string => {
    const fieldError = firstServerValidationError(cause);
    if (fieldError !== null) return fieldError;
    const info = isRecord(cause) && 'info' in cause ? cause.info : null;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

const minutesOf = (value: string): number => Math.round(Number(value.replace(',', '.')) * 60);

const pad = (value: number): string => String(value).padStart(2, '0');

// D-116: suggest "today/now" when the cockpit month is the current month;
// otherwise the first day of the selected month, so a save never lands in a
// different month than the one the panel is showing.
const initialValues = (year: number, month: number): HoursFormValues => {
    const now = new Date();
    const inCurrentMonth = now.getFullYear() === year && now.getMonth() + 1 === month;
    const day = inCurrentMonth ? now.getDate() : 1;

    return {
        date: `${year}-${pad(month)}-${pad(day)}`,
        time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
        hours: '',
        project: '',
        description: '',
    };
};

/** SB-15: the calendar period a valid `YYYY-MM-DD` date belongs to. */
const datePeriod = (value: string): {year: number; month: number} | null => {
    const [year, month, day] = value.split('-').map(Number);
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    const parsed = new Date(year, month - 1, day);
    if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return null;
    return {year, month};
};

const formatDate = (date: string): string => {
    const [year, month, day] = date.split('-');
    return year && month && day ? `${day}.${month}.${year}` : date;
};

const formatDuration = (minutes: number): string => {
    const wholeHours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${wholeHours} h ${rest} min`;
};

export default function EaHoursPanel({year, month}: Props) {
    // SB-15 (option a): the panel displays its own period, seeded from the
    // cockpit props. A save whose date lies in another month switches the
    // display to that month instead of silently booking into an invisible
    // list; a cockpit change re-seeds the display (effect below).
    const [displayYear, setDisplayYear] = useState(year);
    const [displayMonth, setDisplayMonth] = useState(month);
    const [savedNotice, setSavedNotice] = useState<string | null>(null);
    const hours = useEaHours(displayYear, displayMonth);
    // #145: EUE-006 allows only the brand-scoped project catalogue
    // (`reference.ea_projects`); free text no longer reaches the API.
    const reference = useEaReference();
    // #235: sorted render copy; the reference data keeps its API order.
    const projects = sortGerman(reference.data?.ea_projects ?? [], (project) => project.name);
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // SB-20: Feldfehler und Eingaben per `aria-describedby`/`aria-invalid` verknüpfen.
    const uid = useId().replace(/:/g, '');
    const dateErrorId = `${uid}-date-error`;
    const timeErrorId = `${uid}-time-error`;
    const hoursErrorId = `${uid}-hours-error`;
    const {register, handleSubmit, reset, control, formState: {errors, isValid}} = useForm<HoursFormValues>({
        resolver: zodResolver(createHoursSchema()),
        defaultValues: initialValues(year, month),
        // `onChange` keeps `isValid` live for the disabled save button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    // #257: the cockpit keeps this panel mounted when the month changes inside
    // the page; `defaultValues` alone would leave the date in the previous
    // month. Re-deriving it from the same props makes an in-page switch and a
    // direct URL load follow the identical path. The display period follows
    // the props during render (React's adjust-state-on-prop-change pattern);
    // the effect below only re-seeds the RHF form.
    const [propPeriod, setPropPeriod] = useState({year, month});
    if (propPeriod.year !== year || propPeriod.month !== month) {
        setPropPeriod({year, month});
        setDisplayYear(year);
        setDisplayMonth(month);
        setSavedNotice(null);
    }

    useEffect(() => {
        reset(initialValues(year, month));
    }, [year, month, reset]);

    // SB-15: warn before saving when the entered date leaves the displayed month.
    const watchedDate = useWatch({control, name: 'date'}) ?? '';
    const enteredPeriod = datePeriod(watchedDate);
    const crossMonthPeriod = enteredPeriod !== null
        && (enteredPeriod.year !== displayYear || enteredPeriod.month !== displayMonth)
        ? enteredPeriod
        : null;

    const submit = async (values: HoursFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);
        setSavedNotice(null);

        try {
            await createEaHour({
                date: values.date,
                time: values.time,
                minutes: minutesOf(values.hours),
                project: values.project.trim() === '' ? null : values.project.trim(),
                description: values.description.trim() === '' ? null : values.description.trim(),
            });
            // SB-15: land where the user typed, and show that month — the row
            // must not vanish into a list the panel is not displaying.
            const target = datePeriod(values.date) ?? {year: displayYear, month: displayMonth};
            if (target.year !== displayYear || target.month !== displayMonth) {
                const targetMonthName = MONTHS[target.month - 1];
                const targetYear = target.year;
                setDisplayYear(target.year);
                setDisplayMonth(target.month);
                reset(initialValues(target.year, target.month));
                setSavedNotice(t`Die Stunde wurde im Monat ${targetMonthName} ${targetYear} gespeichert.`);
                // The new SWR key fetches its list on subscription.
            } else {
                reset(initialValues(displayYear, displayMonth));
                setSavedNotice(t`Die Stunde wurde gespeichert.`);
                void hours.mutate();
            }
        } catch (cause) {
            setSaveError(readServerError(
                cause,
                t`Die Stunden konnten nicht gespeichert werden. Prüfen Sie den Zeitraum und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsSaving(false);
        }
    };

    if (hours.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Stundenbuch wird geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (hours.error || !hours.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Stundenbuch nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Das Stundenbuch konnte nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie es erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={() => void hours.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const entries = hours.data.hours;
    const crossMonthName = crossMonthPeriod !== null ? MONTHS[crossMonthPeriod.month - 1] : '';
    const crossMonthYear = crossMonthPeriod?.year ?? 0;
    const crossMonthHint = crossMonthPeriod !== null
        ? t`Das Datum liegt im Monat ${crossMonthName} ${crossMonthYear} und wird dort gespeichert. Nach dem Speichern zeigt die Liste diesen Monat.`
        : null;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Stundenbuch</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Geleistete Stunden im Monat. Zeiten werden als Stunden und Minuten angezeigt.</Trans>
                </p>
                <p className="text-sm mt-1" data-testid="ea-hours-displayed-month">
                    <Trans>Angezeigter Monat</Trans>:{' '}
                    <span className="font-semibold">{MONTHS[displayMonth - 1]} {displayYear}</span>
                </p>

                <div className="rounded-box border border-base-300 p-4 mt-4">
                    <div className="text-sm opacity-60"><Trans>Summe im Monat</Trans></div>
                    <div className="text-2xl font-bold">{formatDuration(hours.data.total_minutes)}</div>
                </div>

                {entries.length === 0 ? (
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Stunden erfasst. Tragen Sie unten die erste Leistung ein.</Trans>
                    </p>
                ) : (
                    <>
                        {/* SB-17: auf schmalen Viewports Karten statt der nur
                            horizontal scrollbareren Tabelle. */}
                        <div className="md:hidden mt-4 space-y-3" data-testid="ea-hours-cards">
                            {entries.map((entry) => (
                                <article key={entry.id} className="card card-compact bg-base-200 border border-base-300">
                                    <div className="card-body gap-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <span className="font-semibold">{formatDate(entry.date)}</span>
                                            <span className="font-semibold">{formatDuration(entry.minutes)}</span>
                                        </div>
                                        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                                            <dt className="opacity-60"><Trans>Uhrzeit</Trans></dt>
                                            <dd className="text-right">{entry.time}</dd>
                                            <dt className="opacity-60"><Trans>Projekt</Trans></dt>
                                            <dd className="text-right">{entry.project ?? '—'}</dd>
                                            <dt className="opacity-60"><Trans>Beschreibung</Trans></dt>
                                            <dd className="text-right">{entry.description ?? '—'}</dd>
                                        </dl>
                                    </div>
                                </article>
                            ))}
                        </div>
                        <div className="hidden md:block overflow-x-auto mt-4">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Datum</Trans></th>
                                        <th><Trans>Uhrzeit</Trans></th>
                                        <th><Trans>Dauer</Trans></th>
                                        <th><Trans>Projekt</Trans></th>
                                        <th><Trans>Beschreibung</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {entries.map((entry) => (
                                        <tr key={entry.id}>
                                            <td>{formatDate(entry.date)}</td>
                                            <td>{entry.time}</td>
                                            <td>{formatDuration(entry.minutes)}</td>
                                            <td>{entry.project ?? '—'}</td>
                                            <td>{entry.description ?? '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Stunden eintragen</Trans></h3>
                {/* SB-07: echtes Formular — Enter speichert wie im Buchungsdialog.
                    SB-16: die Erfolgsmeldung verschwindet beim nächsten Tippen. */}
                <form onSubmit={handleSubmit(submit)} noValidate onChange={() => setSavedNotice(null)}>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                    <label className="form-control">
                        <span className="label-text"><Trans>Datum</Trans></span>
                        <input type="date" className="input input-bordered min-h-11 md:min-h-0" max={localTodayIsoDate()}
                            {...register('date')} required
                            aria-invalid={errors.date ? true : undefined}
                            aria-describedby={errors.date ? dateErrorId : undefined}/>
                        {errors.date && <span id={dateErrorId} className="text-error-strong text-xs mt-1">{errors.date.message}</span>}
                        {crossMonthHint !== null && (
                            <span className="text-warning-strong text-xs mt-1" role="status" data-testid="ea-hours-cross-month-hint">
                                {crossMonthHint}
                            </span>
                        )}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Uhrzeit</Trans></span>
                        <input type="time" className="input input-bordered min-h-11 md:min-h-0"
                            {...register('time')} required
                            aria-invalid={errors.time ? true : undefined}
                            aria-describedby={errors.time ? timeErrorId : undefined}/>
                        {errors.time && <span id={timeErrorId} className="text-error-strong text-xs mt-1">{errors.time.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Stunden</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                            {...register('hours')} required
                            aria-invalid={errors.hours ? true : undefined}
                            aria-describedby={errors.hours ? hoursErrorId : undefined}/>
                        {errors.hours && <span id={hoursErrorId} className="text-error-strong text-xs mt-1">{errors.hours.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Projekt</Trans></span>
                        <select className="select select-bordered min-h-11 md:min-h-0" {...register('project')}>
                            <option value=""><Trans>Kein Projekt</Trans></option>
                            {projects.map((project) => (
                                <option key={project.id} value={project.name}>{project.name}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Beschreibung</Trans></span>
                        <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('description')}/>
                    </label>
                </div>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                {savedNotice !== null && (
                    <div className="alert alert-success mt-4" role="status" data-testid="ea-hours-saved-notice">
                        <span>{savedNotice}</span>
                    </div>
                )}

                <div className="form-actions mt-4">
                    <button type="submit" className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                        disabled={!isValid || isSaving}>
                        <Trans>Stunden speichern</Trans>
                    </button>
                </div>
                </form>
            </div>
        </div>
    );
}

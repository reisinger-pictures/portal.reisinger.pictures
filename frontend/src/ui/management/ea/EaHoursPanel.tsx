import { useEffect, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { createEaHour, useEaHours, useEaReference } from '../../../logic/useEa';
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
    const hours = useEaHours(year, month);
    // #145: EUE-006 allows only the brand-scoped project catalogue
    // (`reference.ea_projects`); free text no longer reaches the API.
    const reference = useEaReference();
    // #235: sorted render copy; the reference data keeps its API order.
    const projects = sortGerman(reference.data?.ea_projects ?? [], (project) => project.name);
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const {register, handleSubmit, reset, formState: {errors, isValid}} = useForm<HoursFormValues>({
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
    // direct URL load follow the identical path.
    useEffect(() => {
        reset(initialValues(year, month));
    }, [year, month, reset]);

    const submit = async (values: HoursFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        try {
            await createEaHour({
                date: values.date,
                time: values.time,
                minutes: minutesOf(values.hours),
                project: values.project.trim() === '' ? null : values.project.trim(),
                description: values.description.trim() === '' ? null : values.description.trim(),
            });
            reset(initialValues(year, month));
            void hours.mutate();
        } catch {
            setSaveError(t`Die Stunden konnten nicht gespeichert werden. Prüfen Sie den Zeitraum und versuchen Sie es erneut.`);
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
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void hours.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const entries = hours.data.hours;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Stundenbuch</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Geleistete Stunden im Monat. Zeiten werden als Stunden und Minuten angezeigt.</Trans>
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
                    <div className="overflow-x-auto mt-4">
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
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Stunden eintragen</Trans></h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                    <label className="form-control">
                        <span className="label-text"><Trans>Datum</Trans></span>
                        <input type="date" className="input input-bordered"
                            {...register('date')} required/>
                        {errors.date && <span className="text-error-strong text-xs mt-1">{errors.date.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Uhrzeit</Trans></span>
                        <input type="time" className="input input-bordered"
                            {...register('time')} required/>
                        {errors.time && <span className="text-error-strong text-xs mt-1">{errors.time.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Stunden</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered"
                            {...register('hours')} required/>
                        {errors.hours && <span className="text-error-strong text-xs mt-1">{errors.hours.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Projekt</Trans></span>
                        <select className="select select-bordered" {...register('project')}>
                            <option value=""><Trans>Kein Projekt</Trans></option>
                            {projects.map((project) => (
                                <option key={project.id} value={project.name}>{project.name}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Beschreibung</Trans></span>
                        <input type="text" className="input input-bordered" {...register('description')}/>
                    </label>
                </div>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="form-actions mt-4">
                    <button type="button" className="btn btn-primary btn-sm"
                        onClick={() => void handleSubmit(submit)()} disabled={!isValid || isSaving}>
                        <Trans>Stunden speichern</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

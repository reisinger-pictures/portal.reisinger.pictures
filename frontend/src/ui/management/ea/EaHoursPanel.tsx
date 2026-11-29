import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { createEaHour, useEaHours, useEaReference } from '../../../logic/useEa';

interface Props {
    year: number;
    month: number;
}

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createHoursSchema = () => z.object({
    // #119: the API stores `day` as required (1–31). The form therefore asks
    // for it and never sends `null` any more.
    day: z.string().refine((value) => {
        const day = Number(value);
        return value.trim() !== '' && Number.isInteger(day) && day >= 1 && day <= 31;
    }, t`Tag zwischen 1 und 31 angeben`),
    hours: z.string().refine((value) => {
        const minutes = Math.round(Number(value.replace(',', '.')) * 60);
        return Number.isFinite(minutes) && minutes > 0;
    }, t`Geben Sie eine positive Stundenzahl an`),
    project: z.string(),
    description: z.string(),
});

type HoursFormValues = z.infer<ReturnType<typeof createHoursSchema>>;

const minutesOf = (value: string): number => Math.round(Number(value.replace(',', '.')) * 60);

// #119: suggest today's day of month inside the selected month, so the field is
// never empty by default; the entry is still booked in the cockpit month.
const initialValues = (): HoursFormValues => ({
    day: String(new Date().getDate()),
    hours: '',
    project: '',
    description: '',
});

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
    const projects = reference.data?.ea_projects ?? [];
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const {register, handleSubmit, reset, formState: {errors, isValid}} = useForm<HoursFormValues>({
        resolver: zodResolver(createHoursSchema()),
        defaultValues: initialValues(),
        // `onChange` keeps `isValid` live for the disabled save button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    const submit = async (values: HoursFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        try {
            await createEaHour({
                year,
                month,
                day: Number(values.day),
                minutes: minutesOf(values.hours),
                project: values.project.trim() === '' ? null : values.project.trim(),
                description: values.description.trim() === '' ? null : values.description.trim(),
            });
            reset(initialValues());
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
                                    <th><Trans>Tag</Trans></th>
                                    <th><Trans>Dauer</Trans></th>
                                    <th><Trans>Projekt</Trans></th>
                                    <th><Trans>Beschreibung</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {entries.map((entry) => (
                                    <tr key={entry.id}>
                                        <td>{entry.day ?? '—'}</td>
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
                        <span className="label-text"><Trans>Tag</Trans></span>
                        <input type="number" min={1} max={31} step={1} className="input input-bordered"
                            {...register('day')} required/>
                        {errors.day && <span className="text-error-strong text-xs mt-1">{errors.day.message}</span>}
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
                    <label className="form-control">
                        <span className="label-text"><Trans>Beschreibung</Trans></span>
                        <input type="text" className="input input-bordered" {...register('description')}/>
                    </label>
                </div>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="mt-4">
                    <button type="button" className="btn btn-primary btn-sm"
                        onClick={() => void handleSubmit(submit)()} disabled={!isValid || isSaving}>
                        <Trans>Stunden speichern</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

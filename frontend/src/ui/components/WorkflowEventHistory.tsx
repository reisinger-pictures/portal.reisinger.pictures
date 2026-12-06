import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { WorkflowEvent } from '../../logic/workflowEvents';

/** UTC-based so an event reads the same in every viewer's timezone. */
function formatEventTimestamp(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}.${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

interface WorkflowEventHistoryProps {
    events: WorkflowEvent[];
}

/** The chronik section shared by both workflow detail dialogs. */
export default function WorkflowEventHistory({ events }: WorkflowEventHistoryProps) {
    // The `t` macro only runs here, inside the render body.
    const trackName = (track: string): string => {
        switch (track) {
            case 'project': return t`Projekt`;
            case 'photo': return t`Bildbearbeitung`;
            default: return track;
        }
    };

    const statusName = (status: string | null): string => {
        switch (status) {
            case null: return '–';
            case 'anfrage': return t`Anfrage`;
            case 'angebot': return t`Angebot`;
            case 'beauftragt': return t`Beauftragt`;
            case 'rechnung': return t`Rechnung`;
            case 'bezahlt': return t`Bezahlt`;
            case 'veröffentlicht': return t`Veröffentlicht`;
            case 'abgeschlossen': return t`Abgeschlossen`;
            case 'storniert': return t`Storniert`;
            case 'nicht_importiert': return t`Nicht importiert`;
            case 'importiert': return t`Importiert`;
            case 'culling': return t`Culling`;
            case 'bearbeitung': return t`Bearbeitung`;
            case 'exportiert': return t`Exportiert`;
            case 'abgebrochen': return t`Abgebrochen`;
            default: return status;
        }
    };

    if (events.length === 0) return null;

    return (
        <section className="md:col-span-2 border-t border-base-300 pt-3" data-testid="workflow-event-history">
            <h3 className="font-bold text-sm"><Trans>Chronik</Trans></h3>
            <ul className="mt-2 space-y-1 text-xs text-base-content/70">
                {events.map(event => (
                    <li key={event.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="badge badge-ghost badge-sm">{trackName(event.track)}</span>
                        <span>{statusName(event.from_status)} → {statusName(event.to_status)}</span>
                        <span>{event.user_name ?? '–'}</span>
                        <span>{formatEventTimestamp(event.created_at)}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

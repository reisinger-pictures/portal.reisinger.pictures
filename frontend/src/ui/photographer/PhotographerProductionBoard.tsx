import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useProductionBoard, PhotoJob, PhotoJobInput } from '../../logic/useProductionBoard';
import { useIsDesktop, useIsPointerFine } from '../../logic/useMediaQuery';
import { usePermissions } from '../../logic/usePermissions';
import { useUI } from '../components/UIContext';
import KanbanBoard, { KanbanColumnDef } from '../components/KanbanBoard';
import ErrorMessage from '../components/ErrorMessage';
import PhotoJobModal from './components/PhotoJobModal';

const createProductionColumns = (): KanbanColumnDef[] => [
    { status: 'nicht_importiert', label: t`Nicht importiert` },
    { status: 'importiert', label: t`Importiert` },
    { status: 'culling', label: t`Culling` },
    { status: 'bearbeitung', label: t`Bearbeitung` },
    { status: 'exportiert', label: t`Exportiert` },
    { status: 'abgebrochen', label: t`Abgebrochen` },
];

interface PhotographerProductionBoardProps {
    embedded?: boolean;
}

export default function PhotographerProductionBoard({ embedded = false }: PhotographerProductionBoardProps) {
    const { photoJobs, isLoading, error, create, update, move, remove, handoffToProject } = useProductionBoard();
    const { canAccessProductionBoard, isSuperAdmin } = usePermissions();
    const isDesktop = useIsDesktop();
    const hasFinePointer = useIsPointerFine();
    const disallowDrag = !isSuperAdmin || !isDesktop || !hasFinePointer;
    const { showToast, confirm } = useUI();
    const columns = createProductionColumns();

    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<PhotoJob | null>(null);
    const [defaultStatus, setDefaultStatus] = useState(columns[0].status);
    // PJ-18: the full note is one tap away on touch, not only a hover tooltip.
    const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);

    if (!canAccessProductionBoard) {
        return <div className="p-10"><ErrorMessage message={t`Kein Zugriff auf dieses Board.`} /></div>;
    }
    if (isLoading) {
        return <div className="p-10 flex justify-center"><span className="loading loading-spinner loading-lg"></span></div>;
    }
    if (error) {
        return <div className="p-10"><ErrorMessage message={t`Fehler beim Laden der Aufträge.`} /></div>;
    }

    const items = photoJobs ?? [];

    const openNew = (status: string) => {
        setEditing(null);
        setDefaultStatus(status);
        setModalOpen(true);
    };

    const openEdit = (item: PhotoJob) => {
        setEditing(item);
        setDefaultStatus(item.status);
        setModalOpen(true);
    };

    const handleSave = async (input: PhotoJobInput) => {
        if (editing) {
            await update(editing.id, input);
            showToast('success', t`Auftrag aktualisiert`);
        } else {
            await create(input);
            showToast('success', t`Auftrag angelegt`);
        }
    };

    const handleHandoffToProject = async (item: PhotoJob) => {
        try {
            await handoffToProject(item.id);
            showToast('success', t`In Projekt übernommen`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Projektübernahme fehlgeschlagen`);
        }
    };

    const handleDelete = async (item: PhotoJob) => {
        const name = item.name ?? '';
        if (!(await confirm({
            title: t`Auftrag löschen?`,
            message: t`Möchtest du den Auftrag "${name}" wirklich löschen?`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        }))) return;
        try {
            await remove(item.id);
            showToast('success', t`Auftrag gelöscht`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Löschen fehlgeschlagen`);
        }
    };

    const renderColumnHeader = (status: string, label: string) => (
        <div className="flex items-center justify-between px-3 py-2 bg-base-300/60 border-b border-base-300">
            <div className="flex items-center gap-2 font-bold text-sm">
                {label}
                <span className="badge badge-ghost badge-sm">{items.filter(i => i.status === status).length}</span>
            </div>
            <button
                type="button"
                className="btn btn-primary btn-sm btn-circle border-0 min-h-11 min-w-11"
                title={t`Neuer Auftrag`}
                aria-label={t`Neuer Auftrag in ${label}`}
                onClick={() => openNew(status)}
            >
                <span className="iconify mdi--plus"></span>
            </button>
        </div>
    );

    const renderCard = (item: PhotoJob) => {
        // Lingui requires a variable inside t`…`.
        const jobName = item.name ?? '';
        return (
        <div className={`card card-body p-3 bg-base-100 shadow-sm border border-base-300 rounded-lg hover:border-primary ${item.status === 'abgebrochen' ? 'opacity-70' : ''}`}>
            <div className="flex items-start justify-between gap-2">
                <div className="font-semibold leading-tight">{item.name}</div>
                <button
                    type="button"
                    className="btn btn-circle btn-sm btn-ghost min-h-11 min-w-11"
                    aria-label={t`Auftrag ${jobName} löschen`}
                    title={t`Auftrag löschen`}
                    onClick={() => handleDelete(item)}
                >
                    <span className="iconify mdi--trash-can-outline text-error"></span>
                </button>
            </div>
            {(item.lightroom_catalog_is_mine === true || isSuperAdmin) && item.lightroom_catalog && (
                <div className="flex flex-wrap items-center gap-1 mt-1">
                    <span className="badge badge-ghost">{item.lightroom_catalog}</span>
                </div>
            )}
            {(item.total_count > 0 || item.selected_count > 0) && (
                <div className="text-xs text-base-content/70">
                    {item.selected_count} / {item.total_count} {t`Bilder`}
                </div>
            )}
            {item.notes && (
                <div className="flex items-start gap-1 text-xs text-base-content/70 mt-1 min-w-0">
                    <span className="iconify mdi--note-text-outline shrink-0"></span>
                    {expandedNoteId === item.id ? (
                        <span className="min-w-0 break-words">
                            {item.notes}{' '}
                            <button type="button" className="btn btn-ghost btn-xs min-h-11 px-1" onClick={() => setExpandedNoteId(null)} aria-label={t`Notiz zu ${jobName} einklappen`}><Trans>Weniger</Trans></button>
                        </span>
                    ) : (
                        <span className="flex items-center gap-1 min-w-0">
                            <span className="tooltip line-clamp-2 min-w-0" data-tip={item.notes}>{item.notes}</span>
                            <button type="button" className="btn btn-ghost btn-xs min-h-11 px-1 shrink-0" onClick={() => setExpandedNoteId(item.id)} aria-label={t`Notiz zu ${jobName} vollständig anzeigen`}><Trans>Mehr</Trans></button>
                        </span>
                    )}
                </div>
            )}
            <div className="flex items-center mt-1">
                <span className="badge badge-outline gap-1">
                    <span className="iconify mdi--account"></span>
                    {item.assignee ? item.assignee.name : (item.owner?.name ?? t`Unbekannt`)}
                </span>
            </div>
            <select
                className="select select-sm select-bordered mt-2 w-full min-h-11"
                aria-label={t`Status für Auftrag ${jobName} ändern`}
                value={item.status}
                onChange={(e) => {
                    const newStatus = e.target.value;
                    const endPosition = items.filter(i => i.status === newStatus && i.id !== item.id).length;
                    move(item.id, newStatus, endPosition).catch((err: unknown) => {
                        showToast('error', err instanceof Error ? err.message : t`Verschieben fehlgeschlagen`);
                    });
                }}
            >
                {columns.map(col => (
                    <option key={col.status} value={col.status}>{col.label}</option>
                ))}
            </select>
            <div className="flex flex-wrap items-center gap-2 mt-2">
                <button type="button" onClick={() => openEdit(item)} className="btn btn-sm btn-outline min-h-11"><Trans>Details</Trans></button>
                {isSuperAdmin && (item.other_track_status !== null
                    ? <span className="badge badge-success"><Trans>Übernommen</Trans></span>
                    : (
                        <button type="button" onClick={() => handleHandoffToProject(item)} className="btn btn-sm btn-outline btn-success min-h-11">
                            <Trans>In Projekt übernehmen</Trans>
                        </button>
                    ))}
            </div>
        </div>
        );
    };

    // PJ-08: on a phone the six columns stack, so the target column is far
    // below the fold. The chips name every column with its count and scroll to
    // it; the same information already sits in each column header.
    const columnJumpBar = (
        <div className="lg:hidden flex flex-wrap gap-2" role="group" aria-label={t`Zu Spalte springen`}>
            {columns.map(col => (
                <button
                    key={col.status}
                    type="button"
                    className="btn btn-sm min-h-11"
                    onClick={() => {
                        const target = document.getElementById(`kanban-column-${col.status}`);
                        target?.scrollIntoView?.({behavior: 'smooth', block: 'start'});
                    }}
                >
                    {col.label}
                    <span className="badge badge-ghost badge-sm">{items.filter(i => i.status === col.status).length}</span>
                </button>
            ))}
        </div>
    );

    return (
        <>
            <KanbanBoard
                title={t`Bildbearbeitung`}
                icon="mdi--image-edit"
                columns={columns}
                items={items}
                onMove={(id, status, position) => {
                    move(id, status, position).catch((err: unknown) => {
                        showToast('error', err instanceof Error ? err.message : t`Verschieben fehlgeschlagen`);
                    });
                }}
                renderColumnHeader={renderColumnHeader}
                renderCard={renderCard}
                disallowDrag={disallowDrag}
                embedded={embedded}
                beforeColumns={(
                    <>
                        {disallowDrag && (
                            <p className="text-sm opacity-70 mb-2" role="status"><Trans>Statuswechsel über die Auswahl auf der Karte.</Trans></p>
                        )}
                        {columnJumpBar}
                    </>
                )}
            />
            <PhotoJobModal
                isOpen={modalOpen}
                onClose={() => setModalOpen(false)}
                defaultStatus={defaultStatus}
                statusOptions={columns.map(c => ({ value: c.status, label: c.label }))}
                editing={editing}
                onSave={handleSave}
            />
        </>
    );
}
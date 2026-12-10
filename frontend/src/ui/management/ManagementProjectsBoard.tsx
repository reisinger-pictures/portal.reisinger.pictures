import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState, type DragEvent } from 'react';
import { useProjectsBoard, Project, ProjectInput } from '../../logic/useProjectsBoard';
import { useIsDesktop, useIsPointerFine } from '../../logic/useMediaQuery';
import { usePermissions } from '../../logic/usePermissions';
import { useUI } from '../components/UIContext';
import { useProjectPdfDrop } from '../../logic/useProjectPdfDrop';
import { ExtractedData, OFFER_PDF_ACCEPT } from '../../logic/usePdfExtraction';
import { formatMoney } from '../../logic/utils';
import KanbanBoard, { KanbanColumnDef } from '../components/KanbanBoard';
import ErrorMessage from '../components/ErrorMessage';
import ProjectModal from './components/ProjectModal';

const createProjectColumns = (): KanbanColumnDef[] => [
    { status: 'anfrage', label: t`Anfrage` },
    { status: 'angebot', label: t`Angebot` },
    { status: 'beauftragt', label: t`Beauftragt` },
    { status: 'rechnung', label: t`Rechnung` },
    { status: 'bezahlt', label: t`Bezahlt` },
    { status: 'veröffentlicht', label: t`Veröffentlicht` },
    { status: 'abgeschlossen', label: t`Abgeschlossen` },
    { status: 'storniert', label: t`Storniert` },
];

function paymentBadge(status: string) {
    switch (status) {
        case 'paid':
            return <span className="badge badge-success text-white"><Trans>Bezahlt</Trans></span>;
        case 'partly_paid':
            return <span className="badge badge-warning"><Trans>Teilbezahlt</Trans></span>;
        default:
            return <span className="badge badge-ghost"><Trans>Offen</Trans></span>;
    }
}

interface ManagementProjectsBoardProps {
    embedded?: boolean;
}

export default function ManagementProjectsBoard({ embedded = false }: ManagementProjectsBoardProps) {
    const { projects, isLoading, error, mutate, create, update, move, remove, handoff } = useProjectsBoard();
    const { canAccessProjectsBoard, isSuperAdmin } = usePermissions();
    const isDesktop = useIsDesktop();
    // PB-02: a wide tablet is not a drag device — (pointer: fine) joins the
    // width gate so touch scrolling a column is never blocked by touch-none.
    const hasFinePointer = useIsPointerFine();
    const disallowDrag = !isSuperAdmin || !isDesktop || !hasFinePointer;
    const { showToast, confirm } = useUI();
    const columns = createProjectColumns();

    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<Project | null>(null);
    // PB-16: the full note is one tap away on touch, not only a hover tooltip.
    const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
    const [defaultStatus, setDefaultStatus] = useState(columns[0].status);
    const [prefill, setPrefill] = useState<{ name?: string; email?: string } | undefined>(undefined);

    const handlePdfExtracted = (data: ExtractedData) => {
        // #399/R6 + #400: the shared hook maps items/discounts fully; this
        // board intentionally prefills only the customer summary (the project
        // form has no item fields) — nothing is discarded by the hook.
        setPrefill({
            name: data.customer_name || undefined,
            email: data.customer_email || undefined,
        });
        setEditing(null);
        // PB-08: an imported document is an Angebot, not an Anfrage — open the
        // prefilled form in that column instead of leaving the status switch
        // to be discovered after saving.
        setDefaultStatus('angebot');
        setModalOpen(true);
    };

    const { isDragging, isExtracting, handleDragOver, handleDragLeave, handleDrop, handleFileUpload } = useProjectPdfDrop(handlePdfExtracted);

    // PB-07 (board-local, shared useDocumentDrop untouched): only a Files drag
    // shows the offer overlay — an internal Kanban drag must not — and a
    // counter keeps child enter/leave pairs from flickering it.
    const dragCounterRef = useRef(0);
    const [isFileDragging, setIsFileDragging] = useState(false);
    const isFilesDrag = (event: DragEvent<HTMLElement>) =>
        Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const boardDragEnter = (event: DragEvent<HTMLElement>) => {
        if (!isFilesDrag(event)) return;
        event.preventDefault();
        dragCounterRef.current += 1;
        setIsFileDragging(true);
    };
    const boardDragOver = (event: DragEvent<HTMLElement>) => {
        if (!isFilesDrag(event)) return;
        handleDragOver(event);
    };
    const boardDragLeave = (event: DragEvent<HTMLElement>) => {
        if (!isFilesDrag(event)) return;
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) {
            setIsFileDragging(false);
            handleDragLeave(event);
        }
    };
    const boardDrop = (event: DragEvent<HTMLElement>) => {
        dragCounterRef.current = 0;
        setIsFileDragging(false);
        if (!isFilesDrag(event)) return;
        handleDrop(event);
    };
    const showDragOverlay = isDragging && isFileDragging;

    if (!canAccessProjectsBoard) {
        return <div className="p-10"><ErrorMessage message={t`Kein Zugriff auf dieses Board.`} /></div>;
    }
    if (isLoading) {
        return <div className="p-10 flex justify-center" role="status"><span className="loading loading-spinner loading-lg"></span><span className="sr-only"><Trans>Projekte werden geladen …</Trans></span></div>;
    }
    if (error) {
        return (
            <div className="p-10">
                <ErrorMessage message={t`Fehler beim Laden der Projekte.`} />
                <button type="button" className="btn btn-primary min-h-11 mt-4" onClick={() => void mutate()}><Trans>Erneut versuchen</Trans></button>
            </div>
        );
    }

    const items = projects ?? [];

    const openNew = (status: string) => {
        setPrefill(undefined);
        setEditing(null);
        setDefaultStatus(status);
        setModalOpen(true);
    };

    const openEdit = (item: Project) => {
        setEditing(item);
        setDefaultStatus(item.status);
        setModalOpen(true);
    };

    const handleSave = async (input: ProjectInput) => {
        if (editing) {
            await update(editing.id, input);
            showToast('success', t`Projekt aktualisiert`);
        } else {
            await create(input);
            showToast('success', t`Projekt angelegt`);
        }
    };

    const handleDelete = async (item: Project) => {
        const name = item.name ?? '';
        if (!(await confirm({
            title: t`Projekt löschen?`,
            message: t`Möchtest du das Projekt "${name}" wirklich löschen?`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        }))) return;
        try {
            await remove(item.id);
            showToast('success', t`Projekt gelöscht`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Löschen fehlgeschlagen`);
        }
    };

    const handleHandoff = async (item: Project) => {
        try {
            await handoff(item.id);
            showToast('success', t`Projekt in Bildbearbeitung übernommen`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Übernahme fehlgeschlagen`);
        }
    };

    const renderColumnHeader = (status: string, label: string) => (
        <div className="flex items-center justify-between px-3 py-2 bg-base-300/60 border-b border-base-300">
            <div className="flex items-center gap-2 font-bold text-sm">
                {label}
                <span className="badge badge-ghost badge-sm">{items.filter(i => i.status === status).length}</span>
            </div>
            <button type="button" className="btn btn-primary min-h-11 min-w-11 btn-circle border-0" title={t`Neues Projekt`} aria-label={t`Neues Projekt in ${label}`} onClick={() => openNew(status)}>
                <span className="iconify mdi--plus"></span>
            </button>
        </div>
    );

    // PB-03: keyboard reorder inside the column — the status select only
    // ever appends at the end, so without these buttons the order within a
    // column is unreachable without a mouse.
    const moveWithinColumn = (item: Project, delta: number) => {
        const siblings = items
            .filter(i => i.status === item.status)
            .sort((a, b) => a.position - b.position);
        const index = siblings.findIndex(i => i.id === item.id);
        const target = index + delta;
        if (index < 0 || target < 0 || target >= siblings.length) return;
        move(item.id, item.status, target).catch((err: unknown) => {
            showToast('error', err instanceof Error ? err.message : t`Verschieben fehlgeschlagen`);
        });
    };

    const renderCard = (item: Project) => {
        const siblings = items.filter(i => i.status === item.status);
        const siblingIndex = [...siblings].sort((a, b) => a.position - b.position).findIndex(i => i.id === item.id);
        // An accessible name must never be empty — an untitled project still
        // gets a readable one.
        const cardName = item.name?.trim() || t`Unbenannt`;
        return (
        <div className={`card card-body p-3 bg-base-100 shadow-sm border border-base-300 rounded-lg hover:border-primary ${item.status === 'storniert' ? 'opacity-70' : ''}`}>
            <div className="flex items-start justify-between gap-2">
                <div className="font-semibold leading-tight">{item.name}</div>
                <button type="button" className="btn btn-circle min-h-11 min-w-11 btn-ghost" aria-label={t`Projekt ${cardName} löschen`} onClick={() => handleDelete(item)}>
                    <span className="iconify mdi--trash-can-outline text-error"></span>
                </button>
            </div>
            <div className="flex items-center gap-1" role="group" aria-label={t`Position von ${cardName}`}>
                <button
                    type="button"
                    className="btn btn-ghost min-h-11 min-w-11"
                    aria-label={t`Projekt ${cardName} nach oben`}
                    disabled={siblingIndex <= 0}
                    onClick={() => moveWithinColumn(item, -1)}
                >
                    <span className="iconify mdi--arrow-up"></span>
                </button>
                <button
                    type="button"
                    className="btn btn-ghost min-h-11 min-w-11"
                    aria-label={t`Projekt ${cardName} nach unten`}
                    disabled={siblingIndex < 0 || siblingIndex >= siblings.length - 1}
                    onClick={() => moveWithinColumn(item, 1)}
                >
                    <span className="iconify mdi--arrow-down"></span>
                </button>
            </div>
            {item.email && <div className="text-xs opacity-60 break-all">{item.email}</div>}
            {item.phone && <div className="text-xs opacity-60">{item.phone}</div>}
            {item.package && <div className="text-xs opacity-70">{item.package}</div>}
            <div className="flex flex-wrap items-center gap-1 mt-1">
                {item.price_cents != null && item.price_cents > 0 && <span className="font-bold text-sm">{formatMoney(item.price_cents)}</span>}
                {paymentBadge(item.payment_status)}
            </div>
            {item.notes && (
                <div className="flex items-start gap-1 text-xs text-base-content/70 mt-1 min-w-0">
                    <span className="iconify mdi--note-text-outline shrink-0"></span>
                    {expandedNoteId === item.id ? (
                        <span className="min-w-0 break-words">
                            {item.notes}{' '}
                            <button type="button" className="btn btn-ghost btn-xs min-h-11 px-1" onClick={() => setExpandedNoteId(null)} aria-label={t`Notiz zu Projekt ${cardName} einklappen`}><Trans>Weniger</Trans></button>
                        </span>
                    ) : (
                        <span className="flex items-center gap-1 min-w-0">
                            <span className="tooltip line-clamp-2 min-w-0" data-tip={item.notes}>{item.notes}</span>
                            <button type="button" className="btn btn-ghost btn-xs min-h-11 px-1 shrink-0" onClick={() => setExpandedNoteId(item.id)} aria-label={t`Notiz zu Projekt ${cardName} vollständig anzeigen`}><Trans>Mehr</Trans></button>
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
                className="select min-h-11 select-bordered mt-2 w-full"
                aria-label={t`Status ändern`}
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
                <button type="button" onClick={() => openEdit(item)} className="btn min-h-11 btn-outline" aria-label={t`Details zu Projekt ${cardName}`}><Trans>Details</Trans></button>
                {isSuperAdmin && (item.other_track_status !== null
                    ? <span className="badge badge-success"><Trans>Übernommen</Trans></span>
                    : (
                        <button type="button" onClick={() => handleHandoff(item)} className="btn min-h-11 btn-outline btn-success" aria-label={t`Projekt ${cardName} in Bildbearbeitung übernehmen`}>
                            <Trans>In Bildbearbeitung übernehmen</Trans>
                        </button>
                    ))}
            </div>
        </div>
        );
    };

    return (
        <div className="relative" onDragEnter={boardDragEnter} onDragOver={boardDragOver} onDragLeave={boardDragLeave} onDrop={boardDrop}>
            {isExtracting && (
                <div className="absolute top-4 right-4 z-40" role="status">
                    <span className="loading loading-spinner loading-md text-primary" aria-hidden="true"></span>
                    <span className="ml-2 text-sm font-bold"><Trans>Angebot wird gelesen …</Trans></span>
                </div>
            )}
            {/* #400: sichtbarer, beschrifteter Einstieg für den Angebots-PDF-Drop
                (mobil der primäre Weg) — derselbe Picker-/Extraktions-Pfad. */}
            <div className={`flex flex-wrap items-center justify-end gap-2 ${embedded ? 'px-2 pt-3' : 'px-6 pt-6 md:px-10 md:pt-10'}`}>
                {/* PB-11: a labelled primary entry next to the per-column "+". */}
                <button type="button" className="btn btn-outline min-h-11" onClick={() => openNew(columns[0].status)}>
                    <span className="iconify mdi--plus" aria-hidden="true"></span>
                    <Trans>Neues Projekt</Trans>
                </button>
                <label
                    className={`btn btn-primary btn-sm min-h-11 cursor-pointer focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ${isExtracting ? 'btn-disabled' : ''}`}
                    data-testid="projects-board-offer-upload"
                >
                    <span className="iconify mdi--upload" aria-hidden="true"></span>
                    <Trans>Angebot importieren (.pdf)</Trans>
                    <input
                        type="file"
                        accept={OFFER_PDF_ACCEPT.join(',')}
                        className="sr-only"
                        aria-label={t`Angebots-PDF auswählen`}
                        data-testid="projects-board-offer-file"
                        disabled={isExtracting}
                        onChange={handleFileUpload}
                    />
                </label>
            </div>
            <KanbanBoard
                title={t`Projekte`}
                icon="mdi--briefcase-outline"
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
            />
            <ProjectModal
                isOpen={modalOpen}
                onClose={() => setModalOpen(false)}
                defaultStatus={defaultStatus}
                statusOptions={columns.map(c => ({ value: c.status, label: c.label }))}
                editing={editing}
                onSave={handleSave}
                initial={prefill}
            />
            {showDragOverlay && (
                <div className="absolute inset-0 z-40 pointer-events-none flex items-center justify-center">
                    <div className="border-2 border-dashed border-primary bg-primary/10 rounded-box p-10 text-xl font-bold text-primary">
                        <Trans>Angebot hier ablegen</Trans>
                    </div>
                </div>
            )}
        </div>
    );
}
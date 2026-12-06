import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useUI } from '../../components/UIContext';
import ModalDialogShell from '../../components/ModalDialogShell';
import WorkflowEventHistory from '../../components/WorkflowEventHistory';
import { BoardUser, PhotoJob, PhotoJobInput } from '../../../logic/useProductionBoard';
import { useUsers } from '../../../logic/useUsers';
import { useProtectedGalleries } from '../../../logic/useGalleries';
import { useLightroomCatalogs } from '../../../logic/useLightroomCatalogs';
import type { Gallery } from '../../../api';
import type { GalleryGroup } from '../../../logic/useGalleries';

function collectGalleries(groups: { galleries?: Gallery[]; children?: GalleryGroup[]; }[], acc: Gallery[]): Gallery[] {
    for (const g of groups) {
        if (g.galleries) acc.push(...g.galleries);
        if (g.children) collectGalleries(g.children, acc);
    }
    return acc;
}

type AssigneeOption = Pick<BoardUser, 'id' | 'name'>;

function mergeAssigneeOptions(
    users: readonly AssigneeOption[] | undefined,
    currentAssignee: AssigneeOption | null,
): AssigneeOption[] {
    const availableUsers = users ?? [];
    if (!currentAssignee || availableUsers.some(({ id }) => id === currentAssignee.id)) {
        return [...availableUsers];
    }

    // Photographers cannot read the management user list. Keep an already
    // authorized board assignee visible so editing and explicitly clearing it
    // remain possible without widening that endpoint's permissions.
    return [...availableUsers, currentAssignee];
}

export interface BoardStatusOption { value: string; label: string; }

const createPhotoJobSchema = () => {
    const countMessage = t`Bitte eine gültige Anzahl eingeben`;
    return z.object({
        title: z.string().min(1, t`Titel ist erforderlich`),
        lightroom_catalog: z.string().optional(),
        total_count: z.string().optional().refine(
            (val) => val === undefined || val === '' || (Number.isInteger(Number(val)) && Number(val) >= 0),
            { message: countMessage }
        ),
        selected_count: z.string().optional().refine(
            (val) => val === undefined || val === '' || (Number.isInteger(Number(val)) && Number(val) >= 0),
            { message: countMessage }
        ),
        target_gallery_id: z.string().optional(),
        status: z.string().optional(),
        assignee_id: z.string().optional(),
        notes: z.string().optional(),
    });
};

type PhotoJobFormValues = z.infer<ReturnType<typeof createPhotoJobSchema>>;

interface Props {
    isOpen: boolean;
    onClose: () => void;
    defaultStatus: string;
    statusOptions: BoardStatusOption[];
    editing?: PhotoJob | null;
    onSave: (payload: PhotoJobInput & { status?: string }) => Promise<void>;
}

// Renamed on destructuring, like ProjectModal: the prop is "the record this
// dialog edits", and it stays `editing` for the callers, while the shell it
// renders into now derives its delete button from `onDelete` (D-20) and takes
// no `editing` at all.
export default function PhotoJobModal({ isOpen, onClose, editing: photoJob, onSave, defaultStatus, statusOptions }: Props) {
    "use no memo";
    const photoJobSchema = createPhotoJobSchema();
    const { register, handleSubmit, reset, formState: { errors, isSubmitting, isDirty } } = useForm<PhotoJobFormValues>({
        resolver: zodResolver(photoJobSchema),
        defaultValues: {
            title: '',
            lightroom_catalog: '',
            total_count: '',
            selected_count: '',
            target_gallery_id: '',
            status: '',
            assignee_id: '',
            notes: '',
        },
    });
    const { showToast } = useUI();
    const { users } = useUsers();
    const currentAssignee = photoJob?.assignee ?? null;
    const assigneeOptions = mergeAssigneeOptions(users, currentAssignee);
    const { tree } = useProtectedGalleries();
    const { lightroomCatalogs, error: catalogsError } = useLightroomCatalogs();
    const galleries = tree ? [...(tree.root_galleries ?? []), ...collectGalleries(tree.groups ?? [], [])] : undefined;
    const catalogOptions = catalogsError ? [] : (lightroomCatalogs ?? []);

    useEffect(() => {
        if (isOpen) {
            reset({
                title: photoJob?.title ?? '',
                lightroom_catalog: photoJob?.lightroom_catalog ?? '',
                total_count: photoJob?.total_count != null ? String(photoJob.total_count) : '',
                selected_count: photoJob?.selected_count != null ? String(photoJob.selected_count) : '',
                target_gallery_id: photoJob?.target_gallery_id ?? '',
                status: photoJob?.status ?? defaultStatus ?? '',
                assignee_id: photoJob?.assignee?.id ?? '',
                notes: photoJob?.notes ?? '',
            });
        }
    }, [isOpen, photoJob, defaultStatus, reset]);

    if (!isOpen) return null;

    const onSubmit = async (data: PhotoJobFormValues) => {
        const total = data.total_count === undefined || data.total_count === '' ? 0 : Number(data.total_count);
        const selected = data.selected_count === undefined || data.selected_count === '' ? 0 : Number(data.selected_count);
        const input: PhotoJobInput = {
            title: data.title,
            lightroom_catalog: data.lightroom_catalog || null,
            total_count: total,
            selected_count: selected,
            target_gallery_id: data.target_gallery_id || null,
            assignee_id: data.assignee_id || null,
            notes: data.notes || null,
        };
        const payload: PhotoJobInput & { status?: string } = { ...input, status: data.status || undefined };
        try {
            await onSave(payload);
            onClose();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Speichern fehlgeschlagen`);
        }
    };

    return (
        // noValidate was on the original <form> and must stay: this form
        // validates through Zod, so native constraint validation would block
        // submit behind a browser tooltip instead of rendering the field error
        // the board test asserts. Caught by the E2E run, not by jsdom.
        <ModalDialogShell
            noValidate
            title={photoJob ? <Trans>Auftrag bearbeiten</Trans> : <Trans>Neuen Auftrag anlegen</Trans>}
            onClose={onClose}
            isDirty={isDirty}
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            maxWidth="2xl"
        >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="form-control md:col-span-2">
                    <label className="label"><span className="label-text font-bold"><Trans>Titel</Trans></span></label>
                    <input required type="text" {...register('title')} className={`input input-bordered w-full ${errors.title ? 'input-error' : ''}`} />
                    {errors.title && <span className="text-error text-xs mt-1">{errors.title.message}</span>}
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Lightroom-Katalog</Trans></span></label>
                    <select {...register('lightroom_catalog')} className="select select-bordered w-full">
                        <option value=""><Trans>Kein Katalog</Trans></option>
                        {catalogOptions.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    </select>
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Ziel-Galerie</Trans></span></label>
                    <select {...register('target_gallery_id')} className="select select-bordered w-full">
                        <option value=""><Trans>Keine</Trans></option>
                        {galleries?.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Bilder gesamt</Trans></span></label>
                    <input type="number" min="0" step="1" {...register('total_count')} className={`input input-bordered w-full ${errors.total_count ? 'input-error' : ''}`} />
                    {errors.total_count && <span className="text-error text-xs mt-1">{errors.total_count.message}</span>}
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Bilder selektiert</Trans></span></label>
                    <input type="number" min="0" step="1" {...register('selected_count')} className={`input input-bordered w-full ${errors.selected_count ? 'input-error' : ''}`} />
                    {errors.selected_count && <span className="text-error text-xs mt-1">{errors.selected_count.message}</span>}
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Zuständig</Trans></span></label>
                    <select {...register('assignee_id')} className="select select-bordered w-full">
                        <option value=""><Trans>Keine Zuweisung</Trans></option>
                        {assigneeOptions.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                </div>
                <div className="form-control">
                    <label className="label"><span className="label-text font-bold"><Trans>Status</Trans></span></label>
                    <select {...register('status')} className="select select-bordered w-full">
                        {statusOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                    </select>
                </div>
                <div className="form-control md:col-span-2">
                    <label className="label"><span className="label-text font-bold"><Trans>Notiz</Trans></span></label>
                    <textarea {...register('notes')} rows={3} className="textarea textarea-bordered w-full" />
                </div>
            </div>
            {photoJob?.events && photoJob.events.length > 0 && <WorkflowEventHistory events={photoJob.events} />}
        </ModalDialogShell>
    );
}
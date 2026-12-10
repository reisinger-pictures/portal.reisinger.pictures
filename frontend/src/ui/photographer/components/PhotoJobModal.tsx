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
interface NamedOption {id: string; name: string}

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

/**
 * PJ-03: the same "keep the stored value selectable" rule for the catalog and
 * target-gallery lists. Without it, a failed or slow list left the select
 * without an `<option>` for the value the job already stores: the dialog
 * showed an empty choice and the first save wrote that emptiness back.
 */
function mergeNamedOptions(
    options: readonly NamedOption[] | undefined,
    current: NamedOption | null,
    matches: (option: NamedOption, current: NamedOption) => boolean = (option, value) => option.id === value.id,
): NamedOption[] {
    const available = options ?? [];
    if (!current || current.name === '' || available.some(option => matches(option, current))) {
        return [...available];
    }
    return [...available, current];
}

export interface BoardStatusOption { value: string; label: string; }

const createPhotoJobSchema = () => {
    const countMessage = t`Bitte eine gültige Anzahl eingeben`;
    return z.object({
        name: z.string().min(1, t`Titel ist erforderlich`),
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
    }).superRefine((val, ctx) => {
        // PJ-15: "Bilder selektiert" must never exceed "Bilder gesamt" — an
        // empty field counts as 0, matching the submit mapping below.
        const toCount = (raw: string | undefined) => raw === undefined || raw === '' ? 0 : Number(raw);
        const total = toCount(val.total_count);
        const selected = toCount(val.selected_count);
        if (!Number.isNaN(total) && !Number.isNaN(selected) && selected > total) {
            ctx.addIssue({
                code: 'custom',
                path: ['selected_count'],
                message: t`Selektierte Bilder dürfen die Gesamtzahl nicht übersteigen`,
            });
        }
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
            name: '',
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
    const { tree, isError: galleriesError } = useProtectedGalleries();
    const { lightroomCatalogs, error: catalogsError } = useLightroomCatalogs();
    const galleries = tree ? [...(tree.root_galleries ?? []), ...collectGalleries(tree.groups ?? [], [])] : undefined;
    // PJ-03: the stored catalog is a name, the protected galleries are ids, so
    // each list merges with its own comparison. A gallery that is not in the
    // tree (list failed, or the job points at a gallery the viewer may not
    // read) still stays selectable and is labelled by its id.
    const currentCatalog = photoJob?.lightroom_catalog ? {id: photoJob.lightroom_catalog, name: photoJob.lightroom_catalog} : null;
    const storedGalleryId = photoJob?.target_gallery_id ?? '';
    const currentGallery = storedGalleryId !== ''
        ? {id: storedGalleryId, name: `Galerie ${storedGalleryId}`}
        : null;
    const catalogOptions = mergeNamedOptions(
        catalogsError ? [] : lightroomCatalogs,
        currentCatalog,
        (option, value) => option.name === value.name,
    );
    const galleryOptions = mergeNamedOptions(galleries, currentGallery);

    useEffect(() => {
        if (isOpen) {
            reset({
                name: photoJob?.name ?? '',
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
            name: data.name,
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
                    <label htmlFor="photo-job-name" className="label"><span className="label-text font-bold"><Trans>Titel</Trans></span></label>
                    <input id="photo-job-name" required type="text" {...register('name')}
                           aria-invalid={errors.name ? true : undefined}
                           aria-describedby={errors.name ? 'photo-job-name-error' : undefined}
                           className={`input input-bordered w-full ${errors.name ? 'input-error' : ''}`} />
                    {errors.name && <span id="photo-job-name-error" role="alert" className="text-error text-xs mt-1">{errors.name.message}</span>}
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-catalog" className="label"><span className="label-text font-bold"><Trans>Lightroom-Katalog</Trans></span></label>
                    <select id="photo-job-catalog" {...register('lightroom_catalog')}
                            aria-describedby={catalogsError ? 'photo-job-catalog-error' : undefined}
                            className="select select-bordered w-full">
                        <option value=""><Trans>Kein Katalog</Trans></option>
                        {catalogOptions.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    </select>
                    {catalogsError && (
                        <span id="photo-job-catalog-error" role="alert" className="text-warning-strong text-xs mt-1">
                            <Trans>Kataloge konnten nicht geladen werden. Der gespeicherte Katalog bleibt erhalten.</Trans>
                        </span>
                    )}
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-gallery" className="label"><span className="label-text font-bold"><Trans>Ziel-Galerie</Trans></span></label>
                    <select id="photo-job-gallery" {...register('target_gallery_id')}
                            aria-describedby={galleriesError ? 'photo-job-gallery-error' : undefined}
                            className="select select-bordered w-full">
                        <option value=""><Trans>Keine</Trans></option>
                        {galleryOptions.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                    {galleriesError && (
                        <span id="photo-job-gallery-error" role="alert" className="text-warning-strong text-xs mt-1">
                            <Trans>Galerien konnten nicht geladen werden. Die gespeicherte Ziel-Galerie bleibt erhalten.</Trans>
                        </span>
                    )}
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-total" className="label"><span className="label-text font-bold"><Trans>Bilder gesamt</Trans></span></label>
                    <input id="photo-job-total" type="number" min="0" step="1" {...register('total_count')}
                           aria-invalid={errors.total_count ? true : undefined}
                           aria-describedby={errors.total_count ? 'photo-job-total-error' : undefined}
                           className={`input input-bordered w-full ${errors.total_count ? 'input-error' : ''}`} />
                    {errors.total_count && <span id="photo-job-total-error" role="alert" className="text-error text-xs mt-1">{errors.total_count.message}</span>}
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-selected" className="label"><span className="label-text font-bold"><Trans>Bilder selektiert</Trans></span></label>
                    <input id="photo-job-selected" type="number" min="0" step="1" {...register('selected_count')}
                           aria-invalid={errors.selected_count ? true : undefined}
                           aria-describedby={errors.selected_count ? 'photo-job-selected-error' : undefined}
                           className={`input input-bordered w-full ${errors.selected_count ? 'input-error' : ''}`} />
                    {errors.selected_count && <span id="photo-job-selected-error" role="alert" className="text-error text-xs mt-1">{errors.selected_count.message}</span>}
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-assignee" className="label"><span className="label-text font-bold"><Trans>Zuständig</Trans></span></label>
                    <select id="photo-job-assignee" {...register('assignee_id')} className="select select-bordered w-full">
                        <option value=""><Trans>Keine Zuweisung</Trans></option>
                        {assigneeOptions.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                </div>
                <div className="form-control">
                    <label htmlFor="photo-job-status" className="label"><span className="label-text font-bold"><Trans>Status</Trans></span></label>
                    <select id="photo-job-status" {...register('status')} className="select select-bordered w-full">
                        {statusOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                    </select>
                </div>
                <div className="form-control md:col-span-2">
                    <label htmlFor="photo-job-notes" className="label"><span className="label-text font-bold"><Trans>Notiz</Trans></span></label>
                    <textarea id="photo-job-notes" {...register('notes')} rows={3} className="textarea textarea-bordered w-full" />
                </div>
            </div>
            {photoJob?.events && photoJob.events.length > 0 && <WorkflowEventHistory events={photoJob.events} />}
        </ModalDialogShell>
    );
}
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useUI } from '../../components/UIContext';
import AutocompleteInput from '../../components/AutocompleteInput';
import ModalDialogShell from '../../components/ModalDialogShell';
import { Customer } from '../../../api';
import { Project, ProjectInput } from '../../../logic/useProjectsBoard';
import { useUsers } from '../../../logic/useUsers';
import WorkflowEventHistory from '../../components/WorkflowEventHistory';

export interface BoardStatusOption { value: string; label: string; }

const createProjectSchema = () => z.object({
    client_name: z.string().min(1, t`Kundenname ist erforderlich`),
    email: z.string().email(t`Bitte eine gültige E-Mail angeben`).optional().or(z.literal('')),
    phone: z.string().optional(),
    package: z.string().optional(),
    price_eur: z.string().optional().refine(
        (val) => val === undefined || val === '' || (!Number.isNaN(Number(val)) && Number(val) >= 0),
        { message: t`Bitte einen gültigen Betrag eingeben` }
    ),
    payment_status: z.string().optional(),
    status: z.string().optional(),
    assignee_id: z.string().optional(),
    notes: z.string().optional(),
});

type ProjectFormValues = z.infer<ReturnType<typeof createProjectSchema>>;

const createPaymentOptions = (): BoardStatusOption[] => [
    { value: 'open', label: t`Offen` },
    { value: 'partly_paid', label: t`Teilbezahlt` },
    { value: 'paid', label: t`Bezahlt` },
];

interface Props {
    isOpen: boolean;
    onClose: () => void;
    defaultStatus: string;
    statusOptions: BoardStatusOption[];
    editing?: Project | null;
    onSave: (payload: ProjectInput & { status?: string }) => Promise<void>;
    initial?: { client_name?: string; email?: string };
}

// This one renames more than the others: the prop was literally called `editing`
// while the shell it rendered into used to take an `editing` prop meaning "has a
// delete action". The shell derives its button from `onDelete` now (D-20), and
// the record is `project` here.
export default function ProjectModal({ isOpen, onClose, editing: project, onSave, initial, defaultStatus, statusOptions }: Props) {
    "use no memo";
    const projectSchema = createProjectSchema();
    const paymentOptions = createPaymentOptions();
    const { register, control, handleSubmit, reset, setValue, formState: { errors, isSubmitting, isDirty } } = useForm<ProjectFormValues>({
        resolver: zodResolver(projectSchema),
        defaultValues: {
            client_name: '',
            email: '',
            phone: '',
            package: '',
            price_eur: '',
            payment_status: 'open',
            status: '',
            assignee_id: '',
            notes: '',
        },
    });
    const { showToast } = useUI();
    const { users } = useUsers();

    useEffect(() => {
        if (isOpen) {
            reset({
                client_name: project?.client_name ?? initial?.client_name ?? '',
                email: project?.email ?? initial?.email ?? '',
                phone: project?.phone ?? '',
                package: project?.package ?? '',
                price_eur: project?.price_cents != null ? String(project.price_cents / 100) : '',
                payment_status: project?.payment_status ?? 'open',
                status: project?.status ?? defaultStatus ?? '',
                assignee_id: project?.assignee?.id ?? '',
                notes: project?.notes ?? '',
            });
        }
    }, [isOpen, project, initial, defaultStatus, reset]);

    if (!isOpen) return null;

    const onSubmit = async (data: ProjectFormValues) => {
        const priceEa = data.price_eur === undefined || data.price_eur === '' ? undefined : Number(data.price_eur);
        const input: ProjectInput = {
            client_name: data.client_name,
            email: data.email || '',
            phone: data.phone || null,
            package: data.package || null,
            price_cents: priceEa != null ? Math.round(priceEa * 100) : null,
            payment_status: data.payment_status || 'open',
            assignee_id: data.assignee_id || null,
            notes: data.notes || null,
        };
        const payload: ProjectInput & { status?: string } = { ...input, status: data.status || undefined };
        try {
            await onSave(payload);
            onClose();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Speichern fehlgeschlagen`);
        }
    };

    return (
        <ModalDialogShell
            title={project ? <Trans>Projekt bearbeiten</Trans> : <Trans>Neues Projekt anlegen</Trans>}
            onClose={onClose}
            isDirty={isDirty}
            // Deleting a project happens on the card, not in this dialog, so
            // there is no `onDelete` and the shell renders no delete button. The
            // edit session is `project`, an unrelated value. See TextSnippetModal.
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            // See CustomerModal: `max-w-2xl` is also what `maxWidth="2xl"`
            // renders, so this stays on `boxClassName` with the markup it has
            // always had.
            boxClassName="max-w-2xl"
        >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="form-control md:col-span-2">
                            {project ? (
                                <>
                                    <label className="label"><span className="label-text font-bold"><Trans>Kundenname</Trans></span></label>
                                    <input required type="text" {...register('client_name')} className={`input input-bordered w-full ${errors.client_name ? 'input-error' : ''}`} />
                                </>
                            ) : (
                                <Controller
                                    name="client_name"
                                    control={control}
                                    render={({ field }) => (
                                        <AutocompleteInput<Customer>
                                            label={t`Kundenname`}
                                            required
                                            value={field.value}
                                            onChange={field.onChange}
                                            onSelect={(c) => {
                                                field.onChange(c.name || '');
                                                setValue('email', c.email || '');
                                            }}
                                            endpoint="/api/management/customers?q="
                                            mapResponse={(data) => data.map(c => ({ id: c.id, title: c.name || c.company || t`Unbekannt`, subtitle: c.email || '', raw: c }))}
                                        />
                                    )}
                                />
                            )}
                            {errors.client_name && <span className="text-error text-xs mt-1">{errors.client_name.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>E-Mail</Trans></span></label>
                            <input type="email" {...register('email')} className="input input-bordered w-full" />
                            {errors.email && <span className="text-error text-xs mt-1">{errors.email.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Telefon</Trans></span></label>
                            <input type="text" {...register('phone')} className="input input-bordered w-full" />
                        </div>
                        <div className="form-control md:col-span-2">
                            <label className="label"><span className="label-text font-bold"><Trans>Notiz</Trans></span></label>
                            <textarea {...register('notes')} rows={3} className="textarea textarea-bordered w-full" />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Paket</Trans></span></label>
                            <input type="text" {...register('package')} className="input input-bordered w-full" />
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Preis (€)</Trans></span></label>
                            <div className="join w-full">
                                <input type="number" min="0" step="0.01" placeholder="0.00" {...register('price_eur')} className={`input input-bordered join-item w-full ${errors.price_eur ? 'input-error' : ''}`} />
                                <span className="btn btn-disabled join-item px-3 no-animation">€</span>
                            </div>
                            {errors.price_eur && <span className="text-error text-xs mt-1">{errors.price_eur.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Zahlungsstatus</Trans></span></label>
                            <select {...register('payment_status')} className="select select-bordered w-full">
                                {paymentOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                            </select>
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Status</Trans></span></label>
                            <select {...register('status')} className="select select-bordered w-full">
                                {statusOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                            </select>
                        </div>
                        <div className="form-control">
                            <label className="label"><span className="label-text font-bold"><Trans>Zuständig</Trans></span></label>
                            <select {...register('assignee_id')} className="select select-bordered w-full">
                                <option value=""><Trans>Keine Zuweisung</Trans></option>
                                {users?.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select>
                        </div>
                </div>
                {project?.events && project.events.length > 0 && <WorkflowEventHistory events={project.events} />}
        </ModalDialogShell>
    );
}
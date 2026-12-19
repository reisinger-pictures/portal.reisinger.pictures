import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useUI } from '../../components/UIContext';
import ModalDialogShell from '../../components/ModalDialogShell';

const createUserSchema = () => z.object({
    name: z.string().min(1, t`Name ist erforderlich`),
    email: z.string().email(t`Ungültige E-Mail-Adresse`)
});
type UserFormValues = z.infer<ReturnType<typeof createUserSchema>>;

interface Props {
    isOpen: boolean;
    onClose: () => void;
    onCreate: (name: string, email: string) => Promise<void>;
}

export default function CreateUserModal({ isOpen, onClose, onCreate }: Props) {
    "use no memo";
    const { showToast } = useUI();
    const userSchema = createUserSchema();

    const { register, handleSubmit, reset, formState: { errors, isSubmitting, isDirty } } = useForm<UserFormValues>({
        resolver: zodResolver(userSchema)
    });

    // A cancelled invitation must not leave its values (or validation errors)
    // behind for the next time the modal is opened.
    useEffect(() => {
        if (isOpen) {
            reset({ name: '', email: '' });
        }
    }, [isOpen, reset]);

    const handleClose = () => {
        reset();
        onClose();
    };

    if (!isOpen) return null;

    const onSubmit = async (data: UserFormValues) => {
        try {
            await onCreate(data.name, data.email);
            reset();
            onClose();
            showToast('success', t`Nutzer angelegt! Eine E-Mail zur Einrichtung wurde verschickt.`);
        } catch (err: unknown) {
            const createError = err instanceof Error ? err.message : 'Nutzer konnte nicht angelegt werden.';
            showToast('error', t`Fehler: ${createError}`);
        }
    };

    return (
        <ModalDialogShell
            title={<Trans>Neuen Nutzer einladen</Trans>}
            // `handleClose`, not `onClose`: closing has to clear the draft, and
            // the shell routes its header button, its backdrop, Escape and the
            // cancel button all through this one prop, so all four discard the
            // cancelled invitation exactly as the hand-rolled handlers did.
            onClose={handleClose}
            isDirty={isDirty}
            // This dialog only ever creates a user; there is no delete action
            // for an existing record, so there is no `onDelete` and the shell
            // renders no delete button.
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            submitText={t`Nutzer anlegen & Einladen`}
        >
                <p className="text-sm opacity-70 mb-4"><Trans>Der Nutzer erhält eine E-Mail mit einem Link, um seinen Account zu aktivieren.</Trans></p>
                <div className="grid grid-cols-1 gap-4">
                    <div className="form-control">
                        <label className="label" htmlFor="create-user-name"><span className="label-text font-bold"><Trans>Name</Trans></span></label>
                        <input id="create-user-name" type="text" required autoComplete="name" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? 'create-user-name-error' : undefined} {...register('name')} className={`input input-bordered ${errors.name ? 'input-error' : ''}`} />
                        {errors.name && <span id="create-user-name-error" role="alert" className="text-error text-sm mt-1">{errors.name.message}</span>}
                    </div>
                    <div className="form-control">
                        <label className="label" htmlFor="create-user-email"><span className="label-text font-bold"><Trans>E-Mail Adresse</Trans></span></label>
                        <input id="create-user-email" type="email" required autoComplete="email" aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? 'create-user-email-error' : undefined} {...register('email')} className={`input input-bordered ${errors.email ? 'input-error' : ''}`} />
                        {errors.email && <span id="create-user-email-error" role="alert" className="text-error text-sm mt-1">{errors.email.message}</span>}
                    </div>
                </div>
        </ModalDialogShell>
    );
}

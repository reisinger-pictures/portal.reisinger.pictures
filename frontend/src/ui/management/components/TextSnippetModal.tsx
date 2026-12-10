import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { TextSnippet } from '../../../api';
import WysiwygEditor from '../../components/WysiwygEditor';
import ModalDialogShell from '../../components/ModalDialogShell';

const createSnippetSchema = () => z.object({
    title: z.string().min(1, t`Titel ist erforderlich`),
    shortcut: z.string().min(1, t`Kürzel ist erforderlich`).regex(/^[a-z0-9_-]+$/, t`Nur Kleinbuchstaben, Zahlen, - und _`),
    content_html: z.string().min(1, t`Inhalt ist erforderlich`)
});

type SnippetFormValues = z.infer<ReturnType<typeof createSnippetSchema>>;

interface Props {
    isOpen: boolean;
    onClose: () => void;
    editingSnippet?: TextSnippet | null;
    onSave: (data: Partial<TextSnippet>) => Promise<void>;
}

// The prop is "the record this dialog edits", `null` meaning create a new one.
// It is renamed on destructuring to the record's own name so the edit session
// is never read as an action: this dialog has no delete, so it passes no
// `onDelete` to the shell below (whose delete button follows that prop, D-20).
export default function TextSnippetModal({ isOpen, onClose, editingSnippet: snippet, onSave }: Props) {
    "use no memo";
    const snippetSchema = createSnippetSchema();
    // PR-10: `isDirty` reaches the shell like in ProductModal/CouponFormDrawer,
    // so Escape/backdrop ask before discarding a long HTML content.
    const { register, handleSubmit, reset, setValue, control, formState: { errors, isSubmitting, isDirty } } = useForm<SnippetFormValues>({
        resolver: zodResolver(snippetSchema)
    });

    useEffect(() => {
        if (isOpen) {
            reset({
                title: snippet?.title || '',
                shortcut: snippet?.shortcut || '',
                content_html: snippet?.content_html || ''
            });
        }
    }, [isOpen, snippet, reset]);

    const watchContentHtml = useWatch({ control, name: 'content_html' });

    const onSubmit = async (data: SnippetFormValues) => {
        try {
            await onSave(data);
            onClose();
        } catch {
            // The parent reports the API error; keep the entered values and modal open.
            return;
        }
    };

    if (!isOpen) return null;

    return (
        <ModalDialogShell
            title={snippet ? <Trans>Textbaustein bearbeiten</Trans> : <Trans>Neuen Textbaustein anlegen</Trans>}
            icon="mdi--text-box-multiple"
            onClose={onClose}
            isDirty={isDirty}
            // A text snippet has no delete action here — deleting one is a list
            // action — so this dialog passes no `onDelete` and the shell renders
            // no delete button. The edit session is `snippet`, an unrelated
            // value.
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            // `h-80vh` is this dialog's own height, unchanged: the shell adds
            // `max-h-90vh flex flex-col` alongside it and 80vh is the tighter
            // of the two, so the box is exactly as tall as it always was.
            // #225: two single-line fields do not need 4xl; 2xl matches
            // ProjectModal/CustomerModal and keeps the editor comfortable.
            boxClassName="max-w-2xl h-80vh"
            // The only bounded form layout this dialog had was hand-rolled:
            // a fixed-height box, a `flex-1` form and a `flex-1` region for
            // the editor. `scrollableBody` is that layout, expressed through
            // the shared shell, and it is what keeps the submit row reachable
            // instead of below the fold. The editor keeps its own bounded
            // scroll region (`min-h-48 max-h-160 resize-y`, inside
            // WysiwygEditor), so the two do not nest scroll the same content.
            scrollableBody
        >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    <div className="form-control">
                        <label htmlFor="snippet-title" className="label"><span className="label-text font-bold"><Trans>Titel (Intern)</Trans></span></label>
                        <input id="snippet-title" required type="text" {...register('title')} aria-invalid={errors.title ? true : undefined} aria-describedby={errors.title ? 'snippet-title-error' : undefined} className={`input input-bordered ${errors.title ? 'input-error' : ''}`} />
                        {errors.title && <span id="snippet-title-error" role="alert" className="text-error text-xs mt-1">{errors.title.message}</span>}
                    </div>
                    <div className="form-control">
                        <label htmlFor="snippet-shortcut" className="label"><span className="label-text font-bold"><Trans>Kürzel (Shortcut)</Trans></span></label>
                        <div className="join w-full">
                            <span className="btn no-animation join-item bg-base-300 border-base-300 font-mono opacity-70">/</span>
                            <input id="snippet-shortcut" type="text" required {...register('shortcut')} aria-invalid={errors.shortcut ? true : undefined} aria-describedby={errors.shortcut ? 'snippet-shortcut-error' : undefined} className={`input input-bordered join-item w-full font-mono lowercase ${errors.shortcut ? 'input-error' : ''}`} />
                        </div>
                        {errors.shortcut && <span id="snippet-shortcut-error" role="alert" className="text-error text-xs mt-1">{errors.shortcut.message}</span>}
                    </div>
                </div>

                <div className="form-control mb-4">
                    <label className="label"><span className="label-text font-bold"><Trans>Inhalt (HTML)</Trans></span></label>
                    <input type="hidden" required />
                    <WysiwygEditor value={watchContentHtml || ''} onChange={val => setValue('content_html', val, { shouldDirty: true })} />
                    {errors.content_html && <span role="alert" className="text-error text-xs mt-1">{errors.content_html.message}</span>}
                </div>
        </ModalDialogShell>
    );
}
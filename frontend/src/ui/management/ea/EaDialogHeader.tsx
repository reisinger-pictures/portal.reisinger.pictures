import { useId, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';

interface EaDialogHeaderProps {
    /** Heading content. Rendered inside the heading element. */
    title: ReactNode;
    /** Optional intro beneath the heading; it shares the narrow text column. */
    intro?: ReactNode;
    /** The single close action of the dialog. */
    onClose: () => void;
    /** Pass the id a dialog already references via `aria-labelledby`. */
    titleId?: string;
    /** Static heading classes, e.g. `card-title text-primary` in the month dialogs. */
    titleClassName?: string;
    headingLevel?: 'h2' | 'h3';
    /** Keeps the close action in place but inert during a save (batch dialog). */
    closeDisabled?: boolean;
}

/**
 * #293/#468: one header for every EA dialog. No `flex-wrap`: the text column
 * may shrink (`min-w-0 flex-1`), while the close action keeps its place next
 * to the heading (`shrink-0`) at 1280, 768 and 390 px. #468 supersedes the
 * #293 labelled close: icon-only ✕ like ModalShell, `aria-label="Schließen"`
 * retained. `break-words` wraps long single-token titles (receipt filenames —
 * measured: 413 px column wrapping to two lines, button stable at x=465)
 * inside the column instead of pushing the icon button out. Escape, the
 * focus trap and the dialog's `aria-label` remain the
 * responsibility of the dialog.
 */
export default function EaDialogHeader({
    title,
    intro,
    onClose,
    titleId,
    titleClassName = 'text-xl font-semibold',
    headingLevel = 'h2',
    closeDisabled = false,
}: EaDialogHeaderProps) {
    const generatedTitleId = useId();
    const headingId = titleId ?? generatedTitleId;
    const Heading = headingLevel;

    return (
        <div className="flex items-start justify-between gap-3" data-testid="ea-dialog-header">
            <div className="min-w-0 flex-1 break-words">
                <Heading id={headingId} className={titleClassName}>{title}</Heading>
                {intro !== undefined && <p className="text-sm opacity-70">{intro}</p>}
            </div>
            <button type="button" className="btn btn-ghost btn-sm min-h-11 shrink-0 md:min-h-0" onClick={onClose}
                disabled={closeDisabled} aria-label={t`Schließen`}>
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
                     className="h-4 w-4" aria-hidden="true">
                    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 0 0-1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"/>
                </svg>
            </button>
        </div>
    );
}

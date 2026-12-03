import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, type RefObject } from 'react';
import ModalShell from './ModalShell';
import { useGuardedClose } from './ModalConfirmContext';

interface ModalDialogShellProps {
    title: ReactNode;
    icon?: string;
    onClose: () => void;
    /**
     * Forwarded to `ModalShell` and used for the footer's cancel button too, so
     * every way out of this form asks the same confirmation when dirty.
     */
    isDirty?: boolean;
    /**
     * When provided, the footer renders a `Löschen` button wired to it. The
     * delete action follows this prop and nothing else (D-20): a dialog opened
     * on an existing record but with no delete path simply passes no
     * `onDelete`, and the footer keeps delete, cancel and submit. Without it the
     * row holds only cancel and submit — no empty placeholder cell.
     */
    onDelete?: () => void;
    isSubmitting: boolean;
    onSubmit: (e: React.FormEvent) => void;
    /**
     * Disables native browser constraint validation on the form. PhotoJobModal
     * depends on this: it validates through Zod and asserts rendered field
     * errors, so native validation would block submit with a browser tooltip
     * the test never sees.
     */
    noValidate?: boolean;
    modalRef?: RefObject<HTMLDialogElement | null>;
    /** Forwarded to ModalShell; see its docblock for why it is two states, not a scale. */
    maxWidth?: 'default' | '2xl';
    secondaryAction?: ReactNode;
    submitText?: string;
    cancelText?: string;
    submitClassName?: string;
    descriptionId?: string;
    className?: string;
    /**
     * Forwarded to the modal-box, for dialogs that need to size it themselves.
     * It was missing here, which is why the bounded long-dialog layout was
     * unreachable through this shell: GalleryModal gave up on the shared form
     * and submit row and reimplemented both, so the same submit markup existed
     * twice and could drift.
     */
    boxClassName?: string;
    /**
     * Forwarded to ModalShell: bound the box, scroll the children in their own
     * region and keep this shell's submit row below that region. A form dialog
     * with more content than a viewport has to offer is the case this exists
     * for — see the `scrollableBody` docblock in ModalShell for why it is not
     * the default.
     */
    scrollableBody?: boolean;
    /**
     * Forwarded to ModalShell: `data-testid` on the modal-box, so a caller can
     * address the dialog it cannot own without wrapping its content in an
     * element that exists only to carry the id. Left unset, the box renders no
     * `data-testid` at all.
     */
    testId?: string;
    children: ReactNode;
}

/**
 * A form-shaped dialog: header, body, and a submit/cancel footer.
 *
 * The accessibility contract is not here, it lives in ModalShell. This
 * component only adds the form and its footer, which is why the two are split:
 * eleven of the modals fixed for FE-8 have no form at all and could not
 * sensibly use this one.
 */
export default function ModalDialogShell({
    title,
    icon,
    onClose,
    isDirty = false,
    onDelete,
    isSubmitting,
    onSubmit,
    noValidate = false,
    modalRef,
    maxWidth = 'default',
    secondaryAction,
    submitText = t`Speichern`,
    cancelText = t`Abbrechen`,
    submitClassName = 'btn-primary',
    descriptionId,
    className = '',
    boxClassName,
    scrollableBody = false,
    testId,
    children,
}: ModalDialogShellProps) {
    const requestClose = useGuardedClose(onClose, isDirty);

    // No `shrink-0` on this row, on purpose: in the bounded layout ModalShell
    // wraps the footer in its own `shrink-0` region, so pinning the row is the
    // shell's job. That is what lets a bounded dialog use this footer verbatim
    // instead of hand-rolling one — which is what GalleryModal had to do.
    const cancelButton = (
        <button type="button" className="btn btn-ghost" onClick={requestClose}>{cancelText}</button>
    );
    const submitButton = (
        <button type="submit" className={`btn ${submitClassName}`} disabled={isSubmitting}>
            {isSubmitting ? <span className="loading loading-spinner"></span> : submitText}
        </button>
    );
    const footer = onDelete ? (
        <div className="form-actions-3 col-span-full mt-8" data-testid="modal-actions">
            <button type="button" className="btn btn-outline btn-error" onClick={onDelete}><Trans>Löschen</Trans></button>
            {cancelButton}
            {submitButton}
        </div>
    ) : (
        <div className="form-actions col-span-full mt-8" data-testid="modal-actions">
            {cancelButton}
            {submitButton}
        </div>
    );

    return (
        <ModalShell
            title={title}
            icon={icon}
            onClose={onClose}
            isDirty={isDirty}
            modalRef={modalRef}
            maxWidth={maxWidth}
            secondaryAction={secondaryAction}
            descriptionId={descriptionId}
            className={className}
            boxClassName={boxClassName}
            scrollableBody={scrollableBody}
            testId={testId}
            onFormSubmit={onSubmit}
            noValidate={noValidate}
            footer={footer}
        >
            {children}
        </ModalShell>
    );
}

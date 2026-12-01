import { t } from '@lingui/core/macro';
import { createContext, useContext, useRef } from 'react';
import type { ConfirmOptions } from './UIContext';

/**
 * The confirmation bridge for the generic `ModalShell`.
 *
 * `ModalShell` is deliberately usable without `UIProvider`: most dialogs have
 * no form, and their unit tests render the shell directly. Calling `useUI()`
 * there would throw, so the shell reads this optional context instead. The real
 * app gets a value from `UIProvider`, which already owns the one global
 * confirmation dialog; a caller-less render gets `null` and simply closes as
 * before. That keeps the dirty check opt-in (`isDirty`) and leaves every dialog
 * that does not pass it byte-for-byte unchanged.
 */
export interface ModalConfirmContextValue {
    confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export const ModalConfirmContext = createContext<ModalConfirmContextValue | null>(null);

/** The global confirm function, or `null` when no `UIProvider` is mounted. */
export function useModalConfirm(): ((options: ConfirmOptions) => Promise<boolean>) | null {
    return useContext(ModalConfirmContext)?.confirm ?? null;
}

/**
 * The single discard guard behind `ModalShell`'s four close paths and
 * `ModalDialogShell`'s footer cancel button.
 *
 * Escape arrives twice in a browser (a `keydown` and the native `cancel`
 * event), and a pointer can hit the backdrop twice in quick succession. The
 * ref keeps those from queueing two identical confirmations; it is only ever
 * read and written inside the returned handler, never during render.
 *
 * The wording is the one the coupon drawer already uses, so a user sees the
 * same confirmation in every form dialog of the app.
 */
export function useGuardedClose(onClose: () => void, isDirty: boolean): () => void {
    const confirm = useModalConfirm();
    const confirmingRef = useRef(false);

    return () => {
        if (confirmingRef.current) return;
        if (!isDirty || !confirm) {
            onClose();
            return;
        }

        confirmingRef.current = true;
        void confirm({
            title: t`Ungespeicherte Änderungen`,
            message: t`Möchtest du die eingegebenen Daten wirklich verwerfen?`,
            confirmText: t`Verwerfen`,
            confirmColor: 'warning',
        }).then((confirmed) => {
            confirmingRef.current = false;
            if (confirmed) onClose();
        });
    };
}

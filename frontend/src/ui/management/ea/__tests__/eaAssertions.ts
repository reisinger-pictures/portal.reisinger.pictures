import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, type Mock } from 'vitest';

/**
 * MS-20: the loading branch is one German status line. The panel that owns the
 * row is still the caller's integration point; only the assertion template is
 * shared.
 */
export function expectLoadingStatus(text: string): void {
    expect(screen.getByRole('status')).toHaveTextContent(text);
}

/**
 * MS-20: the error branch is an alert with the German message plus a retry
 * button wired to the caller's retry (SWR `mutate` or an `onRetry` prop). The
 * spy is passed in so each panel keeps its own wiring under assertion.
 */
export async function expectErrorStateWithRetry(text: string, retry: Mock): Promise<void> {
    expect(screen.getByRole('alert')).toHaveTextContent(text);
    await userEvent.click(screen.getByRole('button', { name: 'Erneut laden' }));
    expect(retry).toHaveBeenCalledTimes(1);
}

/**
 * #99: opening a dialog must not show required-field errors before a field was
 * touched/left or a submit was tried. The messages are the exact texts of the
 * dialog's own validation, so a premature error is still caught verbatim.
 */
export function expectNoRequiredFieldError(dialog: HTMLElement, messages: string[]): void {
    for (const message of messages) {
        expect(within(dialog).queryByText(message)).not.toBeInTheDocument();
    }
}

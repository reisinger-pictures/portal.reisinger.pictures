import {describe, it, expect, vi} from 'vitest';
import {fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../test-setup';
import CreateUserModal from '../management/components/CreateUserModal';

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(() => ({showToast: vi.fn()})),
}));

describe('CreateUserModal', () => {
    it('submits the validated name and email payload', async () => {
        const eventUser = userEvent.setup();
        const onCreate = vi.fn().mockResolvedValue(undefined);
        renderWithProviders(
            <CreateUserModal isOpen onClose={vi.fn()} onCreate={onCreate} />,
        );

        await eventUser.type(screen.getByLabelText('Name'), 'Anna Beispiel');
        await eventUser.type(screen.getByLabelText('E-Mail Adresse'), 'anna@example.com');
        await eventUser.click(screen.getByRole('button', {name: 'Nutzer anlegen & Einladen'}));

        await waitFor(() => expect(onCreate).toHaveBeenCalledWith('Anna Beispiel', 'anna@example.com'));
    });

    it('rejects an invalid email before submitting', async () => {
        const eventUser = userEvent.setup();
        const onCreate = vi.fn().mockResolvedValue(undefined);
        renderWithProviders(
            <CreateUserModal isOpen onClose={vi.fn()} onCreate={onCreate} />,
        );

        await eventUser.type(screen.getByLabelText('Name'), 'Anna Beispiel');
        await eventUser.type(screen.getByLabelText('E-Mail Adresse'), 'not-an-email');
        await eventUser.click(screen.getByRole('button', {name: 'Nutzer anlegen & Einladen'}));

        expect(await screen.findByRole('alert')).toHaveTextContent('Ungültige E-Mail-Adresse');
        expect(screen.getByLabelText('E-Mail Adresse')).toHaveAttribute('aria-invalid', 'true');
        expect(onCreate).not.toHaveBeenCalled();
    });

    it('marks the name and email fields as required', () => {
        const {container} = renderWithProviders(
            <CreateUserModal isOpen onClose={vi.fn()} onCreate={vi.fn()} />,
        );

        expect(container.querySelector('input[name="name"]')).toBeRequired();
        expect(container.querySelector('input[name="email"]')).toBeRequired();
    });

    it('clears a cancelled draft when the modal is reopened', async () => {
        const onClose = vi.fn();
        const {container, rerender} = renderWithProviders(
            <CreateUserModal isOpen onClose={onClose} onCreate={vi.fn()} />,
        );
        const nameInput = container.querySelector('input[name="name"]') as HTMLInputElement;
        const emailInput = container.querySelector('input[name="email"]') as HTMLInputElement;

        fireEvent.change(nameInput, {target: {value: 'Alter Entwurf'}});
        fireEvent.change(emailInput, {target: {value: 'alter@example.com'}});
        fireEvent.click(screen.getByRole('button', {name: 'Abbrechen'}));
        expect(onClose).toHaveBeenCalledTimes(1);

        rerender(<CreateUserModal isOpen={false} onClose={onClose} onCreate={vi.fn()} />);
        rerender(<CreateUserModal isOpen onClose={onClose} onCreate={vi.fn()} />);

        const reopenedNameInput = container.querySelector('input[name="name"]') as HTMLInputElement;
        const reopenedEmailInput = container.querySelector('input[name="email"]') as HTMLInputElement;
        await waitFor(() => {
            expect(reopenedNameInput).toHaveValue('');
            expect(reopenedEmailInput).toHaveValue('');
        });
    });

    // FE-8 regression: the modal must expose the dialog contract and handle Escape.
    it('exposes an aria-modal dialog and closes on Escape', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(
            <CreateUserModal isOpen onClose={onClose} onCreate={vi.fn()} />,
        );

        const dialog = screen.getByRole('dialog', {name: 'Neuen Nutzer einladen'});
        expect(dialog).toHaveAttribute('aria-modal', 'true');

        await user.keyboard('{Escape}');

        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

import { createRef, type FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../test-setup';
import PasswordInput from '../PasswordInput';

describe('PasswordInput', () => {
    it('starts hidden with a stable accessible name, stateful pressed state and changing title', () => {
        const { container } = renderWithProviders(<PasswordInput aria-label="Passwort" />);

        expect(container.querySelector('input')).toHaveAttribute('type', 'password');
        const toggle = screen.getByRole('button', { name: 'Passwort anzeigen' });
        expect(toggle).toHaveAttribute('type', 'button');
        expect(toggle).toHaveAttribute('aria-label', 'Passwort anzeigen');
        expect(toggle).toHaveAttribute('aria-pressed', 'false');
        expect(toggle).toHaveAttribute('title', 'Passwort anzeigen');
    });

    it('toggles the field between password and text and back', async () => {
        const user = userEvent.setup();
        const { container } = renderWithProviders(<PasswordInput aria-label="Passwort" />);
        const input = container.querySelector('input')!;
        const toggle = screen.getByRole('button', { name: 'Passwort anzeigen' });

        await user.click(toggle);
        expect(input).toHaveAttribute('type', 'text');
        expect(input).toHaveFocus();
        expect(toggle).toHaveAttribute('aria-label', 'Passwort anzeigen');
        expect(toggle).toHaveAttribute('aria-pressed', 'true');
        expect(toggle).toHaveAttribute('title', 'Passwort verbergen');

        await user.click(toggle);
        expect(input).toHaveAttribute('type', 'password');
        expect(input).toHaveFocus();
        expect(toggle).toHaveAttribute('aria-label', 'Passwort anzeigen');
        expect(toggle).toHaveAttribute('aria-pressed', 'false');
        expect(toggle).toHaveAttribute('title', 'Passwort anzeigen');
    });

    it('keeps visibility local to each field', async () => {
        const user = userEvent.setup();
        const { container } = renderWithProviders(
            <>
                <PasswordInput aria-label="Erstes Passwort" />
                <PasswordInput aria-label="Zweites Passwort" />
            </>,
        );
        const [first, second] = Array.from(container.querySelectorAll('input'));

        await user.click(screen.getAllByRole('button')[0]);
        expect(first).toHaveAttribute('type', 'text');
        expect(second).toHaveAttribute('type', 'password');
    });

    it('hides again when the submit/reset signal changes', async () => {
        const user = userEvent.setup();
        const { container, rerender } = renderWithProviders(<PasswordInput aria-label="Passwort" resetKey={0} />);
        const input = container.querySelector('input')!;

        await user.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
        expect(input).toHaveAttribute('type', 'text');

        // react-hook-form increments formState.submitCount on submit; a plain
        // form increments its own counter. Both reach the component here.
        rerender(<PasswordInput aria-label="Passwort" resetKey={1} />);
        expect(input).toHaveAttribute('type', 'password');
        expect(screen.getByRole('button', { name: 'Passwort anzeigen' })).toHaveAttribute('aria-pressed', 'false');

        await user.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
        expect(input).toHaveAttribute('type', 'text');
    });

    it('forwards native props and the ref without submitting the form', async () => {
        const user = userEvent.setup();
        const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
        const ref = createRef<HTMLInputElement>();
        const { container } = renderWithProviders(
            <form onSubmit={onSubmit}>
                <PasswordInput
                    ref={ref}
                    name="password"
                    aria-label="Passwort"
                    required
                    autoComplete="current-password"
                    defaultValue="geheim"
                />
            </form>,
        );
        const input = container.querySelector('input')!;

        expect(ref.current).toBe(input);
        expect(input).toHaveAttribute('name', 'password');
        expect(input).toBeRequired();
        expect(input).toHaveAttribute('autocomplete', 'current-password');
        expect(input).toHaveValue('geheim');

        await user.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
        expect(onSubmit).not.toHaveBeenCalled();
        expect(input).toHaveFocus();
    });

    it('renders an optional trailing action inside the input field', async () => {
        const user = userEvent.setup();
        const onCopy = vi.fn();
        const { container } = renderWithProviders(
            <PasswordInput
                aria-label="MCP-URL"
                endAction={<button type="button" aria-label="URL kopieren" onClick={onCopy}>Kopieren</button>}
            />,
        );
        const input = container.querySelector('input')!;
        const copyButton = screen.getByRole('button', { name: 'URL kopieren' });
        const visibilityButton = screen.getByRole('button', { name: 'Passwort anzeigen' });

        expect(input.parentElement).toContainElement(copyButton);
        expect(input.parentElement).toContainElement(visibilityButton);
        expect(input).toHaveClass('pr-24');

        await user.click(copyButton);
        expect(onCopy).toHaveBeenCalledOnce();
    });
});

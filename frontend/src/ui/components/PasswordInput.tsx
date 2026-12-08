import { useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { t } from '@lingui/core/macro';

interface PasswordInputProps extends Omit<ComponentProps<'input'>, 'type'> {
    /**
     * Changes when the owning form is submitted or reset. react-hook-form
     * exposes this as `formState.submitCount`; a plain React form passes a
     * counter it increments in its submit handler. A new value hides the field,
     * so a revealed secret cannot survive into the next attempt.
     */
    resetKey?: string | number;
}

/**
 * The single password field used by every password input in the portal.
 *
 * Visibility is local to this instance, never global and never derived from the
 * field value: two fields on one form can be shown independently. The input
 * keeps all native attributes (`required`, `autoComplete`, `register()` props,
 * `data-testid`, …) and the toggle is a `button[type="button"]`, so revealing a
 * password never submits the form. The toggle follows the ARIA toggle-button
 * pattern: its accessible name stays `Passwort anzeigen` while `aria-pressed`
 * carries the visibility state. Only the visible `title` changes with the
 * action (`Passwort anzeigen` / `Passwort verbergen`). Toggling returns focus
 * to the input, so the user can keep typing (or use the keyboard) without
 * re-clicking the field.
 */
export default function PasswordInput({ resetKey, className = '', ...inputProps }: PasswordInputProps) {
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const [visibility, setVisibility] = useState({ key: resetKey, visible: false });
    const visible = visibility.key === resetKey && visibility.visible;
    const showLabel = t`Passwort anzeigen`;
    const hideLabel = t`Passwort verbergen`;

    const handleToggle = () => {
        setVisibility({ key: resetKey, visible: !visible });
        // The forwarded ref (react-hook-form register) stays on the input; this
        // ref only finds the sibling so focus returns after the button click.
        wrapperRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    };

    return (
        <div className="join w-full" ref={wrapperRef}>
            <input
                {...inputProps}
                type={visible ? 'text' : 'password'}
                className={`input input-bordered join-item min-w-0 flex-1 ${className}`}
            />
            <button
                type="button"
                className="btn btn-ghost join-item"
                aria-label={showLabel}
                aria-pressed={visible}
                title={visible ? hideLabel : showLabel}
                onClick={handleToggle}
            >
                {visible
                    ? <span className="iconify mdi--eye-off text-lg" aria-hidden="true"></span>
                    : <span className="iconify mdi--eye text-lg" aria-hidden="true"></span>}
            </button>
        </div>
    );
}

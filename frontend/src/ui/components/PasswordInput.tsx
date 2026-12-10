import { useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { t } from '@lingui/core/macro';

interface PasswordInputProps extends Omit<ComponentProps<'input'>, 'type'> {
    /**
     * Changes when the owning form is submitted or reset. react-hook-form
     * exposes this as `formState.submitCount`; a plain React form passes a
     * counter it increments in its submit handler. A new value hides the field,
     * so a revealed secret cannot survive into the next attempt.
     */
    resetKey?: string | number;
    /** Optional trailing action rendered beside the visibility toggle. */
    endAction?: ReactNode;
    /**
     * Accessible names for the visibility toggle when the field does not hold
     * a password (KZ-12: the MCP secret URL must announce "URL anzeigen",
     * not "Passwort anzeigen"). Defaults stay the password wording.
     */
    toggleLabels?: { show: string; hide: string };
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
export default function PasswordInput({ resetKey, endAction, toggleLabels, className = '', ...inputProps }: PasswordInputProps) {
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const [visibility, setVisibility] = useState({ key: resetKey, visible: false });
    const visible = visibility.key === resetKey && visibility.visible;
    const showLabel = toggleLabels?.show ?? t`Passwort anzeigen`;
    const hideLabel = toggleLabels?.hide ?? t`Passwort verbergen`;
    const trailingPaddingClass = endAction ? 'pr-24' : 'pr-12';

    const handleToggle = () => {
        setVisibility({ key: resetKey, visible: !visible });
        // The forwarded ref (react-hook-form register) stays on the input; this
        // ref only finds the sibling so focus returns after the button click.
        wrapperRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    };

    return (
        <div className="relative w-full" ref={wrapperRef}>
            <input
                {...inputProps}
                type={visible ? 'text' : 'password'}
                className={`input input-bordered w-full ${trailingPaddingClass} ${className}`}
            />
            <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center">
                <button
                    type="button"
                    className="btn btn-ghost btn-square"
                    aria-label={showLabel}
                    aria-pressed={visible}
                    title={visible ? hideLabel : showLabel}
                    onClick={handleToggle}
                >
                    {visible
                        ? <span className="iconify mdi--eye-off text-lg" aria-hidden="true"></span>
                        : <span className="iconify mdi--eye text-lg" aria-hidden="true"></span>}
                </button>
                {endAction}
            </div>
        </div>
    );
}

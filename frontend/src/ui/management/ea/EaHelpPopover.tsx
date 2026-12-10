import {useEffect, useId, useRef, useState} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import type {EaHelpText} from '../../../logic/useEa';

interface Props {
    help?: EaHelpText;
}

const OPEN_EVENT = 'ea-help-popover-open';

/** Zeigt den unveränderten Hilfetext aus dem gepinnten Artefakt als Popover. */
export default function EaHelpPopover({help}: Props) {
    const [isOpen, setIsOpen] = useState(false);
    const tooltipId = useId().replace(/:/g, '');
    const wrapperRef = useRef<HTMLSpanElement | null>(null);
    const buttonRef = useRef<HTMLButtonElement | null>(null);

    // NAV-06/AW-13: Singleton — nur ein offenes Popover, Escape und
    // Außenklick schließen, Escape gibt den Fokus auf den „?“-Knopf zurück.
    useEffect(() => {
        if (!isOpen) return;
        const onOtherOpen = (event: Event) => {
            const detail = (event as CustomEvent<string>).detail;
            if (detail !== tooltipId) setIsOpen(false);
        };
        const onDocumentPointerDown = (event: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false);
                buttonRef.current?.focus();
            }
        };
        window.addEventListener(OPEN_EVENT, onOtherOpen);
        document.addEventListener('mousedown', onDocumentPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener(OPEN_EVENT, onOtherOpen);
            document.removeEventListener('mousedown', onDocumentPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [isOpen, tooltipId]);

    if (help === undefined || (help.hilfetext === '' && help.portal_note === null)) {
        return null;
    }

    const kz = help.kz;
    const label = t`Hilfe zu Kennzahl ${kz}`;
    const toggle = () => {
        setIsOpen((open) => {
            if (!open) window.dispatchEvent(new CustomEvent(OPEN_EVENT, {detail: tooltipId}));
            return !open;
        });
    };

    return (
        <span className="relative inline-block" ref={wrapperRef}>
            <button
                type="button"
                ref={buttonRef}
                className="btn btn-ghost btn-xs min-h-11 min-w-11"
                aria-label={label}
                aria-haspopup="true"
                aria-expanded={isOpen}
                aria-controls={tooltipId}
                aria-describedby={isOpen ? tooltipId : undefined}
                onClick={toggle}
            >
                ?
            </button>
            {isOpen && (
                <span id={tooltipId} role="tooltip" className="absolute right-0 top-full z-20 mt-1 w-72 rounded-box border border-base-300 bg-base-100 p-3 text-left text-sm shadow-lg">
                    <span className="block font-semibold">{help.bezeichnung} · {help.kz}</span>
                    {help.hilfetext !== '' && <span className="mt-2 block whitespace-normal">{help.hilfetext}</span>}
                    {help.portal_note !== null && (
                        <span className="mt-2 block border-t border-base-300 pt-2">
                            <Trans>Hinweis:</Trans> {help.portal_note}
                        </span>
                    )}
                </span>
            )}
        </span>
    );
}

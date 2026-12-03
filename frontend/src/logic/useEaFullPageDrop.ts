import {useRef, useState, type DragEvent} from 'react';
import {t} from '@lingui/core/macro';
import {useDocumentDrop} from './useDocumentDrop';
import {EA_DOCUMENT_MAX_BYTES} from './useEaDocumentIntake';

/** #308: exactly the types the native picker and the inner drop zones accept. */
export const EA_FULLPAGE_DROP_ACCEPT = [
    'application/pdf', '.pdf', 'image/png', '.png', 'image/jpeg', '.jpg', '.jpeg',
] as const;

export const isDropInsideDialog = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('[role="dialog"]') !== null;

/**
 * #308: the whole EA view — every tab, header and month rail — is one drop
 * target. Inner `DocumentDropZone`s call `preventDefault()` on their drop, so a
 * bubbling drop is skipped here instead of starting a second intake; the same
 * holds for a target inside an open dialog. Drag events carry no usable
 * `relatedTarget`, so a depth counter keeps the overlay up while the pointer
 * moves between children of the view.
 */
export function useEaFullPageDrop(onFile: (file: File) => void) {
    const depth = useRef(0);
    const [isDragging, setIsDragging] = useState(false);
    const {handleDragOver, handleDrop} = useDocumentDrop({
        accept: EA_FULLPAGE_DROP_ACCEPT,
        onFile,
        maxBytes: EA_DOCUMENT_MAX_BYTES,
        rejectMessage: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
    });

    const onDragEnter = (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) return;
        depth.current += 1;
        setIsDragging(true);
    };

    const onDragOver = (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) return;
        handleDragOver(event);
        if (depth.current === 0) {
            depth.current = 1;
            setIsDragging(true);
        }
    };

    const onDragLeave = (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setIsDragging(false);
    };

    const onDrop = (event: DragEvent<HTMLElement>) => {
        depth.current = 0;
        setIsDragging(false);
        if (event.defaultPrevented || isDropInsideDialog(event.target)) return;
        handleDrop(event);
    };

    return {isDragging, onDragEnter, onDragOver, onDragLeave, onDrop};
}

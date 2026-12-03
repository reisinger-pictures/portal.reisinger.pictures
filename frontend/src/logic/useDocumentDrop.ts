import {useContext, useState, type DragEvent} from 'react';
import {t} from '@lingui/core/macro';
import {UIContext} from '../ui/components/UIContext';

export interface DocumentDropOptions {
    /** MIME types and/or extensions, e.g. `['application/pdf', '.pdf']`. */
    accept: readonly string[];
    onFile: (file: File) => void;
    maxBytes?: number;
    disabled?: boolean;
    rejectMessage?: string;
}

/**
 * A dragged file often has no MIME type in the browser. In that case the file
 * suffix decides; with a MIME type present the declared MIME types decide the
 * result (the same rule the native picker's `accept` attribute applies).
 */
export function isAcceptedDocumentFile(file: File, accept: readonly string[]): boolean {
    const mimes = accept.filter((token) => !token.startsWith('.')).map((token) => token.toLowerCase());
    const extensions = accept.filter((token) => token.startsWith('.')).map((token) => token.toLowerCase());
    const name = file.name.toLowerCase();

    if (file.type === '') return extensions.some((extension) => name.endsWith(extension));
    if (mimes.length === 0) return extensions.some((extension) => name.endsWith(extension));
    return mimes.includes(file.type.toLowerCase());
}

export const formatDocumentMaxSize = (bytes: number): string => {
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
    return `${Math.round(bytes / (1024 * 1024))} MB`;
};

/**
 * One German message for picker and drop rejections. Called from a component
 * body so the Lingui macro runs after i18n activation.
 */
export function documentTooLargeMessage(maxBytes: number): string {
    const maxLabel = formatDocumentMaxSize(maxBytes);
    return t`Die Datei ist zu groß. Maximal ${maxLabel} erlaubt.`;
}

/**
 * Shared drag & drop for document/file uploads. The native picker next to the
 * drop zone stays the keyboard-accessible equivalent; this hook only accepts
 * the first dropped file, applies the flow's own accept/size rules and reports
 * a rejection through the UI toast.
 */
export function useDocumentDrop({
    accept,
    onFile,
    maxBytes,
    disabled = false,
    rejectMessage,
}: DocumentDropOptions) {
    // `useUI()` throws without a provider. The app always has one; unit tests
    // of the surrounding flows render with I18nProvider only, so read the same
    // context directly and stay a no-op outside it.
    const showToast = useContext(UIContext)?.showToast ?? (() => undefined);
    const [isDragging, setIsDragging] = useState(false);

    const handleDragOver = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        if (!disabled) setIsDragging(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        setIsDragging(false);
    };

    const handleDrop = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        setIsDragging(false);
        if (disabled) return;

        const file = event.dataTransfer.files?.[0];
        if (!file) return;
        if (!isAcceptedDocumentFile(file, accept)) {
            showToast('error', rejectMessage ?? t`Bitte laden Sie eine gültige Datei hoch.`);
            return;
        }
        if (maxBytes !== undefined && file.size > maxBytes) {
            showToast('error', documentTooLargeMessage(maxBytes));
            return;
        }
        onFile(file);
    };

    return {isDragging, handleDragOver, handleDragLeave, handleDrop};
}

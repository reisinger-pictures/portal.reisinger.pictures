import {useContext, useState, type DragEvent} from 'react';
import {t} from '@lingui/core/macro';
import {UIContext} from '../ui/components/UIContext';

export interface DocumentDropOptions {
    /** MIME types and/or extensions, e.g. `['application/pdf', '.pdf']`. */
    accept: readonly string[];
    /** Single-file flows (intake, identity documents, …): the one taken file. */
    onFile?: (file: File) => void;
    /**
     * Multi-file flows (gallery, EA documents form): receives every dropped
     * file; the caller validates per file and processes them sequentially
     * with a per-file result list (see `uploadFilesSequentially`).
     */
    onFiles?: (files: File[]) => void;
    maxBytes?: number;
    disabled?: boolean;
    rejectMessage?: string;
    /**
     * BV-01: receives every dropped file beyond the first on a single-file
     * surface. Dropping several receipts must never discard files 2..n
     * silently: callers that provide this callback show the ignored names
     * durably inline instead of the toast; callers without it get the toast.
     */
    onIgnoredFiles?: (ignored: File[]) => void;
}

/** BV-01 (accepted first file): names the taken file and every ignored one. */
function multiFileIgnoredMessage(acceptedName: string, ignored: File[]): string {
    const ignoredNames = ignored.map((file) => file.name).join(', ');
    const ignoredCount = ignored.length;
    if (ignored.length === 1) {
        return t`Es wurde nur „${acceptedName}“ übernommen. Die Datei „${ignoredNames}“ wurde nicht verarbeitet. Bitte legen Sie jede Datei einzeln ab.`;
    }
    return t`Es wurde nur „${acceptedName}“ übernommen. ${ignoredCount} weitere Dateien wurden nicht verarbeitet: ${ignoredNames}. Bitte legen Sie jede Datei einzeln ab.`;
}

/** BV-01 (rejected first file): the remaining files were not processed either. */
function rejectedMultiFileMessage(ignored: File[]): string {
    const ignoredNames = ignored.map((file) => file.name).join(', ');
    const ignoredCount = ignored.length;
    if (ignored.length === 1) {
        return t`Die Datei „${ignoredNames}“ wurde nicht verarbeitet. Bitte legen Sie jede Datei einzeln ab.`;
    }
    return t`${ignoredCount} weitere Dateien wurden nicht verarbeitet: ${ignoredNames}. Bitte legen Sie jede Datei einzeln ab.`;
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

export interface SelectedFileGuardOptions {
    /** MIME types and/or extensions, e.g. `['application/pdf', '.pdf']`. */
    accept: readonly string[];
    maxBytes?: number;
    /** German message for a wrong type; the size message is derived from `maxBytes`. */
    rejectMessage?: string;
}

/**
 * #399/R7: the one pre-request check shared by native pickers and drops —
 * accept first, then size. Returns the German rejection to show the user, or
 * `null` when the file may proceed. The server stays authoritative; this
 * only spares a doomed request (and, for identity/offer uploads, a preview
 * or extraction attempt on a file that can never be accepted).
 */
export function selectedFileRejection(
    file: File,
    {accept, maxBytes, rejectMessage}: SelectedFileGuardOptions,
): string | null {
    if (!isAcceptedDocumentFile(file, accept)) {
        return rejectMessage ?? t`Bitte laden Sie eine gültige Datei hoch.`;
    }
    if (maxBytes !== undefined && file.size > maxBytes) {
        return documentTooLargeMessage(maxBytes);
    }
    return null;
}

export interface FileSelectionGuardOptions extends SelectedFileGuardOptions {
    onFile: (file: File) => void;
    /** Multi-file selection: receives every accepted file from `selectFiles`. */
    onFiles?: (files: File[]) => void;
    /** Receives the German rejection, or `null` when a file is accepted. */
    onReject?: (message: string | null) => void;
    /** Per-file rejections from `selectFiles` (file + German reason). */
    onRejectedFiles?: (rejected: {file: File; message: string}[]) => void;
    /** Toast rejections via the UI context (default); inline-only surfaces pass `false`. */
    notify?: boolean;
}

export type SequentialUploadResult<T> =
    | {file: File; ok: true; value: T}
    | {file: File; ok: false; error: string};

export interface SequentialUploadOptions {
    /** Per-file pre-check; a returned German message fails only that file. */
    validate?: (file: File) => string | null;
    /** Maps a thrown upload error to the German text shown for that file. */
    errorText?: (cause: unknown) => string;
    /**
     * GA-02: when aborted, the in-flight file settles as aborted and every
     * remaining file is reported (not silently dropped) without being
     * processed. Callers pass the same signal to their transport.
     */
    signal?: AbortSignal;
    /** GA-02: called after each settled file with (settled, total). */
    onProgress?: (completed: number, total: number) => void;
}

/**
 * Owner decision 2026-12-10 („Alle nacheinander, mit Ergebnisliste“): the one
 * sequential multi-file pipeline shared by the gallery and the EA documents
 * form — validate per file, upload one after another, collect one result per
 * file and continue on error. A failure is attributed to its file, never
 * silently skipped and never aborting the remaining files. Single-file
 * flows do not use this helper.
 */
export async function uploadFilesSequentially<T>(
    files: readonly File[],
    process: (file: File) => Promise<T>,
    options: SequentialUploadOptions = {},
): Promise<SequentialUploadResult<T>[]> {
    const results: SequentialUploadResult<T>[] = [];
    const isAbortCause = (cause: unknown): boolean =>
        options.signal?.aborted === true
        || (cause instanceof Error && cause.name === 'AbortError');
    for (const file of files) {
        if (options.signal?.aborted === true) {
            results.push({file, ok: false, error: t`Upload abgebrochen.`});
            options.onProgress?.(results.length, files.length);
            continue;
        }
        const rejection = options.validate?.(file) ?? null;
        if (rejection !== null) {
            results.push({file, ok: false, error: rejection});
            options.onProgress?.(results.length, files.length);
            continue;
        }
        try {
            const value = await process(file);
            results.push({file, ok: true, value});
        } catch (cause) {
            const error = isAbortCause(cause)
                ? t`Upload abgebrochen.`
                : (options.errorText?.(cause)
                    ?? (cause instanceof Error && cause.message.trim() !== ''
                        ? cause.message
                        : t`Die Datei konnte nicht hochgeladen werden.`));
            results.push({file, ok: false, error});
        }
        options.onProgress?.(results.length, files.length);
    }
    return results;
}

/**
 * #399/R7: `selectFile` for a native picker (and, where useful, its drop
 * zone): rejects through the guard above and only hands accepted files to
 * `onFile`, so picker and drop run the exact same pipeline.
 */
export function useFileSelectionGuard({
    accept, maxBytes, rejectMessage, onFile, onFiles, onReject, onRejectedFiles, notify = true,
}: FileSelectionGuardOptions) {
    const showToast = useContext(UIContext)?.showToast ?? (() => undefined);

    const selectFile = (file: File | null | undefined) => {
        if (!file) return;
        const rejection = selectedFileRejection(file, {accept, maxBytes, rejectMessage});
        if (rejection !== null) {
            if (notify) showToast('error', rejection);
            onReject?.(rejection);
            return;
        }
        onReject?.(null);
        onFile(file);
    };

    /** Multi-file twin of `selectFile`: validates each file, hands the accepted ones on as a batch and reports every rejection per file. */
    const selectFiles = (files: readonly File[]) => {
        const accepted: File[] = [];
        const rejected: {file: File; message: string}[] = [];
        for (const file of files) {
            const rejection = selectedFileRejection(file, {accept, maxBytes, rejectMessage});
            if (rejection !== null) {
                rejected.push({file, message: rejection});
            } else {
                accepted.push(file);
            }
        }
        if (onRejectedFiles !== undefined) {
            onRejectedFiles(rejected);
        } else if (rejected.length > 0) {
            if (notify) showToast('error', rejected[0].message);
            onReject?.(rejected[0].message);
        } else {
            onReject?.(null);
        }
        if (accepted.length === 0) return;
        if (onFiles !== undefined) {
            onFiles(accepted);
        } else {
            for (const file of accepted) onFile(file);
        }
    };

    return {selectFile, selectFiles};
}

/**
 * Shared drag & drop for document/file uploads. The native picker next to the
 * drop zone stays the keyboard-accessible equivalent; this hook only accepts
 * the first dropped file, applies the flow's own accept/size rules and reports
 * a rejection through the UI toast.
 *
 * BV-01 / owner decision 2026-12-10: single-file surfaces (an intake
 * preview, one identity document) keep one-file-at-a-time — but files 2..n
 * are named in an explicit notice (toast, or `onIgnoredFiles` for a durable
 * inline message) instead of being discarded silently. Surfaces that pass
 * `onFiles` instead receive every dropped file and process them all
 * sequentially with a per-file result list; they own validation/reporting.
 */
export function useDocumentDrop({
    accept,
    onFile,
    onFiles,
    maxBytes,
    disabled = false,
    rejectMessage,
    onIgnoredFiles,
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
        // RE-17: das Verlassen eines Kind-Elements (z. B. des Picker-Labels)
        // feuert dragleave auf der Zone — nur wenn der Zeiger die Zone selbst
        // verlässt, geht der Drag-Zustand aus.
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setIsDragging(false);
    };

    const handleDrop = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        setIsDragging(false);
        if (disabled) return;

        const files = Array.from(event.dataTransfer.files ?? []);
        if (onFiles !== undefined) {
            if (files.length > 0) onFiles(files);
            return;
        }
        const file = files[0];
        if (!file) return;
        const ignored = files.slice(1);
        const rejection = selectedFileRejection(file, {accept, maxBytes, rejectMessage});
        if (rejection !== null) {
            if (ignored.length > 0 && onIgnoredFiles !== undefined) {
                onIgnoredFiles(ignored);
                showToast('error', rejection);
            } else if (ignored.length > 0) {
                showToast('error', `${rejection} ${rejectedMultiFileMessage(ignored)}`);
            } else {
                showToast('error', rejection);
            }
            return;
        }
        onFile?.(file);
        if (ignored.length > 0) {
            if (onIgnoredFiles !== undefined) {
                onIgnoredFiles(ignored);
            } else {
                showToast('info', multiFileIgnoredMessage(file.name, ignored));
            }
        }
    };

    return {isDragging, handleDragOver, handleDragLeave, handleDrop};
}

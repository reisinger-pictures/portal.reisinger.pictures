/**
 * Pure building blocks for identity-document previews (#354).
 *
 * The production CSP is `img-src 'self' data: https:` — `blob:` is on the
 * `frame-src` allowlist only. Images therefore travel as `data:` URLs; PDFs
 * are framed through a self-generated `blob:` object URL, which the caller
 * revokes when the preview is replaced, closed or unmounted. Nothing in this
 * module touches a DOM global at import time.
 */
import {IDENTITY_DOCUMENT_MIME_TO_EXTENSION} from './identityDocumentRules';

export type IdentityDocumentKind = 'image' | 'pdf' | 'unknown';

export interface IdentityDocumentInfo {
    kind: IdentityDocumentKind;
    /** Normalised extension without a leading dot; `''` when unsupported. */
    extension: string;
    isImage: boolean;
    isPdf: boolean;
}

export type IdentityDocumentPreviewSource = 'local' | 'stored';

export interface IdentityDocumentPreview {
    kind: 'image' | 'pdf';
    /** `data:` URL for images, `blob:` URL for PDF frames. */
    src: string;
    /** Only set for PDF object URLs; `null` for `data:` URLs. */
    objectUrl: string | null;
    filename: string;
    source: IdentityDocumentPreviewSource;
}

export interface IdentityDocumentPreviewInput {
    blob: Blob;
    filename: string;
    source: IdentityDocumentPreviewSource;
    /** Explicit MIME wins over the blob's own type when one is available. */
    mime?: string;
    /** Cancels an in-flight image FileReader; PDF object URLs are unaffected. */
    signal?: AbortSignal;
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];
const KNOWN_EXTENSIONS = [...IMAGE_EXTENSIONS, 'pdf'];

/** MIME first, filename extension as a fallback; both are lower-cased. */
export function classifyIdentityDocument(mime: string, filename: string): IdentityDocumentInfo {
    const cleanMime = mime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const fromMime = IDENTITY_DOCUMENT_MIME_TO_EXTENSION[
        cleanMime as keyof typeof IDENTITY_DOCUMENT_MIME_TO_EXTENSION
    ] ?? '';
    const rawExtension = filename.includes('.') ? filename.split('.').pop()?.toLowerCase() ?? '' : '';
    const fromName = rawExtension === 'jpeg'
        ? 'jpg'
        : KNOWN_EXTENSIONS.includes(rawExtension) ? rawExtension : '';
    const extension = fromMime || fromName;
    const kind: IdentityDocumentKind = extension === 'pdf'
        ? 'pdf'
        : IMAGE_EXTENSIONS.includes(extension) ? 'image' : 'unknown';

    return { kind, extension, isImage: kind === 'image', isPdf: kind === 'pdf' };
}

/** The one filename shape the backend also uses; unknown types fail closed. */
export function identityDocumentFilename(extension: string): string {
    const safe = extension.toLowerCase() === 'jpeg' ? 'jpg' : extension.toLowerCase();
    return `ausweis.${KNOWN_EXTENSIONS.includes(safe) ? safe : 'bin'}`;
}

/**
 * `FileReader` keeps image previews on the CSP's `data:` allowlist.
 * An optional AbortSignal cancels an in-flight read via `reader.abort()`.
 */
export function readBlobAsDataUrl(blob: Blob, signal?: AbortSignal): Promise<string | null> {
    return new Promise(resolve => {
        if (signal?.aborted === true) {
            resolve(null);
            return;
        }

        const reader = new FileReader();
        let settled = false;
        const cleanup = (): void => {
            reader.onload = null;
            reader.onerror = null;
            reader.onabort = null;
            signal?.removeEventListener('abort', onAbort);
        };
        const finish = (result: string | null): void => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
        };
        const onAbort = (): void => {
            finish(null);
            // Detached handlers prevent the abort event from re-settling.
            try {
                reader.abort();
            } catch {
                // A reader that already finished needs no abort.
            }
        };

        reader.onload = () => finish(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => finish(null);
        reader.onabort = () => finish(null);
        signal?.addEventListener('abort', onAbort, {once: true});
        reader.readAsDataURL(blob);
    });
}

export function createPdfPreviewUrl(blob: Blob): string | null {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    return URL.createObjectURL(blob);
}

export function revokePdfPreviewUrl(url: string | null | undefined): void {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
    }
}

/** Build the renderable preview; `null` means "show nothing", never a broken image. */
export async function buildIdentityDocumentPreview(
    input: IdentityDocumentPreviewInput,
): Promise<IdentityDocumentPreview | null> {
    const info = classifyIdentityDocument(input.mime ?? input.blob.type, input.filename);
    if (info.kind === 'unknown') return null;

    const filename = input.filename || identityDocumentFilename(info.extension);
    if (info.kind === 'image') {
        const src = await readBlobAsDataUrl(input.blob, input.signal);
        return src === null ? null : {
            kind: 'image', src, objectUrl: null, filename, source: input.source,
        };
    }

    const objectUrl = createPdfPreviewUrl(input.blob);
    return objectUrl === null ? null : {
        kind: 'pdf', src: objectUrl, objectUrl, filename, source: input.source,
    };
}

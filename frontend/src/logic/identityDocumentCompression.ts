/**
 * Browser-side downsizing of oversized identity-document images.
 *
 * PDFs and unknown types are never touched; only accepted images above the
 * 10 MiB limit are re-encoded as JPEG so the signer does not have to redo the
 * photo by hand. Images travel through `data:` URLs (the production CSP allows
 * `img-src 'self' data: https:` but not `blob:`), so no object URL is created.
 * Any failure returns the original file unchanged — the UI then shows the
 * existing size error instead of blocking the signer silently.
 *
 * Decoding is bounded before any `data:` URL or bitmap allocation: a 32 MiB
 * input-size guard, a 24 MP pixel cap parsed from a bounded header slice
 * (JPEG/PNG/WebP), 15 s timeouts for reads/decodes/encodes, and an optional
 * AbortSignal that cancels in-flight FileReader and canvas work when a newer
 * selection arrives or the view unmounts. Unknown, malformed or over-limit
 * headers fail closed with the original file.
 */
import { IDENTITY_DOCUMENT_MAX_BYTES } from './identityDocumentRules';
import { classifyIdentityDocument, readBlobAsDataUrl } from './identityDocumentPreview';

export interface PreparedIdentityDocumentFile {
    file: File;
    compressed: boolean;
    originalBytes: number;
}

export interface PrepareIdentityDocumentOptions {
    /** Cancels decoding/encoding; an aborted call returns the original file. */
    signal?: AbortSignal;
    /** Upper bound for decoding an input image, independent of `maxBytes`. */
    maxInputBytes?: number;
}

/**
 * Hard ceiling on how large an input file may be before decoding is attempted.
 * A `data:` URL and a full-resolution decoded bitmap can each take several times
 * the file's size in memory, so a huge photo must not enter the browser decoder
 * at all; the caller then shows the existing 10 MiB size error.
 */
export const IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_BYTES = 32 * 1024 * 1024;

/** Hard ceiling on decoded pixels, checked from the header before any decode. */
export const IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_PIXELS = 24_000_000;

const HEADER_INSPECTION_BYTES = 262_144;
const MAX_OUTPUT_EDGE = 3000;
const QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.5] as const;
const SCALES = [1, 0.8, 0.65] as const;
const FALLBACK_BASE_NAME = 'ausweis';
const TIMEOUT_MS = 15_000;
const ENCODE_ABORTED = Symbol('encode-aborted');
type EncodeOutcome = Blob | null | typeof ENCODE_ABORTED;

interface ImageDimensions {
    width: number;
    height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_IHDR = [0x49, 0x48, 0x44, 0x52] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const WEBP_VP8 = [0x56, 0x50, 0x38, 0x20] as const;
const WEBP_VP8L = [0x56, 0x50, 0x38, 0x4c] as const;
const WEBP_VP8X = [0x56, 0x50, 0x38, 0x58] as const;
const VP8_START_CODE = [0x9d, 0x01, 0x2a] as const;

function isAborted(signal?: AbortSignal): boolean {
    return signal?.aborted === true;
}

function startsWith(bytes: Uint8Array, offset: number, prefix: readonly number[]): boolean {
    if (offset < 0 || offset + prefix.length > bytes.length) return false;
    for (let i = 0; i < prefix.length; i += 1) {
        if (bytes[offset + i] !== prefix[i]) return false;
    }
    return true;
}

function u16be(bytes: Uint8Array, offset: number): number | null {
    if (offset < 0 || offset + 2 > bytes.length) return null;
    return (bytes[offset] << 8) | bytes[offset + 1];
}

function u16le(bytes: Uint8Array, offset: number): number | null {
    if (offset < 0 || offset + 2 > bytes.length) return null;
    return bytes[offset] | (bytes[offset + 1] << 8);
}

function u24le(bytes: Uint8Array, offset: number): number | null {
    if (offset < 0 || offset + 3 > bytes.length) return null;
    return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function u32be(bytes: Uint8Array, offset: number): number | null {
    if (offset < 0 || offset + 4 > bytes.length) return null;
    return (((bytes[offset] << 24) | (bytes[offset + 1] << 16)
        | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0);
}

function u32le(bytes: Uint8Array, offset: number): number | null {
    if (offset < 0 || offset + 4 > bytes.length) return null;
    return (((bytes[offset] | (bytes[offset + 1] << 8)
        | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0));
}

function validDimensions(width: number, height: number): ImageDimensions | null {
    return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
        ? { width, height }
        : null;
}

function parsePngDimensions(bytes: Uint8Array): ImageDimensions | null {
    if (!startsWith(bytes, 0, PNG_SIGNATURE) || !startsWith(bytes, 12, PNG_IHDR)) return null;
    const width = u32be(bytes, 16);
    const height = u32be(bytes, 20);
    if (width === null || height === null) return null;
    return validDimensions(width, height);
}

function isSofMarker(marker: number): boolean {
    return (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
}

function parseJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) return null;
        while (bytes[offset] === 0xff) offset += 1;
        if (offset >= bytes.length) return null;

        const marker = bytes[offset];
        offset += 1;
        // Standalone markers carry no length; EOI before SOF is malformed.
        if (marker === 0xd9) return null;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

        const length = u16be(bytes, offset);
        if (length === null || length < 2) return null;
        const segmentEnd = offset + length;
        if (segmentEnd > bytes.length) return null;

        if (isSofMarker(marker)) {
            if (length < 7) return null;
            const height = u16be(bytes, offset + 3);
            const width = u16be(bytes, offset + 5);
            if (height === null || width === null) return null;
            return validDimensions(width, height);
        }
        offset = segmentEnd;
    }
    return null;
}

function parseWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
    if (!startsWith(bytes, 0, RIFF_SIGNATURE) || !startsWith(bytes, 8, WEBP_SIGNATURE)) return null;
    if (startsWith(bytes, 12, WEBP_VP8X)) {
        const widthMinusOne = u24le(bytes, 24);
        const heightMinusOne = u24le(bytes, 27);
        if (widthMinusOne === null || heightMinusOne === null) return null;
        return validDimensions(widthMinusOne + 1, heightMinusOne + 1);
    }
    if (startsWith(bytes, 12, WEBP_VP8L)) {
        if (bytes[20] !== 0x2f) return null;
        const bits = u32le(bytes, 21);
        if (bits === null) return null;
        return validDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (startsWith(bytes, 12, WEBP_VP8)) {
        // The 3-byte VP8 frame tag starts at 20; bit 0 is 0 for a keyframe
        // and 1 for an interframe (RFC 6386 / libwebp).
        if ((bytes[20] & 0x01) !== 0 || !startsWith(bytes, 23, VP8_START_CODE)) return null;
        const width = u16le(bytes, 26);
        const height = u16le(bytes, 28);
        if (width === null || height === null) return null;
        return validDimensions(width & 0x3fff, height & 0x3fff);
    }
    return null;
}

/** Pure header parser; `null` means unsupported or malformed (fail closed). */
function parseImageHeaderDimensions(bytes: Uint8Array): ImageDimensions | null {
    return parsePngDimensions(bytes)
        ?? parseJpegDimensions(bytes)
        ?? parseWebpDimensions(bytes);
}

async function readBoundedImageDimensions(
    blob: Blob,
    signal?: AbortSignal,
): Promise<ImageDimensions | null> {
    if (isAborted(signal)) return null;
    try {
        // Only a small bounded header slice is read, never the whole file.
        const buffer = await blob.slice(0, HEADER_INSPECTION_BYTES).arrayBuffer();
        if (isAborted(signal)) return null;
        return parseImageHeaderDimensions(new Uint8Array(buffer));
    } catch {
        return null;
    }
}

function exceedsPixelCap({ width, height }: ImageDimensions): boolean {
    // Division avoids overflowing even for two 32-bit dimensions.
    return width > IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_PIXELS / height;
}

function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        if (isAborted(signal)) {
            resolve(null);
            return;
        }

        const img = new Image();
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = (): void => {
            img.onload = null;
            img.onerror = null;
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
        const settle = (result: HTMLImageElement | null): void => {
            cleanup();
            resolve(result);
        };
        const onAbort = (): void => {
            settle(null);
            // Drop the pending decode reference; handlers are already detached.
            img.src = '';
        };

        img.onload = () => settle(img);
        img.onerror = () => settle(null);
        timer = setTimeout(() => {
            settle(null);
            img.src = '';
        }, TIMEOUT_MS);
        signal?.addEventListener('abort', onAbort, {once: true});
        img.src = src;
    });
}

/** Bound FileReader's wait so a stalled read cannot hold the upload flow open. */
function readBlobWithBounds(blob: Blob, signal?: AbortSignal): Promise<string | null> {
    return new Promise(resolve => {
        if (isAborted(signal)) {
            resolve(null);
            return;
        }

        const controller = new AbortController();
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (result: string | null): void => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onCallerAbort);
            controller.signal.removeEventListener('abort', onControllerAbort);
            resolve(result);
        };
        const onCallerAbort = (): void => controller.abort();
        const onControllerAbort = (): void => finish(null);

        timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        signal?.addEventListener('abort', onCallerAbort, {once: true});
        controller.signal.addEventListener('abort', onControllerAbort, {once: true});
        void readBlobAsDataUrl(blob, controller.signal).then(finish, () => finish(null));
    });
}

function encodeJpeg(
    canvas: HTMLCanvasElement,
    quality: number,
    signal?: AbortSignal,
): Promise<EncodeOutcome> {
    return new Promise(resolve => {
        if (isAborted(signal)) {
            resolve(ENCODE_ABORTED);
            return;
        }

        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (result: EncodeOutcome): void => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve(result);
        };
        const onAbort = (): void => finish(ENCODE_ABORTED);

        timer = setTimeout(() => finish(ENCODE_ABORTED), TIMEOUT_MS);
        signal?.addEventListener('abort', onAbort, {once: true});
        try {
            canvas.toBlob(blob => finish(blob), 'image/jpeg', quality);
        } catch {
            // A synchronous encoder failure must still release timer and listener.
            finish(ENCODE_ABORTED);
        }
    });
}

function outputBaseName(filename: string): string {
    const dot = filename.lastIndexOf('.');
    const base = (dot > 0 ? filename.slice(0, dot) : filename).trim();
    return base || FALLBACK_BASE_NAME;
}

/**
 * Return a file at or below `maxBytes`, compressing oversized images only.
 * A failed, aborted or timed-out compression falls back to the untouched original file.
 */
export async function prepareIdentityDocumentFile(
    file: File,
    maxBytes = IDENTITY_DOCUMENT_MAX_BYTES,
    options: PrepareIdentityDocumentOptions = {},
): Promise<PreparedIdentityDocumentFile> {
    const {signal, maxInputBytes = IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_BYTES} = options;
    const unchanged: PreparedIdentityDocumentFile = {file, compressed: false, originalBytes: file.size};
    if (isAborted(signal)) return unchanged;
    // Refuse to decode pathologically large inputs before allocating a data: URL.
    if (file.size > maxInputBytes) return unchanged;
    if (file.size <= maxBytes || classifyIdentityDocument(file.type, file.name).kind !== 'image') {
        return unchanged;
    }

    try {
        // Parse a bounded header slice before any data: URL or Image allocation.
        const dimensions = await readBoundedImageDimensions(file, signal);
        if (isAborted(signal) || dimensions === null || exceedsPixelCap(dimensions)) return unchanged;

        const src = await readBlobWithBounds(file, signal);
        if (isAborted(signal)) return unchanged;
        if (src === null) return unchanged;

        const img = await loadImage(src, signal);
        if (isAborted(signal)) return unchanged;
        if (img === null) return unchanged;

        const naturalWidth = img.naturalWidth || img.width;
        const naturalHeight = img.naturalHeight || img.height;
        if (!naturalWidth || !naturalHeight) return unchanged;

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (ctx === null) return unchanged;

        const edgeScale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(naturalWidth, naturalHeight));
        for (const scale of SCALES) {
            if (isAborted(signal)) return unchanged;
            const factor = edgeScale * scale;
            const width = Math.max(1, Math.round(naturalWidth * factor));
            const height = Math.max(1, Math.round(naturalHeight * factor));
            canvas.width = width;
            canvas.height = height;
            // JPEG has no alpha channel; an unpainted canvas would turn
            // transparent PNG/WebP areas black.
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);

            for (const quality of QUALITIES) {
                const outcome = await encodeJpeg(canvas, quality, signal);
                if (isAborted(signal) || outcome === ENCODE_ABORTED) return unchanged;
                if (outcome !== null && outcome.size <= maxBytes) {
                    return {
                        file: new File([outcome], `${outputBaseName(file.name)}.jpg`, {
                            type: 'image/jpeg',
                            lastModified: Date.now(),
                        }),
                        compressed: true,
                        originalBytes: file.size,
                    };
                }
            }
        }
        return unchanged;
    } catch {
        return unchanged;
    }
}

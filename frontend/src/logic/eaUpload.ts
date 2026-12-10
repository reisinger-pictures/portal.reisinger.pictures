/**
 * #399/R3: the single accept/size source for every EA document surface.
 *
 * The MIME triple (`application/pdf`, `image/png`, `image/jpeg`) is exactly
 * what the backend validator `mimes:pdf,png,jpeg` allows; the extension
 * tokens ride along so `isAcceptedDocumentFile` (useDocumentDrop) can decide
 * by suffix when a browser reports an empty MIME type for a dragged file —
 * the same token pairs every drop zone and picker used before this module
 * existed. The server (`max:10240` KiB) stays authoritative; the byte limit
 * here only refuses oversized files before a request.
 */
export const EA_DOCUMENT_ACCEPT = [
    'application/pdf', '.pdf', 'image/png', '.png', 'image/jpeg', '.jpg', '.jpeg',
] as const;

/** Native-picker `accept` attribute value consisting of the MIME tokens only. */
export const EA_INTAKE_ACCEPT = 'application/pdf,image/png,image/jpeg';

/** Serverseitig `max:10240` KiB — vor dem Request prüfen, statt eine 422 zu provozieren. */
export const EA_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

export const isEaDocumentTooLarge = (file: File): boolean => file.size > EA_DOCUMENT_MAX_BYTES;

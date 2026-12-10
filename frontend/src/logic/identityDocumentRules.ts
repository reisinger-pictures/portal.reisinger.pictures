/**
 * Frontend counterpart to `App\Support\IdentityDocumentRules`.
 *
 * Customer identity documents, model age proofs, and contract-signer identity
 * documents share the same accepted format and 10 MiB limit. Their metadata,
 * storage, and encryption remain deliberately separate.
 */
export const IDENTITY_DOCUMENT_MIME_TYPES = [
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/webp',
] as const;

export const IDENTITY_DOCUMENT_IMAGE_MIME_TYPES = IDENTITY_DOCUMENT_MIME_TYPES
    .filter((mime) => mime.startsWith('image/'));

/** MIME types and extensions accepted by the three identity-document pickers. */
export const IDENTITY_DOCUMENT_ACCEPT = [
    ...IDENTITY_DOCUMENT_MIME_TYPES,
    '.pdf', '.png', '.jpg', '.jpeg', '.webp',
] as const;

/** Server `max:10240` KiB, expressed in bytes for picker/drop pre-checks. */
export const IDENTITY_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

/** Keep preview detection aligned with the backend's accepted MIME set. */
export const IDENTITY_DOCUMENT_MIME_TO_EXTENSION = {
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    // Historical browser aliases retained for preview classification only.
    'image/jpg': 'jpg',
} as const;

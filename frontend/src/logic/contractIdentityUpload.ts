import { t } from '@lingui/core/macro';
import { apiUpload } from '../api';

export {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_MAX_BYTES,
} from './identityDocumentRules';

export interface VerifiedIdentityDocument {
    id: string | number;
    status: 'verified';
    checked_at: string | null;
    name_matches: boolean;
    birthdate_valid: boolean;
    age_ok: boolean;
}

export interface IdentityDocumentUploadResponse {
    document: VerifiedIdentityDocument;
}

/** Multipart upload through the shared api.ts FormData boundary. */
export function uploadIdentityDocument(personalToken: string, file: File): Promise<IdentityDocumentUploadResponse> {
    const body = new FormData();
    body.append('document', file);

    return apiUpload<IdentityDocumentUploadResponse>(
        `/api/contracts/sign/${personalToken}/identity-document`,
        body,
    );
}

/** German, reason-specific rejection text; the server stays authoritative. */
export function identityRejectionMessage(reason: string | undefined, fallback: string): string {
    switch (reason) {
        case 'mime':
        case 'too_large':
            return t`Bitte laden Sie ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch, das höchstens 10 MB groß ist. Bei einem Foto hilft oft eine kleinere Bilddatei oder ein PDF.`;
        case 'raster':
        case 'environment':
            return t`Das Dokument konnte nicht gelesen werden. Bitte fotografieren Sie es näher, schärfer und ohne Blendung oder laden Sie ein PDF hoch.`;
        case 'no_text':
            return t`Im Dokument wurde kein lesbarer Text gefunden. Bitte fotografieren Sie den Ausweis vollständig, gerade und ohne Schatten oder Blendung und versuchen Sie es erneut.`;
        case 'name_mismatch':
            return t`Der Name auf dem Ausweis entspricht nicht dem Unterzeichner.`;
        case 'birthdate_invalid':
            return t`Auf dem Ausweis wurde kein gültiges Geburtsdatum erkannt.`;
        case 'underage':
            return t`Das erkannte Geburtsdatum ergibt ein Alter unter 18 Jahren.`;
        case 'not_required':
            return t`Für diesen Vertrag ist kein Ausweisdokument erforderlich.`;
        default:
            return fallback;
    }
}

/** Extract the typed backend reason without trusting the error shape. */
export function identityRejectionReason(error: unknown): string | undefined {
    if (typeof error !== 'object' || error === null || !('info' in error)) {
        return undefined;
    }

    const info = (error as { info?: unknown }).info;
    if (typeof info !== 'object' || info === null || !('reason' in info)) {
        return undefined;
    }

    const reason = (info as { reason?: unknown }).reason;

    return typeof reason === 'string' ? reason : undefined;
}

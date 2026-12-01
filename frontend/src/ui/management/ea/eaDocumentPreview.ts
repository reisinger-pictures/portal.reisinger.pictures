/**
 * The metadata both preview callers actually have: a year's document row
 * (`EaDocument`) and a document attached to an asset (`EaAssetDocument`).
 * Neither carries a storage path; the id is the only key the same-origin
 * preview endpoint needs.
 */
export interface PreviewableDocument {
    id: number;
    original_name: string;
    mime_type?: string | null;
}

/** #104: images get a thumbnail, everything else is treated as a PDF. */
export const isImageDocument = (document: PreviewableDocument): boolean => {
    const mime = document.mime_type?.toLowerCase() ?? '';
    if (mime.startsWith('image/')) return true;
    return /\.(png|jpe?g|webp)$/i.test(document.original_name);
};

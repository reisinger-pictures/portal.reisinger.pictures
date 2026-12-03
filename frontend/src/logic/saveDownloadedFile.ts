/**
 * Save an authenticated API download under the server-provided filename.
 * Side effect by design — called only from user-event handlers. The object
 * URL is revoked in `finally` so no URL leaks on a failed click.
 */
export function saveDownloadedFile(blob: Blob, filename: string | null, fallbackFilename: string): void {
    const objectUrl = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename ?? fallbackFilename;
        document.body.append(link);
        link.click();
        link.remove();
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

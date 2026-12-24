const PREVIEW_URL_REVOKE_DELAY_MS = 60_000;

/**
 * RE-16: die Vorschau in einem neuen Tab öffnen. Das Fenster wurde vor dem
 * Request geöffnet, damit der Popup-Blocker den Nutzer-Klick sieht; war er
 * blockiert (`null`), übernimmt ein `_blank`-Anker. Die Object-URL wird erst
 * verzögert freigegeben, damit der bereits geöffnete Tab das PDF laden kann,
 * statt ihn mit sofortigem Revoke auf eine tote URL zu zeigen.
 *
 * Geteilt zwischen der manuellen Dokumentvorschau und der
 * Management-Vertragsvorschau — beide sind reine Lesevorgänge ohne DB-Seiteneffekte.
 */
export function openPdfPreview(blob: Blob, previewWindow: Window | null): void {
    const url = URL.createObjectURL(blob);
    if (previewWindow !== null) {
        previewWindow.location.href = url;
    } else {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    }
    window.setTimeout(() => {
        if (typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
        }
    }, PREVIEW_URL_REVOKE_DELAY_MS);
}

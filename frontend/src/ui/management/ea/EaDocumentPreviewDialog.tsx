import { useId } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { eaDocumentPreviewUrl } from '../../../logic/useEa';
import { isImageDocument, type PreviewableDocument } from './eaDocumentPreview';
import EaDialogHeader from './EaDialogHeader';

interface EaDocumentPreviewDialogProps {
    document: PreviewableDocument;
    onClose: () => void;
}

/**
 * #104/#214: one same-origin preview for both the document tab and the asset
 * table. The authenticated endpoint is embedded in an img/iframe — no
 * `window.open`, no new trust boundary, nothing cached by the browser. The
 * download link in the document row stays the only way to store the file.
 */
export default function EaDocumentPreviewDialog({document, onClose}: EaDocumentPreviewDialogProps) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const name = document.original_name;
    const previewUrl = eaDocumentPreviewUrl(document.id);
    const image = isImageDocument(document);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-document-preview-dialog"
                 className="flex max-h-dvh w-full max-w-4xl flex-col gap-3 overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId={titleId}
                    headingLevel="h3"
                    title={<Trans>Vorschau: {name}</Trans>}
                    onClose={onClose}
                />
                {image ? (
                    <img
                        src={previewUrl}
                        alt={t`Belegvorschau ${name}`}
                        className="max-h-128 w-full rounded-box border border-base-300 object-contain"
                    />
                ) : (
                    <iframe
                        src={previewUrl}
                        title={t`Vorschau ${name}`}
                        className="h-128 w-full rounded-box border border-base-300"
                    />
                )}
                <p className="text-sm opacity-70">
                    <Trans>Die Vorschau wird direkt vom Portal geladen und nicht im Browser gespeichert. Zum Aufbewahren verwenden Sie „Öffnen“.</Trans>
                </p>
            </div>
        </div>
    );
}

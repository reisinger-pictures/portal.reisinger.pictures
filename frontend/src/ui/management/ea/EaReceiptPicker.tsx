import {useState, type ReactNode} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import DocumentDropZone from '../components/DocumentDropZone';
import {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES} from '../../../logic/eaUpload';
import {selectedFileRejection} from '../../../logic/useDocumentDrop';

/** The picker, the drop zone and the preview accept the same three file types (#399/R3). */
const EA_RECEIPT_ACCEPT = EA_DOCUMENT_ACCEPT;

interface Props {
    file: File | null;
    /** Object URL owned by the caller; it is revoked when the file changes. */
    previewUrl: string;
    inputId: string;
    dropTestId: string;
    onSelect: (file: File | null) => void;
    hint: ReactNode;
    previewTestId?: string;
    className?: string;
}

const isPdfFile = (file: File): boolean =>
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

/**
 * #298: the receipt selection shared by the create/edit dialogs. The native
 * picker stays the keyboard-accessible equivalent of the drop zone; a chosen
 * file is shown as a local preview before anything is uploaded.
 */
export default function EaReceiptPicker({
    file, previewUrl, inputId, dropTestId, onSelect, hint,
    previewTestId = 'ea-receipt-preview', className = '',
}: Props) {
    const [sizeError, setSizeError] = useState<string | null>(null);
    const fileName = file?.name ?? '';
    const select = (file: File | null) => {
        // #298/#399-R7: der native Picker darf weder die Accept-Liste noch die
        // 10-MiB-Grenze des Drops umgehen — dieselbe deutsche Meldung inline.
        if (file !== null) {
            const rejection = selectedFileRejection(file, {
                accept: EA_DOCUMENT_ACCEPT,
                maxBytes: EA_DOCUMENT_MAX_BYTES,
                rejectMessage: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
            });
            if (rejection !== null) {
                setSizeError(rejection);
                return;
            }
        }
        setSizeError(null);
        onSelect(file);
    };

    return (
        <div className={className}>
            <div className="flex flex-wrap items-center gap-2">
                <input
                    id={inputId}
                    type="file"
                    accept={EA_DOCUMENT_ACCEPT.join(',')}
                    className="peer sr-only"
                    onChange={(event) => select(event.target.files?.[0] ?? null)}
                />
                <label htmlFor={inputId}
                       className="btn btn-outline btn-sm cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                    <Trans>Beleg auswählen</Trans>
                </label>
                {file !== null && (
                    <>
                        <span className="text-xs opacity-70" aria-live="polite">{fileName}</span>
                        <button type="button" className="btn btn-ghost btn-xs" onClick={() => onSelect(null)}>
                            <Trans>Auswahl entfernen</Trans>
                        </button>
                    </>
                )}
            </div>
            {file !== null && (
                <div className="mt-2" data-testid={previewTestId}>
                    {isPdfFile(file) ? (
                        <iframe src={previewUrl} title={t`Vorschau ${fileName}`}
                                className="h-48 w-full rounded-box border border-base-300"/>
                    ) : (
                        <img src={previewUrl} alt={t`Vorschau ${fileName}`}
                             className="max-h-48 w-full rounded-box border border-base-300 object-contain"/>
                    )}
                </div>
            )}
            <DocumentDropZone
                testId={dropTestId}
                accept={EA_RECEIPT_ACCEPT}
                onFile={select}
                maxBytes={EA_DOCUMENT_MAX_BYTES}
                rejectMessage={t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`}
                hint={hint}
                className="mt-2 w-full"
            />
            {sizeError && (
                <p className="alert alert-error mt-2 text-xs" role="alert">{sizeError}</p>
            )}
        </div>
    );
}

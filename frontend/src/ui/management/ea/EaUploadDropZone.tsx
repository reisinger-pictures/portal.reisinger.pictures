import {useState} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import DocumentDropZone from '../components/DocumentDropZone';
import {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES} from '../../../logic/eaUpload';

interface Props {
    onFile: (file: File) => void;
    disabled?: boolean;
}

/**
 * #290/#297: drag & drop for the same three types the native picker accepts.
 * The file is only handed to the intake router; nothing is written here.
 * The drag logic itself now lives in the shared `DocumentDropZone`.
 *
 * BV-01: the intake is one file at a time — a multi-file drop names every
 * ignored file inline instead of discarding it silently.
 */
export default function EaUploadDropZone({onFile, disabled = false}: Props) {
    const [ignoredNames, setIgnoredNames] = useState<string[]>([]);
    const ignoredNamesText = ignoredNames.join(', ');

    return (
        <div className="space-y-2">
            <DocumentDropZone
                testId="ea-upload-dropzone"
                accept={EA_DOCUMENT_ACCEPT}
                onFile={(file) => {
                    setIgnoredNames([]);
                    onFile(file);
                }}
                onIgnoredFiles={(ignored) => setIgnoredNames(ignored.map((file) => file.name))}
                disabled={disabled}
                maxBytes={EA_DOCUMENT_MAX_BYTES}
                rejectMessage={t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`}
                hint={<Trans>PDF, PNG oder JPEG — die Datei wird zuerst geprüft, es wird nichts gebucht.</Trans>}
            />
            {ignoredNames.length > 0 && (
                <p className="alert alert-info text-sm" role="alert" data-testid="ea-upload-ignored-files">
                    <span>
                        <Trans>Nicht verarbeitet: {ignoredNamesText}. Es wird jeweils nur eine Datei übernommen — bitte legen Sie Dateien einzeln ab.</Trans>
                    </span>
                </p>
            )}
        </div>
    );
}

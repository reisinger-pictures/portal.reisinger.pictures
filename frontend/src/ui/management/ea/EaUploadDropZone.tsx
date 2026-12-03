import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import DocumentDropZone from '../components/DocumentDropZone';
import {EA_DOCUMENT_MAX_BYTES} from '../../../logic/useEaDocumentIntake';

interface Props {
    onFile: (file: File) => void;
    disabled?: boolean;
}

/**
 * #290/#297: drag & drop for the same three types the native picker accepts.
 * The file is only handed to the intake router; nothing is written here.
 * The drag logic itself now lives in the shared `DocumentDropZone`.
 */
export default function EaUploadDropZone({onFile, disabled = false}: Props) {
    return (
        <DocumentDropZone
            testId="ea-upload-dropzone"
            accept={['application/pdf', '.pdf', 'image/png', '.png', 'image/jpeg', '.jpg', '.jpeg']}
            onFile={onFile}
            disabled={disabled}
            maxBytes={EA_DOCUMENT_MAX_BYTES}
            rejectMessage={t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`}
            hint={<Trans>PDF, PNG oder JPEG — die Datei wird zuerst geprüft, es wird nichts gebucht.</Trans>}
        />
    );
}

import {useState, type DragEvent} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {isAcceptedIntakeFile} from '../../../logic/useEaDocumentIntake';
import {useUI} from '../../components/UIContext';

interface Props {
    onFile: (file: File) => void;
    disabled?: boolean;
}

/**
 * #290: drag & drop for the same three types the native picker accepts.
 * The file is only handed to the intake router; nothing is written here.
 */
export default function EaUploadDropZone({onFile, disabled = false}: Props) {
    const {showToast} = useUI();
    const [isDragging, setIsDragging] = useState(false);

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        if (!disabled) setIsDragging(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setIsDragging(false);
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setIsDragging(false);
        if (disabled) return;

        const file = event.dataTransfer.files?.[0];
        if (!file) return;
        if (!isAcceptedIntakeFile(file)) {
            showToast('error', t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`);
            return;
        }
        onFile(file);
    };

    return (
        <div
            data-testid="ea-upload-dropzone"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            aria-label={t`Datei hierher ziehen`}
            className={`rounded-box border border-dashed p-3 text-sm ${isDragging ? 'border-primary bg-base-200' : 'border-base-300'}`}
        >
            <p className="font-medium"><Trans>Datei hierher ziehen</Trans></p>
            <p className="opacity-70">
                <Trans>PDF, PNG oder JPEG — die Datei wird zuerst geprüft, es wird nichts gebucht.</Trans>
            </p>
        </div>
    );
}

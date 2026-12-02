import type {ReactNode} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {useDocumentDrop} from '../../../logic/useDocumentDrop';

interface Props {
    /** MIME types and/or extensions accepted by the matching native picker. */
    accept: readonly string[];
    onFile: (file: File) => void;
    testId: string;
    hint?: ReactNode;
    rejectMessage?: string;
    maxBytes?: number;
    disabled?: boolean;
    className?: string;
}

/**
 * #297: the shared, optional second way to start a document upload. It never
 * replaces the labelled native input next to it, so keyboard and picker use
 * stay available. Drag state and validation live in `useDocumentDrop`.
 */
export default function DocumentDropZone({
    accept,
    onFile,
    testId,
    hint,
    rejectMessage,
    maxBytes,
    disabled = false,
    className = '',
}: Props) {
    const {isDragging, handleDragOver, handleDragLeave, handleDrop} = useDocumentDrop({
        accept,
        onFile,
        maxBytes,
        disabled,
        rejectMessage,
    });

    return (
        <div
            data-testid={testId}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            aria-label={t`Datei hierher ziehen`}
            className={`rounded-box border border-dashed p-2 text-sm ${isDragging ? 'border-primary bg-base-200' : 'border-base-300'} ${className}`}
        >
            <p className="font-medium"><Trans>Datei hierher ziehen</Trans></p>
            {hint !== undefined && <p className="opacity-70">{hint}</p>}
        </div>
    );
}

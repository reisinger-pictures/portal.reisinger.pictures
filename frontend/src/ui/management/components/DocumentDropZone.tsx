import type {ReactNode} from 'react';
import {Trans} from '@lingui/react/macro';
import {useDocumentDrop} from '../../../logic/useDocumentDrop';

interface Props {
    /** MIME types and/or extensions accepted by the matching native picker. */
    accept: readonly string[];
    /** Single-file surfaces: the one taken file (files 2..n are reported, see below). */
    onFile?: (file: File) => void;
    /** Multi-file surfaces: every dropped file, processed sequentially by the caller. */
    onFiles?: (files: File[]) => void;
    testId: string;
    hint?: ReactNode;
    rejectMessage?: string;
    maxBytes?: number;
    disabled?: boolean;
    className?: string;
    /** BV-01: durable inline notice for dropped files beyond the first (single-file surfaces). */
    onIgnoredFiles?: (ignored: File[]) => void;
}

/**
 * #297: the shared, optional second way to start a document upload. It never
 * replaces the labelled native input next to it, so keyboard and picker use
 * stay available. Drag state and validation live in `useDocumentDrop`.
 */
export default function DocumentDropZone({
    accept,
    onFile,
    onFiles,
    testId,
    hint,
    rejectMessage,
    maxBytes,
    disabled = false,
    className = '',
    onIgnoredFiles,
}: Props) {
    const {isDragging, handleDragOver, handleDragLeave, handleDrop} = useDocumentDrop({
        accept,
        onFile,
        onFiles,
        maxBytes,
        disabled,
        rejectMessage,
        onIgnoredFiles,
    });

    return (
        // BE-18/SB-22/BV-17: die Zone ist eine reine Drag-Alternative zum
        // sichtbaren Picker-Button daneben (#400) — als `note` gekennzeichnet,
        // ohne vorgetäuschte Bedienelement-Semantik.
        <div
            role="note"
            data-testid={testId}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`rounded-box border border-dashed p-2 text-sm ${isDragging ? 'border-primary bg-base-200' : 'border-base-300'} ${className}`}
        >
            <p className="font-medium"><Trans>Datei hierher ziehen</Trans></p>
            {hint !== undefined && <p className="opacity-70">{hint}</p>}
        </div>
    );
}

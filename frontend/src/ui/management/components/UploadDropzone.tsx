import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from 'react';
import { apiUpload } from '../../../api';
import { useUI } from '../../components/UIContext';
import { selectedFileRejection, uploadFilesSequentially, type SequentialUploadResult } from '../../../logic/useDocumentDrop';

/** Server `mimes:jpeg,jpg|max:20480` — the picker/drop pre-check mirrors it (#399/R7). */
const GALLERY_IMAGE_ACCEPT = ['image/jpeg', '.jpg', '.jpeg'];
const GALLERY_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

interface Props {
    galleryId: string;
    onUploadComplete: () => void;
}

interface GalleryUploadResult {
    file: File;
    fileName: string;
    ok: boolean;
    error: string | null;
}

export default function UploadDropzone({ galleryId, onUploadComplete }: Props) {
    const [uploading, setUploading] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [replaceExisting, setReplaceExisting] = useState(false);
    // GA-01: every file of a batch gets its own visible result, so a failure
    // is attributable to its file instead of hiding in a summary toast.
    const [results, setResults] = useState<GalleryUploadResult[]>([]);
    // GA-02: settled uploads of the running batch, for the counter display.
    const [progress, setProgress] = useState<{done: number; total: number} | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const { showToast } = useUI();

    const handleWebUpload = async (files: readonly File[]) => {
        if (files.length === 0 || uploading) return;
        // #399/R7: same guard for picker and drop — invalid files never reach
        // the request; the German rejection is shown once for the selection
        // and reported per file in the result list.
        const rejectedByFile = new Map<File, string>();
        const acceptedFiles: File[] = [];
        let rejectionMessage: string | null = null;
        for (const file of files) {
            const rejection = selectedFileRejection(file, {
                accept: GALLERY_IMAGE_ACCEPT,
                maxBytes: GALLERY_IMAGE_MAX_BYTES,
                rejectMessage: t`Bitte laden Sie eine gültige Datei hoch.`,
            });
            if (rejection !== null) {
                rejectionMessage ??= rejection;
                rejectedByFile.set(file, rejection);
            } else {
                acceptedFiles.push(file);
            }
        }
        if (rejectionMessage !== null) {
            showToast('error', rejectionMessage);
        }

        setUploading(true);
        // GA-02: the cancel button aborts this controller; the signal both
        // stops the in-flight request and marks every not-yet-started file
        // as aborted in the result list instead of dropping it silently.
        const controller = new AbortController();
        abortRef.current = controller;
        setProgress({done: 0, total: acceptedFiles.length});
        let uploadResults: SequentialUploadResult<{success?: boolean}>[];
        try {
            // Sequential (owner decision 2026-12-10): one upload after another,
            // continuing on error, via the shared helper.
            uploadResults = await uploadFilesSequentially(acceptedFiles, async (file) => {
                const formData = new FormData();
                formData.append('gallery_id', galleryId);
                formData.append('lr_uuid', 'web-' + Math.random().toString(36).substring(2, 15));
                formData.append('replace', replaceExisting ? '1' : '0');
                formData.append('file', file);
                // handleApiError throws for 4xx/5xx and the global callback only
                // covers status 0, so the failure must be surfaced here.
                return apiUpload<{ success?: boolean }>('/api/management/upload', formData, {signal: controller.signal});
            }, {
                signal: controller.signal,
                onProgress: (done, total) => setProgress({done, total}),
            });
        } finally {
            setUploading(false);
            setProgress(null);
            abortRef.current = null;
        }

        const uploadByFile = new Map(uploadResults.map((result) => [result.file, result]));
        const allResults: GalleryUploadResult[] = files.map((file) => {
            const rejection = rejectedByFile.get(file);
            if (rejection !== undefined) return {file, fileName: file.name, ok: false, error: rejection};
            const result = uploadByFile.get(file);
            return result?.ok === true
                ? {file, fileName: file.name, ok: true, error: null}
                : {file, fileName: file.name, ok: false, error: result?.ok === false ? result.error : null};
        });
        setResults(allResults);

        const successCount = allResults.filter((result) => result.ok).length;
        const failureCount = allResults.length - successCount;
        const uploadFailures = uploadResults.filter((result) => !result.ok);
        const lastErrorMessage = uploadFailures.length > 0 ? uploadFailures[uploadFailures.length - 1].error : null;
        if (successCount > 0) {
            showToast('success', t`${successCount} Bild(er) hochgeladen`);
            onUploadComplete();
        }
        if (uploadFailures.length > 0) {
            showToast('error', lastErrorMessage ?? t`${failureCount} Bild(er) konnten nicht hochgeladen werden.`);
        }
    };

    const gallerySuccessCount = results.filter((result) => result.ok).length;
    const galleryFailureCount = results.length - gallerySuccessCount;
    const failedFiles = results.filter((result) => !result.ok).map((result) => result.file);
    const progressCurrent = progress !== null && progress.total > 0 ? Math.min(progress.done + 1, progress.total) : 0;
    const progressDone = progress?.done ?? 0;
    const progressTotal = progress?.total ?? 0;

    return (
        <div className="mb-8">
            <div
                onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    void handleWebUpload(Array.from(e.dataTransfer.files ?? []));
                }}
                className={`p-6 md:p-10 border-2 border-dashed rounded-box flex flex-col items-center justify-center text-center transition-colors ${isDragging ? 'border-primary bg-primary/10' : 'border-base-content/30 bg-base-200'}`}
            >
                <span className="iconify mdi--cloud-upload text-5xl mb-3 text-primary"></span>
                {/* GA-04/#400: der Picker-Button ist der primäre Einstieg (auf
                    Touch-Geräten der einzige); Ziehen ist der sekundäre Hinweis,
                    auf kleinen Bildschirmen ohne Ziehbarkeit ausgeblendet. */}
                <h3 className="font-bold text-xl mb-1"><Trans>Bilder hochladen</Trans></h3>
                <p className="text-sm opacity-70 mb-6 hidden md:block"><Trans>oder Bilder hierher ziehen</Trans></p>

                <input
                    ref={fileInputRef}
                    id="gallery-photo-upload"
                    aria-label={t`Dateien auswählen`}
                    tabIndex={-1}
                    type="file"
                    multiple
                    accept={GALLERY_IMAGE_ACCEPT.join(',')}
                    onChange={(e) => {
                        const chosen = Array.from(e.target.files ?? []);
                        // Reset so the same file can be chosen again afterwards.
                        e.target.value = '';
                        void handleWebUpload(chosen);
                    }}
                    disabled={uploading}
                    className="sr-only"

                />
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    className="btn btn-primary min-h-11 cursor-pointer focus-visible:ring-2 focus-visible:ring-primary"
                >
                    <Trans>Dateien auswählen</Trans>
                </button>
                {uploading && (
                    <div className="mt-4 flex flex-col items-center gap-3" role="status">
                        <div className="text-primary font-bold">
                            {progress !== null && progress.total > 1
                                ? t`Bild ${progressCurrent} von ${progressTotal} wird hochgeladen (${progressDone} von ${progressTotal} fertig)`
                                : <Trans>Lade hoch... Bitte warten.</Trans>}
                        </div>
                        <button
                            type="button"
                            className="btn btn-outline btn-error min-h-11"
                            onClick={() => abortRef.current?.abort()}
                        >
                            <Trans>Upload abbrechen</Trans>
                        </button>
                    </div>
                )}
            </div>
            {results.length > 0 && (
                <div className="mt-3">
                    <ul className="space-y-1 text-sm" data-testid="gallery-upload-results">
                        {results.map((result, index) => (
                            <li key={`${result.fileName}-${index}`} data-testid={`gallery-upload-result-${index}`}>
                                {result.ok
                                    ? <span>„{result.fileName}“ <Trans>hochgeladen</Trans></span>
                                    : <span className="text-error-strong">„{result.fileName}“: {result.error}</span>}
                            </li>
                        ))}
                    </ul>
                    {(results.length > 1 || results.some((result) => !result.ok)) && (
                        <p className="mt-2 text-sm" role="status" data-testid="gallery-upload-summary">
                            <Trans>{gallerySuccessCount} Bild(er) hochgeladen, {galleryFailureCount} fehlgeschlagen.</Trans>
                        </p>
                    )}
                    {failedFiles.length > 0 && !uploading && (
                        <button
                            type="button"
                            className="btn btn-outline btn-primary min-h-11 mt-2"
                            onClick={() => void handleWebUpload(failedFiles)}
                        >
                            <Trans>Fehlgeschlagene erneut versuchen</Trans>
                        </button>
                    )}
                </div>
            )}
            <div className="mt-3 flex justify-center">
                <label className="cursor-pointer label flex items-center gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                    <input type="checkbox" checked={replaceExisting} onChange={e => setReplaceExisting(e.target.checked)} className="checkbox checkbox-primary shrink-0" />
                    <span className="label-text opacity-80"><Trans>Bilder mit gleichem Dateinamen überschreiben</Trans></span>
                </label>
            </div>
        </div>
    );
}

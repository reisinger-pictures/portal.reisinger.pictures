import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_IMAGE_MIME_TYPES,
    IDENTITY_DOCUMENT_MAX_BYTES,
} from '../logic/identityDocumentRules';
import {
    identityRejectionMessage,
    identityRejectionReason,
    uploadIdentityDocument,
    type VerifiedIdentityDocument,
} from '../logic/contractIdentityUpload';
import {
    buildIdentityDocumentPreview,
    classifyIdentityDocument,
    revokePdfPreviewUrl,
    type IdentityDocumentPreview,
} from '../logic/identityDocumentPreview';
import { prepareIdentityDocumentFile } from '../logic/identityDocumentCompression';

function formatFileSizeMb(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

interface ContractIdentityUploadProps {
    personalToken: string;
    /**
     * The verified document, or `null` as soon as the parent may no longer rely
     * on one: a new file, an oversized file, a rejected upload. The sign button
     * must not stay enabled on a verification this component just dropped.
     */
    onVerified: (document: VerifiedIdentityDocument | null) => void;
}

export default function ContractIdentityUpload({ personalToken, onVerified }: ContractIdentityUploadProps) {
    const [file, setFile] = useState<File | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [compressedNotice, setCompressedNotice] = useState('');
    const [verified, setVerified] = useState<VerifiedIdentityDocument | null>(null);
    const [preview, setPreview] = useState<IdentityDocumentPreview | null>(null);
    const selectionRef = useRef(0);
    const compressionRef = useRef<AbortController | null>(null);

    // The sign view can unmount while a PDF frame is still open; the cleanup
    // also runs when a newer selection replaces the preview.
    useEffect(() => () => revokePdfPreviewUrl(preview?.objectUrl ?? null), [preview?.objectUrl]);
    // Stop an in-flight browser compression when the view goes away.
    useEffect(() => () => compressionRef.current?.abort(), []);

    const handleFileChange = async (file: File | null) => {
        const selection = ++selectionRef.current;
        compressionRef.current?.abort();
        const controller = new AbortController();
        compressionRef.current = controller;
        setFile(file);
        setVerified(null);
        onVerified(null);
        setError('');
        setCompressedNotice('');
        setPreview(null);
        if (file === null) return;

        if (classifyIdentityDocument(file.type, file.name).kind === 'unknown') {
            setError(t`Dieses Dateiformat wird nicht unterstützt. Bitte lade ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch.`);
            return;
        }

        // Oversized images are downscaled in the browser; PDFs and failed
        // compressions keep the original file and hit the VT-14 size error.
        const prepared = await prepareIdentityDocumentFile(file, IDENTITY_DOCUMENT_MAX_BYTES, {signal: controller.signal});
        // Keep the controller alive until the preview read finishes so a newer
        // selection or unmount can abort both the compression and the preview.
        const release = (): void => {
            if (compressionRef.current === controller) compressionRef.current = null;
        };
        // A newer selection or unmount wins; never let an older compression or
        // FileReader result replace it.
        if (selection !== selectionRef.current || controller.signal.aborted) return;

        const selected = prepared.file;
        setFile(selected);
        if (prepared.compressed) {
            const before = formatFileSizeMb(prepared.originalBytes);
            const after = formatFileSizeMb(selected.size);
            setCompressedNotice(t`Das Bild wurde für den Upload verkleinert (${before} → ${after}).`);
        }

        // VT-14: reject files that are still oversized before building a
        // preview or calling the API. The file stays selected (name + size
        // visible) so the signer can correct or replace it instead of starting over.
        if (selected.size > IDENTITY_DOCUMENT_MAX_BYTES) {
            release();
            setError(t`Die Ausweisdatei darf höchstens 10 MB groß sein. Bitte wähle eine kleinere Datei.`);
            return;
        }

        const next = await buildIdentityDocumentPreview({
            blob: selected,
            filename: selected.name,
            source: 'local',
            mime: selected.type,
            signal: controller.signal,
        });
        release();
        if (selection === selectionRef.current && !controller.signal.aborted) setPreview(next);
    };

    const handleUpload = async () => {
        if (file === null || busy) return;

        if (file.size > IDENTITY_DOCUMENT_MAX_BYTES) {
            setVerified(null);
            onVerified(null);
            setError(t`Die Ausweisdatei darf höchstens 10 MB groß sein. Bitte wähle eine kleinere Datei.`);
            return;
        }

        setBusy(true);
        setError('');
        try {
            const result = await uploadIdentityDocument(personalToken, file);
            setVerified(result.document);
            setCompressedNotice('');
            onVerified(result.document);
        } catch (err: unknown) {
            setVerified(null);
            onVerified(null);
            setCompressedNotice('');
            // VT-14: keep the selected file and its preview after a failed
            // check so the signer can correct the photo instead of re-selecting.
            const fallback = err instanceof Error ? err.message : t`Das Ausweisdokument konnte nicht geprüft werden.`;
            setError(identityRejectionMessage(identityRejectionReason(err), fallback));
        } finally {
            setBusy(false);
        }
    };

    const fileSizeLabel = formatFileSizeMb(file?.size ?? 0);
    const fileTooLarge = file !== null && file.size > IDENTITY_DOCUMENT_MAX_BYTES;
    const fileTypeUnsupported = file !== null && classifyIdentityDocument(file.type, file.name).kind === 'unknown';
    const fileInvalid = fileTooLarge || fileTypeUnsupported;

    return (
        <section className="card bg-base-100 shadow-xl" data-testid="identity-upload">
            <div className="card-body">
                <h2 className="text-xl font-bold mb-4 text-primary"><Trans>Ausweisdokument prüfen</Trans></h2>

                <div className="alert alert-warning mb-4" role="status">
                    <span className="iconify mdi--alert-circle text-xl"></span>
                    <span><Trans>Die automatische Prüfung ersetzt keine manuelle Kontrolle durch das Studio.</Trans></span>
                </div>
                <p className="text-sm opacity-70 mb-4" data-testid="identity-photo-guidance">
                    <Trans>Auf dem Handy kannst du den Ausweis fotografieren oder eine Datei wählen. Fotografiere ihn vollständig, gerade und ohne Schatten oder Blendung – am besten vor hellem Hintergrund.</Trans>
                </p>

                <div className="form-control">
                    <label className="label" htmlFor="contract-identity-document">
                        <span className="label-text"><Trans>Ausweisdokument (PNG, JPEG, WebP oder PDF, maximal 10 MB)</Trans></span>
                    </label>
                    <input
                        id="contract-identity-document"
                        type="file"
                        required
                        accept={IDENTITY_DOCUMENT_ACCEPT.join(',')}
                        className="peer sr-only"
                        onChange={event => {
                            void handleFileChange(event.target.files?.[0] ?? null);
                        }}
                    />
                    <label
                        htmlFor="contract-identity-document"
                        className="btn btn-outline w-full cursor-pointer mt-1 min-h-11 peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
                    >
                        <Trans>Datei auswählen</Trans>
                    </label>
                    <input
                        id="contract-identity-document-camera"
                        type="file"
                        accept={IDENTITY_DOCUMENT_IMAGE_MIME_TYPES.join(',')}
                        capture="environment"
                        className="peer sr-only"
                        aria-label={t`Mit Kamera fotografieren`}
                        onChange={event => {
                            void handleFileChange(event.target.files?.[0] ?? null);
                        }}
                    />
                    <label
                        htmlFor="contract-identity-document-camera"
                        className="btn btn-outline w-full cursor-pointer mt-2 min-h-11 peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
                    >
                        <Trans>Mit Kamera fotografieren</Trans>
                    </label>
                    <span className="text-sm opacity-70 mt-1" aria-live="polite">
                        {file ? file.name : <Trans>Keine Datei ausgewählt</Trans>}
                    </span>
                    {compressedNotice && (
                        <p className="text-sm text-base-content mt-1" role="status" data-testid="identity-compressed">
                            {compressedNotice}
                        </p>
                    )}
                    {file !== null && !fileInvalid && (
                        <p className="text-sm text-success mt-1" role="status" data-testid="identity-file-ready">
                            <Trans>Datei bereit zur Prüfung ({fileSizeLabel}, höchstens 10 MB).</Trans>
                        </p>
                    )}
                    {preview && (
                        <div className="mt-3" data-testid="contract-identity-preview">
                            {preview.kind === 'image' ? (
                                <img
                                    src={preview.src}
                                    alt={t`Vorschau des Ausweisdokuments`}
                                    className="max-h-64 w-full rounded-box border border-base-300 object-contain"
                                    data-testid="contract-identity-preview-image"
                                    onError={() => setPreview(null)}
                                />
                            ) : (
                                <iframe
                                    src={preview.src}
                                    title={t`Vorschau des Ausweisdokuments`}
                                    className="h-64 w-full rounded-box border border-base-300"
                                    data-testid="contract-identity-preview-frame"
                                />
                            )}
                            <p className="text-sm opacity-70 mt-1">{preview.filename}</p>
                            <a
                                href={preview.src}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="contract-identity-open-preview"
                                className="link link-primary inline-flex items-center min-h-11 mt-1"
                            >
                                {preview.kind === 'pdf' ? <Trans>PDF öffnen</Trans> : <Trans>Bild in voller Größe öffnen</Trans>}
                            </a>
                        </div>
                    )}
                </div>

                {error && (
                    <div className="alert alert-error mt-4" role="alert" data-testid="identity-rejection">
                        <span>{error}</span>
                    </div>
                )}

                {verified && (
                    <div className="alert alert-success mt-4" role="status" data-testid="identity-verified">
                        <span className="iconify mdi--check-circle text-xl"></span>
                        <div>
                            <p className="font-bold"><Trans>Ausweisdokument geprüft.</Trans></p>
                            {verified.name_matches && <p><Trans>✓ Name stimmt mit dem Unterzeichner überein.</Trans></p>}
                            {verified.birthdate_valid && <p><Trans>✓ Geburtsdatum erkannt.</Trans></p>}
                            {verified.age_ok && <p><Trans>✓ Alter geprüft.</Trans></p>}
                        </div>
                    </div>
                )}

                <div className="mt-4">
                    <button
                        type="button"
                        onClick={handleUpload}
                        disabled={file === null || busy || verified !== null || fileInvalid}
                        className="btn btn-primary min-h-11"
                    >
                        {busy ? <><span className="loading loading-spinner" aria-hidden="true"></span><span className="sr-only"><Trans>Wird geprüft…</Trans></span></> : <Trans>Ausweis prüfen</Trans>}
                    </button>
                    {verified && <p className="mt-2 text-sm text-success"><Trans>Du kannst jetzt unterschreiben.</Trans></p>}
                </div>
            </div>
        </section>
    );
}

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Customer, downloadCustomerIdentityDocument, uploadCustomerIdentityDocument } from '../../../api';
import AutocompleteInput from '../../components/AutocompleteInput';
import ModalDialogShell from '../../components/ModalDialogShell';
import { LocationResult } from '../../../logic/useLocations';
import {
    buildIdentityDocumentPreview,
    identityDocumentFilename,
    revokePdfPreviewUrl,
    type IdentityDocumentPreview,
} from '../../../logic/identityDocumentPreview';
import { saveDownloadedFile } from '../../../logic/saveDownloadedFile';
import {
    IDENTITY_DOCUMENT_ACCEPT,
    IDENTITY_DOCUMENT_MAX_BYTES,
} from '../../../logic/identityDocumentRules';
import { selectedFileRejection } from '../../../logic/useDocumentDrop';
import { formatGermanDate, isValidIsoDate, parseGermanDate } from './germanDateInput';

const createCustomerSchema = () => z.object({
    name: z.string().min(1, t`Name oder Ansprechpartner ist erforderlich`),
    company: z.string().optional(),
    email: z.string().email(t`Ungültige E-Mail-Adresse`).or(z.literal('')),
    // Invalid German text is kept in the field so this message can reject it;
    // a successfully submitted value is always ISO.
    birthdate: z.string().refine(
        value => value === '' || isValidIsoDate(value),
        t`Bitte ein gültiges Geburtsdatum im Format TT.MM.JJJJ eingeben.`
    ).refine(
        // KV-15: mirror the server rule (before:today, at least 16 years ago)
        // locally so an implausible date fails at the field, not after submit.
        value => {
            if (value === '' || !isValidIsoDate(value)) return true;
            const birth = new Date(`${value}T00:00:00`);
            const now = new Date();
            if (birth >= now) return false;
            const sixteenYearsAgo = new Date(now.getFullYear() - 16, now.getMonth(), now.getDate());
            return birth <= sixteenYearsAgo;
        },
        t`Das Geburtsdatum muss in der Vergangenheit liegen und die Person muss mindestens 16 Jahre alt sein.`
    ).optional(),
    street: z.string().optional(),
    zip: z.string().optional(),
    city: z.string().optional(),
    country: z.string().optional(),
    uid: z.string().optional()
});

type CustomerFormValues = z.infer<ReturnType<typeof createCustomerSchema>>;

interface Props {
    isOpen: boolean;
    onClose: () => void;
    editingCustomer?: Customer | null;
    onSave: (data: Partial<Customer>) => Promise<void>;
    /** Refresh the list after the encrypted document was uploaded (#351). */
    onIdentityDocumentUploaded?: () => void;
}

// Renamed on destructuring, see TextSnippetModal: the record is `customer`, and
// the shell's delete button follows `onDelete` (D-20), which this dialog does
// not pass.
export default function CustomerModal({ isOpen, onClose, editingCustomer: customer, onSave, onIdentityDocumentUploaded }: Props) {
    "use no memo";
    // `useId` is still the source for every field id, for one concrete reason:
    // the regression test asserts that all nine controls carry *distinct* ids
    // and that the two adjacent location comboboxes resolve their listbox and
    // active option through ids derived from their own input id. A single base
    // id keeps those relationships in one namespace, instead of four unrelated
    // ones. The dialog title used to be `${formId}-title` so the hand-rolled
    // `aria-labelledby` could point at it; ModalShell owns that wiring now.
    const formId = useId();
    const nameInputId = `${formId}-name`;
    const companyInputId = `${formId}-company`;
    const emailInputId = `${formId}-email`;
    const birthdateInputId = `${formId}-birthdate`;
    const uidInputId = `${formId}-uid`;
    const streetInputId = `${formId}-street`;
    const zipInputId = `${formId}-zip`;
    const cityInputId = `${formId}-city`;
    const countryInputId = `${formId}-country`;
    const identityInputId = `${formId}-identity-document`;
    const locationGroupLabelId = `${formId}-location-group-label`;
    const customerSchema = createCustomerSchema();
    const { register, handleSubmit, reset, setValue, control, formState: { errors, isSubmitting, isDirty } } = useForm<CustomerFormValues>({
        resolver: zodResolver(customerSchema)
    });

    useEffect(() => {
        if (isOpen) {
            reset({
                name: customer?.name || '',
                company: customer?.company || '',
                email: customer?.email || '',
                birthdate: customer?.birthdate || '',
                street: customer?.street || '',
                zip: customer?.zip || '',
                city: customer?.city || '',
                country: customer?.country || '',
                uid: customer?.uid || ''
            });
        }
    }, [isOpen, customer, reset]);

    // The form keeps ISO; the visible text is derived from that same value, so
    // a reset on reopen cannot leave a cancelled edit behind in the DOM.
    const handleBirthdateChange = (raw: string) => {
        const parsed = parseGermanDate(raw);
        setValue('birthdate', parsed.value, { shouldDirty: true, shouldValidate: true });
    };

    const [uploadedIdentityDocument, setUploadedIdentityDocument] = useState(false);
    const [identityUploading, setIdentityUploading] = useState(false);
    const [identityError, setIdentityError] = useState<string | null>(null);
    const [identitySuccess, setIdentitySuccess] = useState<string | null>(null);
    const [preview, setPreview] = useState<IdentityDocumentPreview | null>(null);
    // KV-02: a selected replacement file waits for explicit confirmation
    // before it is uploaded; the stored document stays untouched meanwhile.
    const [pendingIdentityFile, setPendingIdentityFile] = useState<File | null>(null);
    const [previewBusy, setPreviewBusy] = useState(false);
    const [previewError, setPreviewError] = useState<string | null>(null);
    const hasIdentityDocument = uploadedIdentityDocument || customer?.has_identity_document === true;
    const pendingIdentityFilename = pendingIdentityFile?.name ?? '';

    // Reading a preview is async, so a later selection can be made while an
    // earlier one is still pending. A generation counter invalidates those
    // stale completions: only the newest selection may show a preview or start
    // an upload (#354).
    const identitySelectionRef = useRef(0);

    const clearPreview = () => {
        setPreview(null);
        setPendingIdentityFile(null);
        setPreviewError(null);
    };

    // The effect owns the PDF object URL's lifetime: its cleanup runs when the
    // preview is replaced, closed or the dialog unmounts. Images use `data:`
    // URLs and have nothing to revoke.
    useEffect(() => () => revokePdfPreviewUrl(preview?.objectUrl ?? null), [preview?.objectUrl]);

    const birthdateValue = useWatch({ control, name: 'birthdate' }) ?? '';
    const watchZip = useWatch({ control, name: 'zip' });
    const watchCity = useWatch({ control, name: 'city' });
    const watchCountry = useWatch({ control, name: 'country' });

    const handleIdentityUpload = async (file: File) => {
        if (!customer) return;
        const hadDocumentBefore = hasIdentityDocument;
        setIdentityUploading(true);
        setIdentityError(null);
        setIdentitySuccess(null);
        try {
            const updated = await uploadCustomerIdentityDocument(customer.id, file);
            setUploadedIdentityDocument(updated.has_identity_document === true);
            // KV-13: a persistent success line next to the badge change, so
            // the result survives after the badge colour alone is read.
            setIdentitySuccess(hadDocumentBefore ? t`Ausweisdokument ersetzt` : t`Ausweisdokument gespeichert`);
            onIdentityDocumentUploaded?.();
        } catch (e: unknown) {
            setIdentityError(e instanceof Error ? e.message : t`Fehler beim Hochladen des Ausweisdokuments`);
        } finally {
            setIdentityUploading(false);
        }
    };

    const handleIdentityFile = async (file: File) => {
        const selection = ++identitySelectionRef.current;
        clearPreview();
        setIdentitySuccess(null);
        // #399/R7: accept + 10-MiB pre-check before preview/upload; the German
        // rejection shows inline at the identity field, server stays authoritative.
        const rejection = selectedFileRejection(file, {
            accept: IDENTITY_DOCUMENT_ACCEPT,
            maxBytes: IDENTITY_DOCUMENT_MAX_BYTES,
            rejectMessage: t`Bitte laden Sie ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch, das höchstens 10 MB groß ist.`,
        });
        if (rejection !== null) {
            setIdentityError(rejection);
            return;
        }
        setIdentityError(null);
        const localPreview = await buildIdentityDocumentPreview({
            blob: file,
            filename: file.name,
            source: 'local',
            mime: file.type,
        });
        if (selection !== identitySelectionRef.current) {
            // A newer selection superseded this one. Its PDF object URL never
            // reached the state effect, so release it here instead; images use
            // data URLs and have nothing to revoke.
            revokePdfPreviewUrl(localPreview?.objectUrl ?? null);
            return;
        }
        setPreview(localPreview);
        if (hasIdentityDocument) {
            // KV-02: replacing a stored document needs an explicit
            // confirmation first — selecting a file alone must not overwrite
            // the only hinterlegtes Dokument. The pending file is uploaded
            // only via confirmIdentityReplacement below.
            setPendingIdentityFile(file);
            return;
        }
        await handleIdentityUpload(file);
    };

    const confirmIdentityReplacement = async () => {
        const file = pendingIdentityFile;
        if (!file) return;
        setPendingIdentityFile(null);
        await handleIdentityUpload(file);
    };

    const cancelIdentityReplacement = () => {
        clearPreview();
        setIdentityError(null);
    };

    const openStoredPreview = async () => {
        if (!customer) return;
        setPreviewBusy(true);
        setPreviewError(null);
        try {
            const downloaded = await downloadCustomerIdentityDocument(customer.id, false);
            const next = await buildIdentityDocumentPreview({
                blob: downloaded.blob,
                filename: downloaded.filename ?? '',
                source: 'stored',
            });
            if (next === null) throw new Error(t`Die Vorschau konnte nicht angezeigt werden.`);
            setPreview(next);
        } catch (error: unknown) {
            setPreviewError(error instanceof Error ? error.message : t`Die Vorschau konnte nicht geladen werden.`);
        } finally {
            setPreviewBusy(false);
        }
    };

    const downloadStored = async () => {
        if (!customer) return;
        setPreviewBusy(true);
        setPreviewError(null);
        try {
            const downloaded = await downloadCustomerIdentityDocument(customer.id, true);
            saveDownloadedFile(downloaded.blob, downloaded.filename, identityDocumentFilename(''));
        } catch (error: unknown) {
            setPreviewError(error instanceof Error ? error.message : t`Das Ausweisdokument konnte nicht heruntergeladen werden.`);
        } finally {
            setPreviewBusy(false);
        }
    };

    // A closing dialog forgets the local upload override, so the next customer
    // always starts from its own persisted presence flag (#351).
    const handleClose = () => {
        setUploadedIdentityDocument(false);
        setIdentityError(null);
        clearPreview();
        onClose();
    };

    const onSubmit = async (data: CustomerFormValues) => {
        try {
            await onSave(data);
            handleClose();
        } catch {
            // The parent reports the API error; keep the entered values and modal open.
            return;
        }
    };

    if (!isOpen) return null;

    return (
        <ModalDialogShell
            title={customer ? 'Kunde bearbeiten' : 'Neuen Kunden anlegen'}
            icon="mdi--account-details"
            onClose={handleClose}
            isDirty={isDirty}
            // No delete action for an existing customer, so no `onDelete` and
            // the shell renders no delete button. The edit session is
            // `customer`, an unrelated value. See TextSnippetModal.
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            className="z-50"
            // The dialog is `max-w-2xl` today, and it has to stay that width.
            // `maxWidth="2xl"` would render the same class on the same element —
            // both land in the box's class list — so this stays on `boxClassName`,
            // where it has been since before the migration, and the rendered
            // markup is unchanged by either spelling.
            boxClassName="max-w-2xl"
            // KV-06: nine fields plus the identity section (with preview) can
            // exceed a short viewport; bound the box and scroll only the body
            // so the footer stays reachable.
            scrollableBody
        >
                <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="form-control">
                            <label className="label" htmlFor={nameInputId}><span className="label-text font-bold"><Trans>Name / Ansprechpartner</Trans></span></label>
                            <input id={nameInputId} type="text" required {...register('name')} aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? `${nameInputId}-error` : undefined} className={`input input-bordered ${errors.name ? 'input-error' : ''}`} />
                            {errors.name && <span id={`${nameInputId}-error`} role="alert" className="text-error text-xs mt-1">{errors.name.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor={companyInputId}><span className="label-text font-bold">Firma</span></label>
                            <input id={companyInputId} type="text" {...register('company')} className="input input-bordered" />
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor={emailInputId}><span className="label-text font-bold"><Trans>E-Mail Adresse</Trans></span></label>
                            <input id={emailInputId} type="email" {...register('email')} aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? `${emailInputId}-error` : undefined} className={`input input-bordered ${errors.email ? 'input-error' : ''}`} />
                            {errors.email && <span id={`${emailInputId}-error`} role="alert" className="text-error text-xs mt-1">{errors.email.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor={birthdateInputId}><span className="label-text font-bold"><Trans>Geburtsdatum</Trans></span></label>
                            <input
                                id={birthdateInputId}
                                name="birthdate"
                                type="text"
                                inputMode="numeric"
                                autoComplete="bday"
                                value={formatGermanDate(birthdateValue)}
                                onChange={event => handleBirthdateChange(event.target.value)}
                                placeholder={t`TT.MM.JJJJ`}
                                aria-invalid={errors.birthdate ? true : undefined}
                                aria-describedby={errors.birthdate ? `${birthdateInputId}-error` : undefined}
                                className={`input input-bordered ${errors.birthdate ? 'input-error' : ''}`}
                            />
                            {errors.birthdate && <span id={`${birthdateInputId}-error`} role="alert" className="text-error text-xs mt-1">{errors.birthdate.message}</span>}
                        </div>
                        <div className="form-control">
                            <label className="label" htmlFor={uidInputId}><span className="label-text font-bold"><Trans>U-ID (Umsatzsteuer-ID)</Trans></span></label>
                            <input id={uidInputId} type="text" {...register('uid')} className="input input-bordered" />
                        </div>
                        <div className="form-control md:col-span-2">
                            <label className="label" htmlFor={streetInputId}><span className="label-text font-bold"><Trans>Straße & Hausnummer</Trans></span></label>
                            <input id={streetInputId} type="text" {...register('street')} className="input input-bordered" />
                        </div>
                        <div
                            className="form-control md:col-span-2"
                            role="group"
                            aria-labelledby={locationGroupLabelId}
                        >
                            <div className="label">
                                <span id={locationGroupLabelId} className="label-text font-bold"><Trans>PLZ & Stadt</Trans></span>
                            </div>
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                <div className="sm:col-span-1">
                                    <AutocompleteInput<LocationResult>
                                        id={zipInputId}
                                        ariaLabel={t`PLZ`}
                                        value={watchZip || ''}
                                        onChange={val => setValue('zip', val)}
                                        endpoint="/api/search/locations?type=city&q="
                                        mapResponse={(data) => data.map(loc => ({ id: loc.id, title: loc.postal_code || '', subtitle: loc.name, raw: loc }))}
                                        onSelect={(loc) => {
                                            setValue('city', loc.name);
                                            setValue('zip', loc.postal_code || watchZip || '');
                                            setValue('country', loc.country || watchCountry || '');
                                        }}
                                        placeholder={t`PLZ`}
                                    />
                                </div>
                                <div className="sm:col-span-2">
                                    <AutocompleteInput<LocationResult>
                                        id={cityInputId}
                                        ariaLabel={t`Stadt`}
                                        value={watchCity || ''}
                                        onChange={val => setValue('city', val)}
                                        endpoint="/api/search/locations?type=city&q="
                                        mapResponse={(data) => data.map(loc => ({ id: loc.id, title: loc.name, subtitle: loc.postal_code ? loc.postal_code : '', raw: loc }))}
                                        onSelect={(loc) => {
                                            setValue('city', loc.name);
                                            setValue('zip', loc.postal_code || watchZip || '');
                                            setValue('country', loc.country || watchCountry || '');
                                        }}
                                        placeholder={t`Stadt`}
                                    />
                                </div>
                            </div>
                        </div>
                        <div className="form-control md:col-span-2">
                            <AutocompleteInput<LocationResult>
                                id={countryInputId}
                                label={t`Land`}
                                value={watchCountry || ''}
                                onChange={(val) => setValue('country', val)}
                                endpoint="/api/search/locations?type=country&q="
                                mapResponse={(data) => data.map(loc => ({ id: loc.id, title: loc.name, subtitle: loc.iso_country || '', raw: loc }))}
                                onSelect={(loc) => setValue('country', loc.name)}
                            />
                        </div>
                    </div>
                    {/* KV-12: in create mode the identity section does not exist
                        yet — say where it appears instead of letting admins
                        search for a missing upload. */}
                    {!customer && (
                        <p className="text-xs opacity-60" data-testid="customer-identity-create-hint">
                            <Trans>Das Ausweisdokument kann nach dem Anlegen im Bearbeiten-Dialog hinterlegt werden.</Trans>
                        </p>
                    )}
                    {customer && (
                        <div className="border-t border-base-300 pt-4" data-testid="customer-identity-document">
                            <p className="font-bold"><Trans>Ausweisdokument</Trans></p>
                            <p className="text-xs opacity-60 mt-1">
                                <Trans>Das Dokument wird verschlüsselt gespeichert und im Sign-Flow nur nach erneuter Prüfung gegen den Namen des Unterzeichners übernommen.</Trans>
                            </p>
                            <div className="mt-3 flex flex-wrap items-center gap-3">
                                <span className="badge badge-ghost gap-1">
                                    <span className={`iconify ${hasIdentityDocument ? 'mdi--check-circle text-success' : 'mdi--file-hidden text-base-content/50'}`}></span>
                                    {hasIdentityDocument ? <Trans>Ausweisdokument hinterlegt</Trans> : <Trans>Kein Ausweisdokument hinterlegt</Trans>}
                                </span>
                                {/* KV-01: the input stays a real, keyboard-focusable
                                    control (visually hidden via sr-only, never
                                    display:none) and the wrapping label shows the
                                    focus ring and a 44px tap target. */}
                                <label htmlFor={identityInputId} className={`btn btn-outline min-h-11 focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ${identityUploading ? 'btn-disabled' : ''}`}>
                                    {identityUploading ? <span className="loading loading-spinner loading-xs"></span> : <span className="iconify mdi--upload"></span>}
                                    {hasIdentityDocument ? <Trans>Ausweis ersetzen</Trans> : <Trans>Ausweis hochladen</Trans>}
                                    <input
                                        id={identityInputId}
                                        type="file"
                                        className="sr-only"
                                        accept={IDENTITY_DOCUMENT_ACCEPT.join(',')}
                                        disabled={identityUploading}
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            e.target.value = '';
                                            if (file) void handleIdentityFile(file);
                                        }}
                                    />
                                </label>
                            </div>
                            {/* KV-03: formats and the 10-MB cap are visible before
                                picking a file, not only in the rejection text. */}
                            <p className="text-xs opacity-60 mt-2" data-testid="customer-identity-format-hint">
                                <Trans>PNG, JPEG, WebP oder PDF, maximal 10 MB.</Trans>
                            </p>
                            {hasIdentityDocument && (
                                <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="customer-identity-actions">
                                    <button type="button" className="btn min-h-11 btn-outline" disabled={previewBusy} onClick={() => void openStoredPreview()}>
                                        <Trans>Ausweis ansehen</Trans>
                                    </button>
                                    <button type="button" className="btn min-h-11 btn-outline" data-testid="customer-identity-download" disabled={previewBusy} onClick={() => void downloadStored()}>
                                        <Trans>Herunterladen</Trans>
                                    </button>
                                </div>
                            )}
                            {preview && (
                                <div className="mt-3 rounded-box border border-base-300 p-3" data-testid="customer-identity-preview">
                                    {preview.kind === 'image' ? (
                                        <img
                                            src={preview.src}
                                            alt={t`Vorschau des Ausweisdokuments`}
                                            className="max-h-80 w-full object-contain"
                                            data-testid="customer-identity-preview-image"
                                            onError={() => {
                                                clearPreview();
                                                setPreviewError(t`Die Vorschau konnte nicht angezeigt werden.`);
                                            }}
                                        />
                                    ) : (
                                        <iframe
                                            src={preview.src}
                                            title={t`Vorschau des Ausweisdokuments`}
                                            className="h-80 w-full"
                                            data-testid="customer-identity-preview-frame"
                                        />
                                    )}
                                    <div className="mt-2 flex flex-wrap items-center gap-2">
                                        <span className="text-xs opacity-60">{preview.filename}</span>
                                        <button type="button" className="btn btn-ghost min-h-11" onClick={clearPreview}>
                                            <Trans>Vorschau schließen</Trans>
                                        </button>
                                    </div>
                                    {pendingIdentityFile && preview.source === 'local' && (
                                        <div className="mt-3 border-t border-base-300 pt-3" data-testid="customer-identity-replace-confirm" role="group" aria-label={t`Ausweisdokument ersetzen`}>
                                            <p className="text-sm">
                                                <Trans>Das bisherige Ausweisdokument wird durch <strong>{pendingIdentityFilename}</strong> ersetzt und geht dabei verloren.</Trans>
                                            </p>
                                            <div className="mt-2 flex flex-wrap items-center gap-2">
                                                <button type="button" className="btn btn-primary min-h-11" disabled={identityUploading} onClick={() => void confirmIdentityReplacement()}>
                                                    <Trans>Ausweis ersetzen</Trans>
                                                </button>
                                                <button type="button" className="btn btn-outline min-h-11" disabled={identityUploading} onClick={cancelIdentityReplacement}>
                                                    <Trans>Abbrechen</Trans>
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                            {previewError && <p className="text-error text-xs mt-2" role="alert">{previewError}</p>}
                            {identityError && <p className="text-error text-xs mt-2" role="alert">{identityError}</p>}
                            {identitySuccess && <p className="text-success text-xs mt-2" role="status">{identitySuccess}</p>}
                        </div>
                    )}
                </div>
        </ModalDialogShell>
    );
}

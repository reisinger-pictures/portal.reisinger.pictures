import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Controller, useFieldArray, useForm, useWatch, type Control, type FieldErrors, type FieldPath, type FieldValues, type UseFormGetValues, type UseFormRegister, type UseFormSetValue } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import GuestLayout from './components/GuestLayout';
import ErrorMessage from './components/ErrorMessage';
import DocumentDropZone from './management/components/DocumentDropZone';
import { selectedFileRejection } from '../logic/useDocumentDrop';
import { IDENTITY_DOCUMENT_ACCEPT, IDENTITY_DOCUMENT_MAX_BYTES } from '../logic/identityDocumentRules';
import { useModelRegistration } from '../logic/useModelRegistration';
import { calcAge } from '../logic/utils';
import {
    AGE_PROOF_KEY,
    MAX_PERSONS_PER_REGISTRATION,
    MAX_PHOTOS_PER_PERSON,
    createRegistrationSchema,
    groupWillingnessByLevel,
    isAgeProofRequired,
    isContactChannelAvailable,
    isQuestionVisible,
    isScaleQuestion,
    isWillingnessQuestion,
    makePersonAnswers,
    makeRegistrationValues,
    modelWillingnessLabel,
    personQuestions,
    questionOptionLabel,
    renderedErrorPaths,
    resolveServerErrorPath,
    scaleOptionLabel,
    sections,
    willingnessBadgeClass,
    willingnessRangeClass,
    type AnswersRecord,
    type ModelRegistrationCheck,
    type ModelRegistrationSubmitResult,
    type PersonPhotoUpload,
    type PhotoVisibility,
    type RegistrationQuestion,
    type RegistrationFormValues,
    type VisibilityContext,
} from '../logic/modelRegistration';

/** #297: mirrors the native `accept` attributes and the backend's 10 MB cap. */
const PHOTO_ACCEPT = ['image/jpeg', '.jpg', '.jpeg', 'image/png', '.png', 'image/webp', '.webp'];

/**
 * A 422 from the backend carries Laravel's `{errors: {key: [msg]}}` payload.
 * `ApiError` is an interface (not a class), so detect it structurally.
 */
function extractValidationErrors(error: unknown): Record<string, string[]> | null {
    if (!(error instanceof Error)) return null;
    const candidate = error as { status?: unknown; info?: unknown };
    if (candidate.status !== 422) return null;
    if (!candidate.info || typeof candidate.info !== 'object') return null;
    const errors = (candidate.info as { errors?: unknown }).errors;
    if (!errors || typeof errors !== 'object') return null;
    return errors as Record<string, string[]>;
}

/**
 * HTTP status of an API error, if any. `ApiError` is an interface, so read the
 * property structurally.
 */
function extractStatus(error: unknown): number | null {
    if (!(error instanceof Error)) return null;
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
}

/**
 * Fatal submit statuses terminate the invite link just like a failed `check`
 * (unknown / expired / already redeemed / lost race). These must surface as the
 * error page, never as an inline form error, because the form can no longer be
 * submitted.
 */
const FATAL_SUBMIT_STATUSES: readonly number[] = [404, 409, 410];

function isFatalSubmitError(error: unknown): boolean {
    const status = extractStatus(error);
    return status !== null && FATAL_SUBMIT_STATUSES.includes(status);
}

function errorMessage(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback;
}

/** MD-08: German expiry label for the guest token header. */
function formatExpiry(value: string | null | undefined): string | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fieldError(errors: FieldErrors<RegistrationFormValues>, path: string): string | undefined {
    const parts = path.split('.');
    let current: unknown = errors;
    for (const part of parts) {
        if (typeof current !== 'object' || current === null) return undefined;
        current = (current as Record<string, unknown>)[part];
    }
    if (current && typeof current === 'object' && 'message' in current) {
        const message = (current as { message?: unknown }).message;
        return typeof message === 'string' ? message : undefined;
    }
    return undefined;
}

/** Route → link label; unknown routes fall back to a generic label (§2.9). */
function legalLinkLabel(url: string): string {
    if (url.startsWith('/privacy')) return t`Datenschutzerklärung`;
    if (url.startsWith('/license-terms')) return t`AGB & Lizenzbedingungen`;
    if (url.startsWith('/widerruf')) return t`Widerrufsbelehrung`;
    if (url.startsWith('/impressum')) return t`Impressum`;
    return t`Mehr erfahren`;
}

interface QuestionFieldProps<TFieldValues extends FieldValues> {
    question: RegistrationQuestion;
    name: FieldPath<TFieldValues>;
    idPrefix: string;
    error?: string;
    register: UseFormRegister<TFieldValues>;
    /** Required for scale (slider) questions; optional for plain fields. */
    control?: Control<TFieldValues>;
    answers?: AnswersRecord;
    /** Live age hint rendered next to the birthdate input. */
    ageHint?: string | null;
    /** Called after a text/tel/email field changed (contact-channel sync). */
    onAnswerChange?: (key: string, value: string) => void;
}

/**
 * Generic catalogue question renderer. Shared by the public registration form
 * and the profile-access edit form (both RHF-based).
 */
export function QuestionField<TFieldValues extends FieldValues>({
    question,
    name,
    idPrefix,
    error,
    register,
    control,
    answers,
    ageHint,
    onAnswerChange,
}: QuestionFieldProps<TFieldValues>) {
    const id = `${idPrefix}-${question.key}`;
    // MD-05: field errors are programmatically linked to their control.
    const errorId = `${id}-error`;
    const errorLinkProps = error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
    const inputClass = `input input-bordered w-full ${error ? 'input-error' : ''}`;

    // Scale questions (willingness / experience) render as sliders, not selects.
    if (question.type === 'select' && isScaleQuestion(question) && control) {
        const options = question.options ?? [];
        const firstOption = options[0] ?? '';
        const isWillingness = isWillingnessQuestion(question);
        return (
            <div className="form-control" data-testid={`scale-${question.key}`}>
                <Controller
                    control={control}
                    name={name}
                    render={({ field }) => {
                        const value = typeof field.value === 'string' && options.includes(field.value) ? field.value : firstOption;
                        const index = Math.max(0, options.indexOf(value));
                        const stepLabel = scaleOptionLabel(question, value);
                        return (
                            <>
                                {/* Row 1: heading + current value (slider on its own full-width row). */}
                                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                                    <span className="label-text font-bold min-w-0 break-words">{question.label}</span>
                                    <span
                                        className={`badge shrink-0 h-auto whitespace-normal ${isWillingness ? willingnessBadgeClass(value) : 'badge-outline'}`}
                                        data-testid={`scale-value-${question.key}`}
                                    >
                                        {stepLabel}
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    id={id}
                                    min={0}
                                    max={options.length - 1}
                                    step={1}
                                    value={index}
                                    aria-label={question.label}
                                    aria-valuetext={stepLabel}
                                    {...errorLinkProps}
                                    className={`range w-full mt-1 ${isWillingness ? willingnessRangeClass(value) : 'text-base-content'}`}
                                    onChange={event => field.onChange(options[Number(event.target.value)] ?? firstOption)}
                                    onBlur={field.onBlur}
                                />
                                <div className="flex justify-between gap-2 text-xs opacity-60 mt-1">
                                    {options.map(option => <span key={option} className="min-w-0 truncate">{scaleOptionLabel(question, option)}</span>)}
                                </div>
                            </>
                        );
                    }}
                />
                {question.description && <span className="label-text-alt opacity-70 mt-1">{question.description}</span>}
                {error && <span id={errorId} className="text-error text-xs mt-1">{error}</span>}
            </div>
        );
    }

    if (question.type === 'checkbox') {
        // Render a single legal link (prefer `url`, else the first `urls` entry).
        const href = question.url ?? question.urls?.[0];
        const text = question.description ?? question.label;
        return (
            <div className="form-control">
                <label className="label cursor-pointer justify-start gap-3 min-h-11 rounded-box p-3 hover:bg-base-300/50" htmlFor={id}>
                    <input
                        id={id}
                        type="checkbox"
                        required={question.required}
                        className="checkbox checkbox-primary shrink-0"
                        {...errorLinkProps}
                        {...register(name)}
                    />
                    <span className="label-text min-w-0">
                        {text}
                        {href && (
                            <span>
                                {' '}
                                <a href={href} target="_blank" rel="noopener noreferrer" className="link link-primary">
                                    {legalLinkLabel(href)}
                                </a>
                            </span>
                        )}
                    </span>
                </label>
                {error && <span id={errorId} className="text-error text-xs mt-1">{error}</span>}
            </div>
        );
    }

    if (question.type === 'multiselect') {
        const allOptions = question.options ?? [];
        const options = question.key === 'preferred_contact' && answers
            ? allOptions.filter(option => isContactChannelAvailable(option, answers)
                || (Array.isArray(answers.preferred_contact) && answers.preferred_contact.includes(option)))
            : allOptions;
        return (
            <div className="form-control">
                <span className="label-text font-bold mb-1">{question.label}</span>
                <div role="group" aria-label={question.label} aria-describedby={error ? errorId : undefined} className="flex flex-wrap gap-3">
                    {options.map(option => (
                        <label key={option} className="label cursor-pointer justify-start gap-2 min-h-11 rounded-box border border-base-300 px-3 py-2">
                            <input type="checkbox" value={option} className="checkbox checkbox-primary" {...register(name)} />
                            <span className="label-text">{option}</span>
                        </label>
                    ))}
                </div>
                {question.description && <span className="label-text-alt opacity-70 mt-1">{question.description}</span>}
                {error && <span id={errorId} className="text-error text-xs mt-1">{error}</span>}
            </div>
        );
    }

    const label = (
        <label className="label" htmlFor={id}>
            <span className="label-text font-bold">{question.label}</span>
        </label>
    );

    let fieldControl: React.ReactNode;
    if (question.type === 'textarea') {
        fieldControl = <textarea id={id} rows={4} required={question.required} className={`textarea textarea-bordered w-full ${error ? 'textarea-error' : ''}`} {...errorLinkProps} {...register(name)} />;
    } else if (question.type === 'select') {
        fieldControl = (
            <select id={id} required={question.required} className={`select select-bordered w-full ${error ? 'select-error' : ''}`} {...errorLinkProps} {...register(name)}>
                <option value="">{t`Bitte wählen`}</option>
                {(question.options ?? []).map(option => (
                    <option key={option} value={option}>{questionOptionLabel(question, option)}</option>
                ))}
            </select>
        );
    } else {
        const onChange = onAnswerChange
            ? (event: React.ChangeEvent<HTMLInputElement>) => onAnswerChange(question.key, event.target.value)
            : undefined;
        fieldControl = (
            <div className="flex items-center gap-3">
                <input
                    id={id}
                    type={question.type}
                    required={question.required}
                    className={inputClass}
                    {...errorLinkProps}
                    {...register(name, onChange ? { onChange } : undefined)}
                />
                {question.key === 'birthdate' && ageHint && (
                    <span className="text-sm font-bold whitespace-nowrap" data-testid="birthdate-age">{ageHint}</span>
                )}
            </div>
        );
    }

    return (
        <div className="form-control">
            {label}
            {fieldControl}
            {question.description && <span className="label-text-alt opacity-70 mt-1">{question.description}</span>}
            {error && <span id={errorId} className="text-error text-xs mt-1">{error}</span>}
        </div>
    );
}

interface PersonPhotosFieldProps {
    photos: PersonPhotoUpload[];
    inputId: string;
    error?: string;
    onPhotosChange: (photos: PersonPhotoUpload[]) => void;
}

function isImageFile(file: File): boolean {
    return file.type.startsWith('image/');
}

/** jsdom (tests) lacks `URL.createObjectURL`; degrade to no preview. */
function createPreviewUrl(file: File): string | undefined {
    if (!isImageFile(file) || typeof URL.createObjectURL !== 'function') return undefined;
    return URL.createObjectURL(file);
}

function revokePreviewUrl(url: string | null | undefined): void {
    if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

function PersonPhotosField({ photos, inputId, error, onPhotosChange }: PersonPhotosFieldProps) {
    const remaining = MAX_PHOTOS_PER_PERSON - photos.length;
    // MD-01: files beyond the per-person cap must never disappear silently —
    // the notice names how many were taken and which files were skipped.
    const [skippedNotice, setSkippedNotice] = useState<{ acceptedCount: number; skippedNames: string[] } | null>(null);
    // MD-02: the native picker (the mobile-primary path) runs the same
    // type/size guard as the drop zone; rejections stay visible inline at
    // the field instead of surfacing as a bare file-422 only at submit.
    const [rejections, setRejections] = useState<{ fileName: string; message: string }[]>([]);

    const addPhotos = (files: File[]) => {
        if (files.length === 0) return;
        const rejected: { fileName: string; message: string }[] = [];
        const valid: File[] = [];
        for (const file of files) {
            const rejection = selectedFileRejection(file, {
                accept: PHOTO_ACCEPT,
                maxBytes: IDENTITY_DOCUMENT_MAX_BYTES,
                rejectMessage: t`Bitte laden Sie eine JPG-, PNG- oder WebP-Datei hoch. iPhone-Fotos (HEIC/HEIF) werden nicht unterstützt — bitte in der Foto-App umwandeln.`,
            });
            if (rejection !== null) {
                rejected.push({ fileName: file.name, message: rejection });
            } else {
                valid.push(file);
            }
        }
        setRejections(rejected);
        if (valid.length === 0) {
            setSkippedNotice(null);
            return;
        }
        const accepted = valid.slice(0, Math.max(0, remaining));
        const skipped = valid.slice(accepted.length);
        setSkippedNotice(skipped.length > 0
            ? { acceptedCount: accepted.length, skippedNames: skipped.map(file => file.name) }
            : null);
        const additions: PersonPhotoUpload[] = accepted.map(file => ({
            id: crypto.randomUUID(),
            file,
            visibility: 'internal',
            // Internal photos cannot be the main image; no auto-primary.
            is_primary: false,
            previewUrl: createPreviewUrl(file),
        }));
        onPhotosChange([...photos, ...additions]);
    };

    const handleFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
        addPhotos(Array.from(event.target.files ?? []));
        event.target.value = '';
    };

    const setVisibility = (index: number, visibility: PhotoVisibility) => {
        onPhotosChange(photos.map((photo, i) => {
            if (i !== index) return photo;
            // Demoting the primary photo to internal clears the election.
            return { ...photo, visibility, is_primary: photo.is_primary && visibility === 'public' };
        }));
    };

    const setPrimary = (index: number) => {
        if (photos[index]?.visibility !== 'public') return;
        onPhotosChange(photos.map((photo, i) => ({ ...photo, is_primary: i === index })));
    };

    const removePhoto = (index: number) => {
        revokePreviewUrl(photos[index]?.previewUrl);
        onPhotosChange(photos.filter((_, i) => i !== index));
    };

    const movePhoto = (from: number, to: number) => {
        if (to < 0 || to >= photos.length || from === to) return;
        const next = [...photos];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        onPhotosChange(next);
    };

    const skippedAcceptedCount = skippedNotice?.acceptedCount ?? 0;
    const skippedNamesText = skippedNotice?.skippedNames.join(', ') ?? '';

    return (
        <div className="border-t border-base-300 pt-4" data-testid="model-photos">
            <div className="flex items-center justify-between gap-3">
                <label className="label-text font-bold" htmlFor={inputId}><Trans>Fotos</Trans></label>
                <span className="text-xs opacity-60">{photos.length} / {MAX_PHOTOS_PER_PERSON}</span>
            </div>
            <input
                id={inputId}
                type="file"
                multiple
                accept={PHOTO_ACCEPT.join(',')}
                disabled={remaining <= 0}
                className="file-input file-input-bordered w-full mt-2"
                onChange={handleFiles}
            />
            <span className="label-text-alt opacity-70 mt-1 block">
                <Trans>Maximal 5 Fotos pro Person. Bitte JPG, PNG oder WebP verwenden — iPhone-Fotos (HEIC/HEIF) ggf. in der Foto-App umwandeln. Standardmäßig sind Fotos intern und nur im Studio sichtbar; nur öffentliche Fotos dürfen vom Studio veröffentlicht und als Hauptbild verwendet werden.</Trans>
            </span>
            {rejections.length > 0 && (
                <div className="text-error text-xs mt-1" role="alert" data-testid="model-photos-rejected">
                    {rejections.map((rejection, rejectionIndex) => (
                        <p key={`${rejection.fileName}-${rejectionIndex}`}>„{rejection.fileName}“: {rejection.message}</p>
                    ))}
                </div>
            )}
            {error && <span className="text-error text-xs mt-1" data-testid="model-photos-error">{error}</span>}
            {skippedNotice && (
                <p className="text-warning text-xs mt-1" role="status" data-testid="model-photos-skipped">
                    {skippedAcceptedCount === 1
                        ? t`Nur 1 weiteres Foto übernommen — maximal ${MAX_PHOTOS_PER_PERSON} pro Person.`
                        : skippedAcceptedCount === 0
                            ? t`Keine weiteren Fotos übernommen — maximal ${MAX_PHOTOS_PER_PERSON} pro Person.`
                            : t`Nur ${skippedAcceptedCount} weitere Fotos übernommen — maximal ${MAX_PHOTOS_PER_PERSON} pro Person.`}
                    {' '}<Trans>Nicht übernommen:</Trans> {skippedNamesText}
                </p>
            )}
            <DocumentDropZone
                testId={`${inputId}-dropzone`}
                accept={PHOTO_ACCEPT}
                maxBytes={IDENTITY_DOCUMENT_MAX_BYTES}
                disabled={remaining <= 0}
                onFile={(file) => addPhotos([file])}
                rejectMessage={t`Bitte laden Sie eine JPG-, PNG- oder WebP-Datei hoch.`}
                hint={<Trans>JPG, PNG oder WebP, max. 10 MB pro Datei.</Trans>}
                className="mt-2"
            />
            <div className="flex flex-col gap-2 mt-2">
                {photos.map((photo, index) => {
                    const photoNumber = index + 1;
                    return (
                    <div
                        key={photo.id}
                        draggable
                        onDragStart={event => event.dataTransfer.setData('text/plain', String(index))}
                        onDragOver={event => event.preventDefault()}
                        onDrop={event => {
                            event.preventDefault();
                            movePhoto(Number(event.dataTransfer.getData('text/plain')), index);
                        }}
                        className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-box bg-base-200 p-2"
                        data-testid={`model-photo-row-${index}`}
                    >
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                            <span className="iconify mdi--drag-vertical opacity-40 cursor-grab hidden sm:inline" aria-hidden="true"></span>
                            {photo.previewUrl ? (
                                <img src={photo.previewUrl} alt={photo.file.name} className="h-10 w-10 rounded object-cover bg-base-300" />
                            ) : (
                                <span className="iconify mdi--file-pdf-box text-2xl text-error" aria-hidden="true"></span>
                            )}
                            <span className="text-sm truncate min-w-0">{photo.file.name}</span>
                        </div>
                        <div className="flex items-center gap-1">
                            <button type="button" className="btn btn-ghost min-h-11 min-w-11" aria-label={t`Foto ${photoNumber} nach oben`} disabled={index === 0} onClick={() => movePhoto(index, index - 1)}>
                                <span className="iconify mdi--arrow-up"></span>
                            </button>
                            <button type="button" className="btn btn-ghost min-h-11 min-w-11" aria-label={t`Foto ${photoNumber} nach unten`} disabled={index === photos.length - 1} onClick={() => movePhoto(index, index + 1)}>
                                <span className="iconify mdi--arrow-down"></span>
                            </button>
                        </div>
                        <label className="label cursor-pointer gap-2 min-h-11 items-center">
                            <input
                                type="radio"
                                name={`primary-photo-${inputId}`}
                                className="radio radio-primary"
                                checked={photo.is_primary}
                                disabled={photo.visibility !== 'public'}
                                aria-label={t`Foto ${photoNumber} als Hauptbild`}
                                onChange={() => setPrimary(index)}
                            />
                            <span className={`label-text text-xs ${photo.visibility !== 'public' ? 'opacity-40' : ''}`}><Trans>Hauptbild</Trans></span>
                        </label>
                        <select
                            className="select select-bordered min-h-11"
                            aria-label={t`Sichtbarkeit für Foto ${photoNumber}`}
                            value={photo.visibility}
                            onChange={event => setVisibility(index, event.target.value as PhotoVisibility)}
                        >
                            <option value="internal">{t`Intern`}</option>
                            <option value="public">{t`Öffentlich`}</option>
                        </select>
                        <button type="button" className="btn btn-ghost min-h-11 text-error" aria-label={t`Foto ${photoNumber} entfernen`} onClick={() => removePhoto(index)}>
                            <span className="iconify mdi--trash-can"></span>
                            <Trans>Entfernen</Trans>
                        </button>
                    </div>
                    );
                })}
            </div>
        </div>
    );
}

interface PersonBlockProps {
    index: number;
    catalog: ModelRegistrationCheck;
    control: Control<RegistrationFormValues>;
    register: UseFormRegister<RegistrationFormValues>;
    setValue: UseFormSetValue<RegistrationFormValues>;
    getValues: UseFormGetValues<RegistrationFormValues>;
    errors: FieldErrors<RegistrationFormValues>;
    answers: Record<string, unknown>;
    photos: PersonPhotoUpload[];
    isManager: boolean;
    personCount: number;
    canRemove: boolean;
    onRemove: () => void;
    onPhotosChange: (photos: PersonPhotoUpload[]) => void;
}

/** Channels that lose their selection when a carrier field is emptied. */
function channelsForCarrier(key: string): string[] {
    if (key === 'email') return ['E-Mail'];
    if (key === 'phone') return ['Telefon', 'WhatsApp'];
    if (key === 'instagram') return ['Instagram'];
    return [];
}

function PersonBlock({
    index,
    catalog,
    control,
    register,
    setValue,
    getValues,
    errors,
    answers,
    photos,
    isManager,
    personCount,
    canRemove,
    onRemove,
    onPhotosChange,
}: PersonBlockProps) {
    const visibility: VisibilityContext = { categories: catalog.categories, isManager, personCount };
    const ageProofQuestion = personQuestions(catalog).find(question => question.key === AGE_PROOF_KEY);
    const ageProofVisible = ageProofQuestion ? isQuestionVisible(ageProofQuestion, answers, visibility) : false;
    const ageProofRequired = isAgeProofRequired(ageProofQuestion, answers, visibility);
    const idPrefix = `person-${index}`;
    const managerId = `manager-${index}`;
    const contactPath = `persons.${index}.answers.preferred_contact` as FieldPath<RegistrationFormValues>;
    const [ageProofPreview, setAgeProofPreview] = useState<string | null>(null);
    // MD-02: the native age-proof picker runs the same guard as the drop
    // zone; a rejected file is reported inline here, not at submit as 422.
    const [ageProofFileError, setAgeProofFileError] = useState<string | null>(null);

    const handleAgeProofChange = (file: File | null, onFieldChange: (value: File | null) => void) => {
        if (file !== null) {
            const rejection = selectedFileRejection(file, {
                accept: IDENTITY_DOCUMENT_ACCEPT,
                maxBytes: IDENTITY_DOCUMENT_MAX_BYTES,
                rejectMessage: t`Bitte laden Sie eine JPG-, PNG-, WebP- oder PDF-Datei hoch. iPhone-Fotos (HEIC/HEIF) werden nicht unterstützt — bitte in der Foto-App umwandeln.`,
            });
            if (rejection !== null) {
                setAgeProofFileError(rejection);
                return;
            }
        }
        setAgeProofFileError(null);
        revokePreviewUrl(ageProofPreview);
        setAgeProofPreview(file ? createPreviewUrl(file) ?? null : null);
        onFieldChange(file);
    };

    const willingnessQuestions = personQuestions(catalog).filter(question =>
        isWillingnessQuestion(question) && isQuestionVisible(question, answers, visibility));
    const willingnessGroups = groupWillingnessByLevel(willingnessQuestions.map(question => ({
        level: typeof answers[question.key] === 'string' ? answers[question.key] as string : 'nein',
        label: question.label.replace(/^Bereitschaft:\s*/, ''),
    })));

    const birthdate = typeof answers.birthdate === 'string' ? answers.birthdate : '';
    let ageHint: string | null = null;
    if (birthdate) {
        const parsed = new Date(birthdate);
        if (!Number.isNaN(parsed.getTime())) ageHint = `${calcAge(parsed)} ${t`Jahre`}`;
    }

    const syncContactChannels = (carrierKey: string, nextValue: string) => {
        const affected = channelsForCarrier(carrierKey);
        if (affected.length === 0) return;
        const current = getValues(contactPath);
        if (!Array.isArray(current)) return;
        const filtered = current.filter(channel => !(nextValue.trim() === '' && affected.includes(String(channel))));
        if (filtered.length !== current.length) {
            setValue(contactPath, filtered as RegistrationFormValues['persons'][number]['answers'][string], { shouldDirty: true });
        }
    };

    return (
        <div role="group" aria-label={`Person ${index + 1}`} data-testid={`model-person-${index}`} className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="card-title text-xl">
                        <span className="iconify mdi--account text-primary"></span>
                        <Trans>Person</Trans> {index + 1}
                    </h3>
                    <div className="flex items-center gap-3">
                        {personCount > 1 && (
                            <label className="label cursor-pointer justify-start gap-2 min-h-11 items-center" htmlFor={managerId}>
                                <input id={managerId} type="radio" value={index} className="radio radio-primary" {...register('manager_index', { valueAsNumber: true })} />
                                <span className="label-text"><Trans>Managerperson</Trans></span>
                            </label>
                        )}
                        {canRemove && (
                            <button type="button" className="btn btn-ghost min-h-11 text-error" onClick={onRemove}>
                                <span className="iconify mdi--trash-can"></span>
                                <Trans>Entfernen</Trans>
                            </button>
                        )}
                    </div>
                </div>

                {sections(catalog).map(section => {
                    const visibleQuestions = section.questions.filter(question =>
                        question.scope === 'person' &&
                        question.key !== AGE_PROOF_KEY &&
                        question.type !== 'file' &&
                        isQuestionVisible(question, answers, visibility),
                    );
                    if (visibleQuestions.length === 0) return null;

                    const grid = (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                            {visibleQuestions.map(question => (
                                <div key={question.key} className={question.type === 'textarea' ? 'md:col-span-2' : ''}>
                                    <QuestionField
                                        question={question}
                                        name={`persons.${index}.answers.${question.key}` as FieldPath<RegistrationFormValues>}
                                        idPrefix={idPrefix}
                                        error={fieldError(errors, `persons.${index}.answers.${question.key}`)}
                                        register={register}
                                        control={control}
                                        answers={answers}
                                        ageHint={ageHint}
                                        onAnswerChange={syncContactChannels}
                                    />
                                </div>
                            ))}
                        </div>
                    );

                    // "Aussehen & Maße" is collapsed by default (§2.5). MD-05:
                    // a validation error inside the collapsed section opens it,
                    // so the field stays reachable instead of failing invisibly.
                    if (section.key === 'aussehen') {
                        const sectionHasError = visibleQuestions.some(question =>
                            fieldError(errors, `persons.${index}.answers.${question.key}`) !== undefined,
                        );
                        return (
                            <details key={section.key} open={sectionHasError || undefined} className="border-t border-base-300 pt-4">
                                <summary className="text-sm font-bold uppercase tracking-wide opacity-60 px-1 cursor-pointer">
                                    {section.label}
                                </summary>
                                {grid}
                            </details>
                        );
                    }

                    return (
                        <fieldset key={section.key} className="border-t border-base-300 pt-4">
                            <legend className="text-sm font-bold uppercase tracking-wide opacity-60 px-1">{section.label}</legend>
                            {grid}
                        </fieldset>
                    );
                })}

                {willingnessGroups.length > 0 && (
                    <div className="border-t border-base-300 pt-4" data-testid="willingness-overview">
                        <span className="label-text font-bold"><Trans>Bereitschafts-Übersicht</Trans></span>
                        <div className="space-y-2 mt-2">
                            {willingnessGroups.map(group => (
                                <div key={group.level} className="flex flex-wrap items-center gap-2">
                                    <span className={`badge ${willingnessBadgeClass(group.level)}`}>
                                        {modelWillingnessLabel(group.level)}
                                    </span>
                                    {group.items.map(item => (
                                        <span key={item.label} className="badge badge-outline badge-sm">{item.label}</span>
                                    ))}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {ageProofQuestion && ageProofVisible && (
                    <fieldset className="border-t border-base-300 pt-4">
                        <legend className="text-sm font-bold uppercase tracking-wide opacity-60 px-1">{t`Altersnachweis`}</legend>
                        <Controller
                            control={control}
                            name={`persons.${index}.age_proof`}
                            render={({ field }) => (
                                <div className="form-control mt-3">
                                    <label className="label" htmlFor={`${idPrefix}-age-proof`}>
                                        <span className="label-text font-bold">{ageProofQuestion.label}</span>
                                    </label>
                                    <input
                                        id={`${idPrefix}-age-proof`}
                                        type="file"
                                        required={ageProofRequired}
                                        accept={IDENTITY_DOCUMENT_ACCEPT.join(',')}
                                        className={`file-input file-input-bordered w-full ${fieldError(errors, `persons.${index}.age_proof`) ? 'file-input-error' : ''}`}
                                        onChange={event => {
                                            handleAgeProofChange(event.target.files?.[0] ?? null, field.onChange);
                                            event.target.value = '';
                                        }}
                                    />
                                    {ageProofFileError && (
                                        <span className="text-error text-xs mt-1" role="alert" data-testid="model-age-proof-file-error">{ageProofFileError}</span>
                                    )}
                                    <DocumentDropZone
                                        testId={`${idPrefix}-age-proof-dropzone`}
                                        accept={IDENTITY_DOCUMENT_ACCEPT}
                                        maxBytes={IDENTITY_DOCUMENT_MAX_BYTES}
                                        onFile={(file) => handleAgeProofChange(file, field.onChange)}
                                        rejectMessage={t`Bitte laden Sie eine JPG-, PNG-, WebP- oder PDF-Datei hoch.`}
                                        hint={<Trans>JPG, PNG, WebP oder PDF, max. 10 MB.</Trans>}
                                        className="mt-2"
                                    />
                                    {field.value && (
                                        <span className="flex items-center gap-2 label-text-alt opacity-70 mt-1">
                                            {ageProofPreview
                                                ? <img src={ageProofPreview} alt={field.value.name} className="h-10 w-10 rounded object-cover bg-base-300" />
                                                : <span className="iconify mdi--file-pdf-box text-2xl text-error" aria-hidden="true"></span>}
                                            {field.value.name}
                                        </span>
                                    )}
                                    {ageProofQuestion.description && <span className="label-text-alt opacity-70 mt-1">{ageProofQuestion.description}</span>}
                                    {fieldError(errors, `persons.${index}.age_proof`) && (
                                        <span className="text-error text-xs mt-1">{fieldError(errors, `persons.${index}.age_proof`)}</span>
                                    )}
                                </div>
                            )}
                        />
                    </fieldset>
                )}

                <PersonPhotosField
                    photos={photos}
                    inputId={`${idPrefix}-photos`}
                    error={fieldError(errors, `persons.${index}.photos`)}
                    onPhotosChange={onPhotosChange}
                />

                <div className="border-t border-base-300 pt-4">
                    <label className="label cursor-pointer justify-start gap-3 min-h-11 rounded-box p-3 hover:bg-base-300/50" htmlFor={`${idPrefix}-create-account`}>
                        <input id={`${idPrefix}-create-account`} type="checkbox" className="checkbox checkbox-primary shrink-0" {...register(`persons.${index}.create_account`)} />
                        <span className="label-text"><Trans>Portal-Konto für diese Person anlegen</Trans></span>
                    </label>
                    <p className="text-xs opacity-60 mt-1">
                        <Trans>Nach dem Absenden wird für diese Person ein Portal-Konto angelegt beziehungsweise mit der angegebenen E-Mail-Adresse verknüpft. Die Zugangsdaten kommen per E-Mail mit einem Link, um das Konto zu aktivieren.</Trans>
                    </p>
                </div>
            </div>
        </div>
    );
}

interface RegistrationFormProps {
    catalog: ModelRegistrationCheck;
    submit: (values: RegistrationFormValues) => Promise<ModelRegistrationSubmitResult>;
    onSubmitted: (result: ModelRegistrationSubmitResult) => void;
    onFatalError: (message: string) => void;
}

/** MD-04: first leaf error path in RHF's nested error object (for setFocus). */
function firstErrorPath(value: unknown, path = ''): string | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string') return path === '' ? null : path;
    for (const [key, child] of Object.entries(record)) {
        const found = firstErrorPath(child, path === '' ? key : `${path}.${key}`);
        if (found) return found;
    }
    return null;
}

export function RegistrationForm({ catalog, submit, onSubmitted, onFatalError }: RegistrationFormProps) {
    const schema = createRegistrationSchema(catalog);
    const { control, register, handleSubmit, setError, setValue, getValues, setFocus, formState: { errors, isSubmitting, isDirty } } = useForm<RegistrationFormValues>({
        resolver: zodResolver(schema),
        defaultValues: makeRegistrationValues(catalog),
        mode: 'onSubmit',
    });
    const { fields, append, remove } = useFieldArray({ control, name: 'persons' });
    const [submitError, setSubmitError] = useState('');
    const submitErrorRef = useRef<HTMLDivElement | null>(null);

    // MD-04: a failed submit must be visible on a phone — move focus (and the
    // viewport) to the general error at the form start instead of silently
    // stopping the spinner at the bottom of a long form.
    useEffect(() => {
        if (!submitError) return;
        submitErrorRef.current?.focus();
        submitErrorRef.current?.scrollIntoView?.({ block: 'start' });
    }, [submitError]);

    // MD-04: warn before losing typed entries/photos on a reload/back nav
    // while the form is dirty (same pattern as the guarded dialogs).
    useEffect(() => {
        if (!isDirty) return;
        const handler = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [isDirty]);
    const watchedPersons = useWatch({ control, name: 'persons' });
    const managerIndex = useWatch({ control, name: 'manager_index' });

    const actSectionQuestions = sections(catalog).flatMap(section =>
        section.questions.filter(question => question.scope === 'act'),
    );
    const isMultiple = fields.length > 1;
    const canAddPerson = fields.length < MAX_PERSONS_PER_REGISTRATION;

    const addPerson = () => {
        if (!canAddPerson) return;
        append({ answers: makePersonAnswers(catalog), create_account: false, age_proof: null, photos: [] });
    };

    const handleRemovePerson = (index: number) => {
        remove(index);
        // Keep the manager pointer valid after the array shift. `remove` does not
        // touch manager_index, so clamp it into the new range.
        if (typeof managerIndex === 'number' && managerIndex >= index && managerIndex > 0) {
            setValue('manager_index', Math.max(0, managerIndex - 1));
        }
    };

    const selectMultiplePersons = () => {
        if (fields.length <= 1) addPerson();
    };

    const selectSinglePerson = () => {
        for (let i = fields.length - 1; i >= 1; i--) {
            remove(i);
        }
        setValue('manager_index', 0);
    };

    const onSubmit = async (values: RegistrationFormValues) => {
        setSubmitError('');
        try {
            const result = await submit(values);
            onSubmitted(result);
        } catch (error: unknown) {
            // 404/409/410 terminate the link: show the error page instead of
            // leaving a form that can never be submitted successfully.
            if (isFatalSubmitError(error)) {
                onFatalError(errorMessage(error, t`Diese Einladung ist ungültig oder abgelaufen.`));
                return;
            }

            const validationErrors = extractValidationErrors(error);
            if (validationErrors) {
                // Only the paths the form actually renders may carry an inline
                // error. Everything else (the file store's bare `file` key,
                // `manager_index`, `create_account`, unknown or hidden
                // question keys, act answers of a single-person act) has no
                // renderer, so its server text surfaces in the general error
                // area instead of disappearing unnoticed.
                const renderedPaths = renderedErrorPaths(catalog, values);
                const unmappedMessages: string[] = [];
                let inlineCount = 0;
                for (const [key, messages] of Object.entries(validationErrors)) {
                    const message = messages[0] ?? t`Ungültiger Wert.`;
                    const path = resolveServerErrorPath(key, renderedPaths);
                    if (path) {
                        inlineCount += 1;
                        setError(path as FieldPath<RegistrationFormValues>, { type: 'server', message });
                    } else {
                        unmappedMessages.push(message);
                    }
                }
                // The generic hint points at the marked fields, so it is kept
                // whenever at least one error was mapped inline — a mixed 422
                // shows both the hint and the unmapped server message.
                const parts: string[] = [...unmappedMessages];
                if (inlineCount > 0) parts.push(t`Bitte prüfe die markierten Felder.`);
                if (parts.length === 0) {
                    // A 422 with an empty or malformed `errors` object carries
                    // neither a mappable field nor a server message. Clearing
                    // the form without any feedback would look like a
                    // successful submit, so a generic hint keeps the failure
                    // visible.
                    parts.push(t`Bitte prüfe die markierten Felder.`);
                }
                setSubmitError(parts.join(' '));
                return;
            }
            setSubmitError(errorMessage(error, t`Fehler beim Absenden.`));
        }
    };

    // MD-04: focus the first invalid field so the error is reachable on mobile.
    const handleInvalid = (invalidErrors: FieldErrors<RegistrationFormValues>) => {
        const path = firstErrorPath(invalidErrors);
        if (path) setFocus(path as FieldPath<RegistrationFormValues>);
    };

    return (
        <form onSubmit={handleSubmit(onSubmit, handleInvalid)} className="grid grid-cols-1 gap-4" noValidate>
            {submitError && (
                <div ref={submitErrorRef} tabIndex={-1} data-testid="model-registration-general-error">
                    <ErrorMessage message={submitError} />
                </div>
            )}

            <div className="card bg-base-100 border border-primary/30 shadow-sm" data-testid="act-size-entry">
                <div className="card-body gap-3">
                    <h2 className="card-title text-lg">
                        <span className="iconify mdi--account-multiple text-primary"></span>
                        <Trans>Act-Umfang</Trans>
                    </h2>
                    <p className="text-sm opacity-70"><Trans>Gehört zu diesem Act eine Person oder mehrere?</Trans></p>
                    <div role="radiogroup" aria-label={t`Act-Umfang`} className="flex flex-col sm:flex-row gap-3">
                        <label className={`label cursor-pointer justify-start gap-3 min-h-11 rounded-box border p-3 flex-1 ${!isMultiple ? 'border-primary bg-primary/10' : 'border-base-300'}`}>
                            <input type="radio" name="act-size" className="radio radio-primary" checked={!isMultiple} onChange={selectSinglePerson} />
                            <span className="label-text font-bold"><Trans>Eine Person</Trans></span>
                        </label>
                        <label className={`label cursor-pointer justify-start gap-3 min-h-11 rounded-box border p-3 flex-1 ${isMultiple ? 'border-primary bg-primary/10' : 'border-base-300'}`}>
                            <input type="radio" name="act-size" className="radio radio-primary" checked={isMultiple} onChange={selectMultiplePersons} />
                            <span className="label-text font-bold"><Trans>Mehrere Personen</Trans></span>
                        </label>
                    </div>
                    <div>
                        <button type="button" className="btn btn-outline min-h-11" data-testid="add-person" onClick={addPerson} disabled={!canAddPerson} aria-disabled={!canAddPerson}>
                            <span className="iconify mdi--account-plus"></span>
                            <Trans>Weitere Person hinzufügen</Trans>
                        </button>
                        {!canAddPerson && (
                            <p className="mt-2 text-sm text-warning" role="status">
                                <Trans>Maximal {MAX_PERSONS_PER_REGISTRATION} Personen pro Registrierung.</Trans>
                            </p>
                        )}
                    </div>
                </div>
            </div>

            <div className="space-y-6" data-testid="model-persons">
                {fields.map((field, index) => (
                    <PersonBlock
                        key={field.id}
                        index={index}
                        catalog={catalog}
                        control={control}
                        register={register}
                        setValue={setValue}
                        getValues={getValues}
                        errors={errors}
                        answers={watchedPersons?.[index]?.answers ?? {}}
                        photos={watchedPersons?.[index]?.photos ?? []}
                        isManager={Number(managerIndex ?? 0) === index}
                        personCount={fields.length}
                        canRemove={fields.length > 1}
                        onRemove={() => handleRemovePerson(index)}
                        onPhotosChange={photos => setValue(`persons.${index}.photos`, photos, { shouldDirty: true })}
                    />
                ))}
            </div>

            {isMultiple && actSectionQuestions.length > 0 && (
                <fieldset className="card bg-base-100 border border-base-300 shadow-sm">
                    <div className="card-body">
                        <legend className="card-title text-xl">
                            <span className="iconify mdi--note-text text-primary"></span>
                            <Trans>Abschluss</Trans>
                        </legend>
                        <div className="grid grid-cols-1 gap-4">
                            {actSectionQuestions.map(question => (
                                <QuestionField
                                    key={question.key}
                                    question={question}
                                    name={`act_answers.${question.key}` as FieldPath<RegistrationFormValues>}
                                    idPrefix="act"
                                    error={fieldError(errors, `act_answers.${question.key}`)}
                                    register={register}
                                    control={control}
                                />
                            ))}
                        </div>
                    </div>
                </fieldset>
            )}

            <div className="flex flex-col items-center gap-3 sticky bottom-0 bg-base-100/95 py-3 rounded-box z-10">
                <button type="submit" className="btn btn-primary btn-lg w-full" disabled={isSubmitting}>
                    {isSubmitting ? <span className="loading loading-spinner"></span> : <Trans>Registrierung absenden</Trans>}
                </button>
                <p className="text-xs opacity-60 text-center">
                    <Trans>Pflichtfelder sind mit * markiert. Der Altersnachweis wird ausschließlich verschlüsselt auf einem privaten Speicher abgelegt.</Trans>
                </p>
            </div>
        </form>
    );
}

export default function ModelRegistrationView() {
    const { token } = useParams<{ token: string }>();
    const { registration, error, isLoading, submit } = useModelRegistration(token);
    const [result, setResult] = useState<ModelRegistrationSubmitResult | null>(null);
    const [fatalError, setFatalError] = useState('');

    // A GET 404/410 (SWR error) and a fatal submit 404/409/410 share one error
    // page — the form is no longer offered in either case.
    const errorPageMessage = fatalError
        || (error ? errorMessage(error, t`Diese Einladung ist ungültig oder abgelaufen.`) : '');
    const showErrorPage = !isLoading && errorPageMessage !== '';

    return (
        <GuestLayout>
            <div className="mx-auto w-full max-w-4xl p-4 md:p-8">
                {isLoading && (
                    <div className="flex h-64 items-center justify-center">
                        <span className="loading loading-spinner loading-lg text-primary"></span>
                    </div>
                )}

                {showErrorPage && (
                    <div className="flex h-64 items-center justify-center p-4" data-testid="model-registration-error">
                        <div className="w-full max-w-md">
                            <ErrorMessage message={errorPageMessage} className="shadow-lg mx-auto" />
                            <p className="text-sm opacity-70 mt-4 text-center" role="status">
                                <Trans>Bitte fordere einen neuen Link bei der Person an, die dich eingeladen hat. Deine Eingaben in diesem Formular wurden nicht übermittelt.</Trans>
                            </p>
                        </div>
                    </div>
                )}

                {!isLoading && !showErrorPage && result && (
                    <div className="flex h-full items-center justify-center p-4">
                        <div className="card w-full max-w-lg bg-base-100 shadow-2xl">
                            <div className="card-body items-center text-center">
                                <span className="iconify mdi--check-circle text-6xl text-success"></span>
                                <h2 className="card-title text-2xl"><Trans>Registrierung erfolgreich</Trans></h2>
                                <p className="opacity-70">
                                    <Trans>Registrierung abgeschlossen. Dein Einladungslink ist damit verbraucht.</Trans>
                                </p>
                                <p className="opacity-70 text-sm">
                                    <Trans>Das Studio prüft deine Angaben und meldet sich bei dir. Falls du ein Portal-Konto angelegt hast, erhältst du eine E-Mail mit einem Link, um deinen Account zu aktivieren.</Trans>
                                </p>
                                <p className="font-bold">
                                    {result.person_count} <Trans>Person(en) erfasst</Trans>
                                </p>
                            </div>
                        </div>
                    </div>
                )}

                {!isLoading && !showErrorPage && !result && registration && (
                    <div className="space-y-6">
                        <div className="text-center">
                            <h1 className="text-3xl md:text-4xl font-bold"><Trans>Model-Registrierung</Trans></h1>
                            <p className="opacity-70 mt-2">
                                <Trans>Willkommen! Bitte erfasse alle Personen des Acts.</Trans>
                            </p>
                        </div>
                        {/* MD-07/MD-08: why the documents are needed, where they
                            go, and until when this personal link is valid —
                            shown before the first field, not after submit. */}
                        <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="model-registration-intro">
                            <div className="card-body gap-2 text-sm">
                                <p>
                                    <Trans>Der Altersnachweis wird benötigt, um dein Alter zu prüfen, bevor das Studio mit dir arbeitet. Deine Fotos werden für dein Model-Profil verwendet. Alle Dokumente werden verschlüsselt auf einem privaten Speicher abgelegt und sind nicht öffentlich abrufbar.</Trans>
                                </p>
                                {formatExpiry(registration.expires_at) && (
                                    <p className="font-bold" role="status" data-testid="model-registration-expiry">
                                        <Trans>Dieser Link ist gültig bis</Trans> {formatExpiry(registration.expires_at)}.
                                    </p>
                                )}
                                <p className="opacity-70">
                                    <Trans>Nach dem Absenden prüft das Studio deine Angaben und meldet sich bei dir. Falls du ein Portal-Konto anlegen lässt, kommen die Zugangsdaten per E-Mail.</Trans>
                                </p>
                            </div>
                        </div>
                        <RegistrationForm
                            catalog={registration}
                            submit={submit}
                            onSubmitted={setResult}
                            onFatalError={setFatalError}
                        />
                    </div>
                )}
            </div>
        </GuestLayout>
    );
}

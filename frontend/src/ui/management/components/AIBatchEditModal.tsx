import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState, useEffect, useRef } from 'react';
import useSWR from 'swr';
import { Photo } from '../../../logic/useGallery';
import { useAI } from '../../../logic/useAI';
import { usePhoto } from '../../../logic/usePhoto';
import { useUI } from '../../components/UIContext';
import { LocationResult } from '../../../logic/useLocations';
import { fetcher } from '../../../api';
import ModalShell from '../../components/ModalShell';

interface Props {
    isOpen: boolean;
    onClose: () => void;
    onMetadataSaved?: () => Promise<void>;
    photos: Photo[];
    galleryId: string;
}

type SavedRowSnapshot = Pick<RowState, 'title' | 'description' | 'keywords' | 'location' | 'city' | 'state' | 'country' | 'iso_country'>;

interface RowState {
    photoId: string;
    specificContext: string;
    isGenerating: boolean;
    isSaving: boolean;
    title: string;
    description: string;
    keywords: string;
    location: string;
    city: string;
    state: string;
    country: string;
    iso_country: string;
}

export default function AIBatchEditModal({ isOpen, onClose, onMetadataSaved, photos, galleryId }: Props) {
    const { isAvailable, mode, modelId, generateMetadata } = useAI();
    const { updateMetadata: updatePhotoMeta } = usePhoto();
    const { showToast } = useUI();

    const [globalContextOverride, setGlobalContextOverride] = useState('');
    const [rows, setRows] = useState<RowState[]>(() =>
        photos.map(p => ({
            photoId: p.id,
            specificContext: '',
            isGenerating: false,
            isSaving: false,
            title: p.title || '',
            description: p.description || '',
            keywords: p.keywords || '',
            location: p.location || '',
            city: p.city || '',
            state: p.state || '',
            country: p.country || '',
            iso_country: p.iso_country || ''
        }))
    );
    // Last-saved field values per photo: a row is dirty when it differs from
    // these (FS-11), not merely when it was touched — saving clears it.
    const [savedRows, setSavedRows] = useState<Record<string, SavedRowSnapshot>>(() =>
        Object.fromEntries(photos.map(p => [p.id, {
            title: p.title || '',
            description: p.description || '',
            keywords: p.keywords || '',
            location: p.location || '',
            city: p.city || '',
            state: p.state || '',
            country: p.country || '',
            iso_country: p.iso_country || ''
        }]))
    );
    const [isSavingAll, setIsSavingAll] = useState(false);
    const [isGeneratingAll, setIsGeneratingAll] = useState(false);
    const [progress, setProgress] = useState(0);
    const abortControllerRef = useRef<AbortController | null>(null);

    interface GalleryDefaults {
        default_title?: string;
        default_description?: string;
        default_keywords?: string;
    }
    interface GalleryResponse {
        gallery?: GalleryDefaults;
    }

    const { data: galleryData } = useSWR<GalleryResponse>(
        isOpen && galleryId ? `/api/management/galleries/${galleryId}` : null,
        fetcher
    );

    const galleryDefaults = galleryData?.gallery
        ? [galleryData.gallery.default_title, galleryData.gallery.default_description, galleryData.gallery.default_keywords]
            .filter(Boolean).join(' | ')
        : '';
    const globalContext = globalContextOverride || galleryDefaults;

    const isRowDirty = (row: RowState) => {
        const saved = savedRows[row.photoId];
        if (!saved) return true;
        return row.specificContext !== ''
            || row.title !== saved.title
            || row.description !== saved.description
            || row.keywords !== saved.keywords
            || row.location !== saved.location
            || row.city !== saved.city
            || row.state !== saved.state
            || row.country !== saved.country
            || row.iso_country !== saved.iso_country;
    };
    const isBatchDirty = rows.some(isRowDirty);


    // Manage the AbortController lifecycle in an effect so refs are never
    // touched during render. A fresh controller is created when the modal
    // opens; the previous one is aborted and cleared when it closes.
    useEffect(() => {
        if (!isOpen) {
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
                abortControllerRef.current = null;
            }
            return;
        }

        abortControllerRef.current = new AbortController();
        return () => {
            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
                abortControllerRef.current = null;
            }
        };
    }, [isOpen]);

    if (!isOpen) return null;

    const processRow = async (index: number, currentRows: RowState[], signal?: AbortSignal, sessionId?: string): Promise<RowState[]> => {
        const row = currentRows[index];
        const photo = photos.find(p => p.id === row.photoId);
        if (!photo || !photo.url) return currentRows;

        let updatedRows = [...currentRows];
        updatedRows[index] = { ...updatedRows[index], isGenerating: true };
        setRows(updatedRows);

        try {
            const aiData = await generateMetadata(row.photoId, globalContext, row.specificContext, signal, sessionId);
            let locData = {
                location: aiData.location || row.location,
                city: aiData.detected_city || row.city,
                state: row.state,
                country: row.country,
                iso_country: row.iso_country
            };

            if (aiData.detected_city) {
                try {
                    const locs = await fetcher<LocationResult[]>(`/api/search/locations?type=city&q=${encodeURIComponent(aiData.detected_city)}`, { signal });
                    if (locs.length > 0) {
                        locData = {
                            ...locData,
                            city: locs[0].name,
                            state: locs[0].state || '',
                            country: locs[0].country || '',
                            iso_country: locs[0].iso_country || ''
                        };
                    } else {
                        const detectedCity = aiData.detected_city;
                        showToast('info', t`Stadt "${detectedCity}" wurde nicht in der Datenbank gefunden.`);
                    }
                } catch (e: unknown) {
                    const isAbort = e instanceof Error && e.name === 'AbortError';
                    if (!isAbort) {
                        const detectedCity = aiData.detected_city;
                        console.warn("Location fallback failed for city:", aiData.detected_city, e);
                        showToast('error', t`Fehler bei der Stadt-Validierung für "${detectedCity}".`);
                    }
                }
            }

            if (signal?.aborted) return currentRows;

            updatedRows = [...updatedRows];
            updatedRows[index] = {
                ...updatedRows[index],
                isGenerating: false,
                title: aiData.title || updatedRows[index].title,
                description: aiData.description || updatedRows[index].description,
                keywords: aiData.keywords || updatedRows[index].keywords,
                ...locData
            };
            setRows(updatedRows);
            return updatedRows;
        } catch (e: unknown) {
            const isAbort = e instanceof Error && e.name === 'AbortError';
            if (!isAbort) {
                showToast('error', t`Fehler bei der KI Generierung für ein Bild.`);
                updatedRows = [...updatedRows];
                updatedRows[index] = { ...updatedRows[index], isGenerating: false };
                setRows(updatedRows);
            }
            return updatedRows;
        }
    };

    const handleGenerate = async (index: number) => {
        await processRow(index, rows, abortControllerRef.current?.signal);
    };

    const handleGenerateAll = async () => {
        setIsGeneratingAll(true);
        setProgress(0);
        // One stable session id per batch run: the provider reuses the cached
        // system prompt + global context prefix across all images in the batch.
        const batchSessionId = crypto.randomUUID();
        let currentRows = [...rows];
        for (let i = 0; i < currentRows.length; i++) {
            if (abortControllerRef.current?.signal.aborted) break;
            if (!currentRows[i].title) {
                currentRows = await processRow(i, currentRows, abortControllerRef.current?.signal, batchSessionId);
            }
            setProgress(Math.round(((i + 1) / currentRows.length) * 100));
        }
        if (!abortControllerRef.current?.signal.aborted) {
            setIsGeneratingAll(false);
            setProgress(0);
            showToast('success', t`Batch-Generierung abgeschlossen.`);
        }
    };

    const saveRow = async (index: number, row: RowState): Promise<boolean> => {
        setRows(prev => prev.map((r, i) => i === index ? { ...r, isSaving: true } : r));
        try {
            await updatePhotoMeta(row.photoId, {
                title: row.title,
                description: row.description,
                keywords: row.keywords,
                location: row.location,
                city: row.city,
                state: row.state,
                country: row.country,
                iso_country: row.iso_country
            });
            setSavedRows(prev => ({
                ...prev,
                [row.photoId]: {
                    title: row.title,
                    description: row.description,
                    keywords: row.keywords,
                    location: row.location,
                    city: row.city,
                    state: row.state,
                    country: row.country,
                    iso_country: row.iso_country
                }
            }));
            // Consumed by generation/saving; keeping it would keep the row
            // dirty forever after a successful save.
            setRows(prev => prev.map((r, i) => i === index ? { ...r, specificContext: '' } : r));
            return true;
        } catch {
            return false;
        } finally {
            setRows(prev => prev.map((r, i) => i === index ? { ...r, isSaving: false } : r));
        }
    };

    const handleSave = async (index: number) => {
        const saved = await saveRow(index, rows[index]);
        if (saved) {
            await onMetadataSaved?.();
            showToast('success', t`Gespeichert!`);
        }
        else showToast('error', t`Fehler beim Speichern.`);
    };

    // FS-11: sequential save-all over the dirty rows, reusing the exact
    // per-row payload via saveRow. Rows whose title is too long are skipped
    // (and stay dirty, so the guarded close still protects them).
    const handleSaveAll = async () => {
        const dirtyIndexes = rows
            .map((row, index) => ({ row, index }))
            .filter(({ row }) => isRowDirty(row));
        if (dirtyIndexes.length === 0) return;

        setIsSavingAll(true);
        let failed = 0;
        let skipped = 0;
        let saved = 0;
        for (const { row, index } of dirtyIndexes) {
            if (row.title.length > 120) {
                skipped++;
                continue;
            }
            if (await saveRow(index, row)) saved++;
            else failed++;
        }
        setIsSavingAll(false);

        if (saved > 0) await onMetadataSaved?.();
        if (failed > 0) showToast('error', t`Fehler beim Speichern.`);
        else if (skipped > 0) showToast('info', t`Einige Bilder wurden nicht gespeichert, weil ihr Titel zu lang ist.`);
        else showToast('success', t`Alle Bilder gespeichert.`);
    };

    const updateRowField = (index: number, field: keyof RowState, value: string) => {
        setRows(prev => prev.map((r, i) => i === index ? { ...r, [field]: value } : r));
    };

    return (
        // ModalShell, not ModalDialogShell: there is no <form> and no submit
        // handler anywhere in this dialog — it saves per row, not on submit.
        // There is no `modal-action` footer either; the only header-right
        // control is the batch button, which goes to `secondaryAction`.
        // Migrated onto the bounded layout: the batch progress and the
        // global-context card are the head, because the context field is exactly
        // the control that has to survive scrolling the photo list. The bound is
        // the named `90vh`; the fixed `h-90vh` it used before would have sat
        // beside the shell's own `max-h-90vh` and left the winner to the
        // stylesheet.
        // #224: every row holds short text fields, so a 7xl box made them
        // unnaturally wide. The 4xl cap follows the content; the fields keep a
        // fixed four-column rhythm at md so the row stays horizontally readable.
        <ModalShell
            title={<span className="text-2xl"><Trans>KI Beschriftung</Trans></span>}
            icon="mdi--robot-outline"
            onClose={onClose}
            isDirty={isBatchDirty}
            boxClassName="w-11/12 max-w-4xl bg-base-200"
            height="90vh"
            scrollableBody
            bodyClassName="bg-base-100 rounded-box border border-base-300 p-2 space-y-2"
            bodyHead={
                <>
                    {isGeneratingAll && (
                        <div className="mb-4">
                            <progress className="progress progress-primary w-full" value={progress} max="100"></progress>
                            <div className="text-xs text-center mt-1 opacity-70"><Trans>{progress}% abgeschlossen</Trans></div>
                        </div>
                    )}

                    <div className="flex flex-col lg:flex-row items-start lg:items-center gap-4 mb-4 bg-base-100 p-4 rounded-box shadow-sm border border-base-300">
                        <div className="flex-1 w-full">
                            <label htmlFor="ai-batch-global-context" className="label py-0"><span className="label-text font-bold"><Trans>Globaler Kontext (Für alle Bilder)</Trans></span></label>
                            <input id="ai-batch-global-context" type="text" value={globalContext} onChange={e => setGlobalContextOverride(e.target.value)} placeholder={t`z.B. Sommerfest der Firma XYZ in Wien, 2026`} className="input input-sm input-bordered w-full min-h-11" />
                        </div>
                        <div className="shrink-0 border-t lg:border-t-0 lg:border-l border-base-300 pt-2 lg:pt-0 lg:pl-4">
                            <span className="label py-0"><span className="label-text font-bold"><Trans>KI-Modus</Trans></span></span>
                            <div className="flex gap-2 items-center">
                                {mode === 'server' && <div className="badge badge-success badge-sm shrink-0"><Trans>Server:</Trans> {modelId}</div>}
                                {mode === 'local' && <div className="badge badge-warning badge-sm shrink-0"><Trans>Lokal:</Trans> {modelId}</div>}
                                {mode === 'unavailable' && <div className="badge badge-error badge-sm shrink-0"><Trans>Nicht verfügbar</Trans></div>}
                            </div>
                        </div>
                    </div>
                </>
            }
            secondaryAction={
                <div className="flex gap-2">
                    <button
                        onClick={handleGenerateAll}
                        disabled={!isAvailable || isGeneratingAll}
                        className="btn btn-primary btn-sm min-h-11"
                    >
                        {isGeneratingAll ? <span className="loading loading-spinner loading-xs"></span> : <span className="iconify mdi--auto-fix"></span>}
                        <Trans>Alle generieren (leere)</Trans>
                    </button>
                    <button
                        onClick={handleSaveAll}
                        disabled={!isBatchDirty || isSavingAll || isGeneratingAll}
                        className="btn btn-outline btn-sm min-h-11"
                    >
                        {isSavingAll ? <span className="loading loading-spinner loading-xs"></span> : <span className="iconify mdi--content-save"></span>}
                        <Trans>Alle speichern</Trans>
                    </button>
                </div>
            }
        >

                {rows.map((row, idx) => {
                    const p = photos.find(x => x.id === row.photoId);
                    const fileLabel = p?.filename || row.photoId;
                    const isTitleTooLong = row.title.length > 120;
                    return (
                        <div key={row.photoId} className="flex flex-col md:flex-row gap-4 p-3 bg-base-200/50 rounded-box border border-base-300">
                            <div className="w-full md:w-32 shrink-0">
                                <img src={p?.thumb_url} className="w-full h-auto object-cover rounded shadow-sm aspect-video" alt={p?.title || fileLabel} />
                            </div>
                            <div className="flex-1 grid grid-cols-1 md:grid-cols-4 gap-2">
                                <input type="text" value={row.specificContext} aria-label={t`Spezifischer Bild-Kontext für ${fileLabel}`} onChange={e => updateRowField(idx, 'specificContext', e.target.value)} placeholder={t`Spezifischer Bild-Kontext`} className="input input-sm input-bordered md:col-span-4 min-h-11" />
                                <div className="relative md:col-span-2">
                                    <input type="text" value={row.title} aria-label={t`Titel für ${fileLabel}`} onChange={e => updateRowField(idx, 'title', e.target.value)} placeholder={t`Titel`} className={`input input-sm input-bordered w-full min-h-11 pr-14 ${isTitleTooLong ? 'input-error text-error' : ''}`} />
                                    <span className={`absolute right-2 top-1.5 text-xs ${isTitleTooLong ? 'text-error font-bold' : 'opacity-50'}`}>${row.title.length}/120</span>
                                </div>
                                <input type="text" value={row.keywords} aria-label={t`Keywords für ${fileLabel}`} onChange={e => updateRowField(idx, 'keywords', e.target.value)} placeholder={t`Keywords`} className="input input-sm input-bordered md:col-span-2 min-h-11" />
                                <textarea value={row.description} aria-label={t`Beschreibung für ${fileLabel}`} onChange={e => updateRowField(idx, 'description', e.target.value)} placeholder={t`Beschreibung`} className="textarea textarea-bordered textarea-sm md:col-span-4 h-16 leading-tight"></textarea>
                                <div className="grid grid-cols-2 gap-2 md:col-span-2">
                                    <input type="text" value={row.location} aria-label={t`Ort/Gebäude für ${fileLabel}`} onChange={e => updateRowField(idx, 'location', e.target.value)} placeholder={t`Ort/Gebäude`} className="input input-sm input-bordered min-h-11" />
                                    <input type="text" value={row.city} aria-label={t`Stadt für ${fileLabel}`} onChange={e => updateRowField(idx, 'city', e.target.value)} placeholder={t`Stadt`} className="input input-sm input-bordered min-h-11" />
                                </div>
                            </div>
                            <div className="flex flex-col gap-2 w-full md:w-32 shrink-0 justify-end">
                                <button onClick={() => handleGenerate(idx)} disabled={!isAvailable || row.isGenerating || isGeneratingAll} className="btn btn-sm btn-primary w-full min-h-11">
                                    {row.isGenerating ? <span className="loading loading-spinner loading-xs"></span> : <Trans>KI Generieren</Trans>}
                                </button>
                                <button onClick={() => handleSave(idx)} disabled={row.isSaving || isTitleTooLong} className="btn btn-sm btn-outline w-full min-h-11">
                                    {row.isSaving ? <span className="loading loading-spinner loading-xs"></span> : <Trans>Speichern</Trans>}
                                </button>
                                {/* #224: a disabled save button needs its reason
                                    in the button column, not only in the tiny
                                    counter inside the title field. */}
                                {isTitleTooLong && (
                                    <span className="text-error text-xs text-center" role="status" data-testid="ai-batch-save-disabled-reason">
                                        {t`Titel > 120 Zeichen`}
                                    </span>
                                )}
                            </div>
                        </div>
                    );
                })}
        </ModalShell>
    );
}

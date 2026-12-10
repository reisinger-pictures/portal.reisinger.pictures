import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from 'react';
import ErrorMessage from '../../components/ErrorMessage';
import ModalShell from '../../components/ModalShell';
import { fetcher, RatingData } from '../../../api';

interface Props {
    galleryId: string;
    isOpen: boolean;
    onClose: () => void;
}

interface RatingStatusResponse {
    users: RatingData[];
    total_photos: number;
}



// FS-10: the announced average is the real average, formatted de-DE with one
// decimal. The value becomes a variable so the Lingui rule accepts it.
const averageLabel = (raw: number | string | null | undefined): string => {
    const formatted = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 1}).format(Number(raw));
    return t`Durchschnitt ${formatted} von 5 Sternen`;
};

export default function RatingStatusModal({ galleryId, isOpen, onClose }: Props) {
    const [ratingsData, setRatingsData] = useState<Array<RatingData>>([]);
    const [ratingStatusData, setRatingStatusData] = useState<Array<RatingData>>([]);
    const [totalGalleryPhotos, setTotalGalleryPhotos] = useState(0);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState(false);
    // FS-09: a failed load offers a retry instead of a dead-end message.
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!isOpen) return;

        let isMounted = true;

        const fetchRatings = async () => {
            setIsLoading(true);
            setError(false);
            try {
                const [dataExport, dataStatus] = await Promise.all([
                    fetcher<RatingData[]>(`/api/management/galleries/${galleryId}/export`),
                    fetcher<RatingStatusResponse>(`/api/management/galleries/${galleryId}/rating-status`)
                ]);

                if (isMounted) {
                    setRatingsData(dataExport);
                    setRatingStatusData(dataStatus.users);
                    setTotalGalleryPhotos(dataStatus.total_photos);
                    setIsLoading(false);
                }
            } catch {
                if (isMounted) {
                    setError(true);
                    setIsLoading(false);
                }
            }
        };

        fetchRatings();

        return () => { isMounted = false; };
    }, [isOpen, galleryId, attempt]);

    if (!isOpen) return null;

    return (
        // Two tables, each of which grows with the gallery: the ratings export is
        // one row per rated photo, so this is the one dialog here whose content
        // routinely outgrows a viewport. `scrollableBody` is therefore the layout:
        // the shell bounds the box, owns the scroll region, and the 2rem between
        // the two sections travels with it in `bodyClassName` — the sections are
        // direct children of that region now, which is the same gap `space-y-8`
        // produced when it sat on a wrapper this component owned.
        <ModalShell
            title={<span className="text-2xl"><Trans>Bewertungen & Status</Trans></span>}
            onClose={onClose}
            boxClassName="max-w-5xl"
            bodyClassName="space-y-8"
            scrollableBody
        >
                {isLoading ? (
                    // `h-full`, not `flex-1`: the spinner used to be a flex item of
                    // the box and filled the height the header left over. Its
                    // ancestor is now the shell's scroll region — a block — where
                    // `flex-1` resolves to nothing and the spinner would jump to
                    // the top of the dialog. Filling the region instead keeps it
                    // centred in exactly the space it was centred in before.
                    <div role="status" className="h-full flex flex-col items-center justify-center gap-3 p-10"><span className="loading loading-spinner loading-lg text-primary"></span><span><Trans>Wird geladen …</Trans></span></div>
                ) : error ? (
                    <div>
                        <ErrorMessage message={t`Fehler beim Laden der Bewertungen.`} />
                        <button type="button" className="btn btn-primary min-h-11 mt-4" onClick={() => setAttempt(value => value + 1)}><Trans>Erneut versuchen</Trans></button>
                    </div>
                ) : (
                    <>
                        <div>
                            <h4 className="font-bold text-lg mb-3 flex items-center gap-2">
                                <span className="iconify mdi--account-group"></span> <Trans>Beteiligte Personen</Trans>
                            </h4>
                            <div className="overflow-x-auto border border-base-300 rounded-box">
                                <table className="table table-zebra w-full">
                                    <thead className="bg-base-200">
                                        <tr>
                                            <th><Trans>Name</Trans></th>
                                            <th><Trans>Status</Trans></th>
                                            <th><Trans>Fortschritt</Trans></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {ratingStatusData.map(u => {
                                            const ratedCount = u.rated_count;
                                            return (
                                            <tr key={u.user_id}>
                                                <td className="font-bold">
                                                    {u.name}
                                                    {u.email && !u.email.includes('@invite.local') && <span className="block text-sm opacity-70 font-normal">{u.email}</span>}
                                                    {u.email && u.email.includes('@invite.local') && <span className="block text-sm opacity-50 font-normal"><Trans>Über Magic-Link eingeladen</Trans></span>}
                                                </td>
                                                <td className="whitespace-nowrap"><Trans>{ratedCount} von {totalGalleryPhotos} Bildern bewertet</Trans></td>
                                                <td className="w-1/3 min-w-24">
                                                    <progress className="progress progress-primary w-full" value={u.rated_count} max={totalGalleryPhotos || 1}></progress>
                                                </td>
                                            </tr>
                                            );
                                        })}
                                        {ratingStatusData.length === 0 && (
                                            <tr><td colSpan={3} className="text-center py-6 opacity-50"><Trans>Es sind aktuell keine Personen für diese Galerie freigeschaltet.<br/>Erstelle einen Einladungslink oder weise Nutzer zu, um Gästen Zugriff zu gewähren.</Trans></td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        <div>
                            <h4 className="font-bold text-lg mb-3 flex items-center gap-2 mt-4">
                                <span className="iconify mdi--image-multiple"></span> <Trans>Detaillierte Auswertungen (Bild-Bewertungen)</Trans>
                            </h4>
                            <div className="overflow-x-auto border border-base-300 rounded-box">
                                <table className="table table-zebra w-full">
                                    <thead className="bg-base-200">
                                        <tr>
                                            <th><Trans>Bild</Trans></th>
                                            <th><Trans>Dateiname</Trans></th>
                                            <th><Trans>Ø Sterne</Trans></th>
                                            <th><Trans>Kommentare</Trans></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {ratingsData.map(r => (
                                            <tr key={r.lr_uuid}>
                                                <td><img src={r.thumb_url} className="w-12 h-12 object-cover rounded shadow-sm" alt={r.filename}/></td>
                                                <td className="font-mono text-sm">{r.filename}</td>
                                                <td className="whitespace-nowrap">{r.avg_rating && r.avg_rating > 0 ? (
                                                    <span aria-label={averageLabel(r.avg_rating)}>
                                                        <span aria-hidden="true">⭐</span> {new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(Number(r.avg_rating))} <Trans>von 5</Trans>
                                                    </span>
                                                ) : <span className="opacity-50">-</span>}</td>
                                                <td className="whitespace-pre-wrap text-sm">{r.all_comments || <span className="opacity-50">-</span>}</td>
                                            </tr>
                                        ))}
                                        {ratingsData.length === 0 && <tr><td colSpan={4} className="text-center py-8 opacity-50"><Trans>Noch keine Bewertungen vorhanden.</Trans></td></tr>}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </>
                )}
        </ModalShell>
    );
}

import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Photo } from '../../../logic/useGallery';

export interface DaisyUIRatingBridgeProps {
    photo: Photo;
    ratePhoto: (id: string, rating: number, comment: string) => Promise<boolean>;
}

export default function DaisyUIRatingBridge({ photo, ratePhoto }: DaisyUIRatingBridgeProps) {
    const [comment, setComment] = useState(photo?.comment || '');
    const [prevPhotoId, setPrevPhotoId] = useState(photo?.id);
    if (photo?.id !== prevPhotoId) {
        setPrevPhotoId(photo?.id);
        setComment(photo?.comment || '');
    }

    const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

    const currentRating = Number(photo.rating) || 0;
    const photoLabel = photo.title || photo.filename || photo.id;

    // FS-13: visible "saved" feedback after rating/commenting instead of the
    // placeholder's unverifiable promise; the keyboard hint explains the
    // 0–5 shortcut that used to exist only as a hover title.
    const [savedPhotoId, setSavedPhotoId] = useState<string | null>(null);
    const [pendingByPhoto, setPendingByPhoto] = useState<Record<string, number>>({});
    const saved = savedPhotoId === photo.id;
    const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    }, []);
    const markSaved = (photoId: string) => {
        setSavedPhotoId(photoId);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSavedPhotoId(null), 2500);
    };

    const handleRatingClick = async (rating: number) => {
        const photoId = photo.id;
        setPendingByPhoto((previous) => ({
            ...previous,
            [photoId]: (previous[photoId] ?? 0) + 1,
        }));
        setSavedPhotoId(null);
        try {
            if (await ratePhoto(photoId, rating, comment)) markSaved(photoId);
        } catch {
            // SelectionView already presents the save failure.
        } finally {
            setPendingByPhoto((previous) => {
                const pending = previous[photoId] ?? 0;
                const next = {...previous};
                if (pending <= 1) delete next[photoId];
                else next[photoId] = pending - 1;
                return next;
            });
        }
    };

    return (
        <div className="w-full max-w-lg mx-auto flex flex-col items-center gap-3 text-base-content"
             onPointerDown={stopProp} onMouseDown={stopProp} onTouchStart={stopProp}>

            <div className="bg-base-100/90 backdrop-blur-md px-6 py-3 rounded-full shadow-2xl pointer-events-auto border border-base-content/10 flex items-center justify-center">
                <div className="rating rating-lg gap-1" role="radiogroup" aria-label={t`Bewertung für ${photoLabel}`} aria-busy={(pendingByPhoto[photo.id] ?? 0) > 0}>
                    <input type="radio" name={`lightbox_rating_${photo.id}`} className="rating-hidden" checked={currentRating === 0} readOnly aria-label={t`Nicht bewerten`} onClick={() => void handleRatingClick(0)} />
                    {[1, 2, 3, 4, 5].map(star => {
                        const starSuffix = star > 1 ? 'e' : '';
                        return (
                        <input
                            key={star}
                            type="radio"
                            name={`lightbox_rating_${photo.id}`}
                            className="mask mask-star-2 bg-primary"
                            checked={currentRating === star}
                            readOnly
                            aria-label={star === 1 ? t`1 Stern` : t`${star} Sterne`}
                            onClick={() => void handleRatingClick(star)}
                            title={t`${star} Stern${starSuffix} (Shortcut: ${star})`}
                        />
                        );
                    })}
                </div>
            </div>

            <p className="hidden md:block text-xs text-muted pointer-events-none">
                <Trans>Tasten 1–5: bewerten und weiter · 0: Auswahl zurücksetzen</Trans>
            </p>
            {saved && (
                <p role="status" className="text-xs text-success pointer-events-none">
                    <Trans>Gespeichert</Trans>
                </p>
            )}

            <label htmlFor={`lightbox-comment-${photo.id}`} className="sr-only">{t`Kommentar für ${photoLabel}`}</label>
            <input
                id={`lightbox-comment-${photo.id}`}
                type="text"
                className="input input-bordered w-full bg-base-100/90 backdrop-blur-md shadow-2xl pointer-events-auto text-center placeholder-base-content/50 border-base-content/10"
                placeholder={t`Kommentar hinzufügen...`}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onBlur={() => { if (comment !== (photo.comment || '')) void handleRatingClick(currentRating); }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if(e.key === 'Enter') e.currentTarget.blur();
                }}
            />
        </div>
    );
}

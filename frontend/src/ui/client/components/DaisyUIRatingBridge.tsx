import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Photo } from '../../../logic/useGallery';

export interface DaisyUIRatingBridgeProps {
    photo: Photo;
    ratePhoto: (id: string, rating: number, comment: string) => void;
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
    const [saved, setSaved] = useState(false);
    const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    }, []);
    const markSaved = () => {
        setSaved(true);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSaved(false), 2500);
    };

    const handleRatingClick = (rating: number) => {
        ratePhoto(photo.id, rating, comment);
        markSaved();
    };

    return (
        <div className="w-full max-w-lg mx-auto flex flex-col items-center gap-3 text-base-content"
             onPointerDown={stopProp} onMouseDown={stopProp} onTouchStart={stopProp}>

            <div className="bg-base-100/90 backdrop-blur-md px-6 py-3 rounded-full shadow-2xl pointer-events-auto border border-base-content/10 flex items-center justify-center">
                <div className="rating rating-lg gap-1" role="radiogroup" aria-label={t`Bewertung für ${photoLabel}`}>
                    <input type="radio" name={`lightbox_rating_${photo.id}`} className="rating-hidden" checked={currentRating === 0} readOnly aria-label={t`Nicht bewerten`} onClick={() => handleRatingClick(0)} />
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
                            onClick={() => handleRatingClick(star)}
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
                onBlur={() => { if (comment !== (photo.comment || '')) { ratePhoto(photo.id, currentRating, comment); markSaved(); } }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if(e.key === 'Enter') e.currentTarget.blur();
                }}
            />
        </div>
    );
}
import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Photo } from '../../../logic/useGallery';

export interface GridPhotoActionsProps {
    photo: Photo;
    ratePhoto: (id: string, rating: number, comment: string) => void;
}

export default function GridPhotoActions({ photo, ratePhoto }: GridPhotoActionsProps) {
    const [comment, setComment] = useState(photo.comment || '');
    const [prevPhotoId, setPrevPhotoId] = useState(photo.id);
    if (photo.id !== prevPhotoId) {
        setPrevPhotoId(photo.id);
        setComment(photo.comment || '');
    }

    const photoLabel = photo.title || photo.filename || photo.id;

    // FS-13: brief visible confirmation that a rating/comment was handed to
    // the saver (on star click / comment blur), instead of silent state.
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
    const handleRate = (rating: number) => {
        ratePhoto(photo.id, rating, comment);
        markSaved();
    };

    return (
        <div className="card-body p-4 bg-base-100 flex flex-col items-center gap-3">
            {/* KK-03: rating-lg stars are the selection grid's primary touch target on mobile. */}
            <div className="rating rating-lg" role="radiogroup" aria-label={t`Bewertung für ${photoLabel}`}>
                <input type="radio" name={`grid_rating_${photo.id}`} className="rating-hidden" checked={Number(photo.rating || 0) === 0} aria-label={t`Nicht bewerten`} onChange={() => handleRate(0)} />
                {[1, 2, 3, 4, 5].map(star => (
                    <input key={star} type="radio" name={`grid_rating_${photo.id}`}
                           className="mask mask-star-2 bg-primary"
                           aria-label={star === 1 ? t`1 Stern` : t`${star} Sterne`}
                           checked={Number(photo.rating) === star}
                           onChange={() => handleRate(star)} />
                ))}
            </div>
            <label htmlFor={`grid-comment-${photo.id}`} className="sr-only">{t`Kommentar für ${photoLabel}`}</label>
            <input id={`grid-comment-${photo.id}`} type="text" placeholder={t`Kommentar...`}
                   value={comment}
                   onChange={e => setComment(e.target.value)}
                   onBlur={() => { if (comment !== (photo.comment || '')) { ratePhoto(photo.id, Number(photo.rating || 0), comment); markSaved(); } }}
                   onKeyDown={(e) => { if(e.key === 'Enter') e.currentTarget.blur(); }}
                   className="input input-bordered input-sm min-h-11 w-full text-center"/>
            {saved && (
                <p role="status" className="text-xs text-success">
                    <Trans>Gespeichert</Trans>
                </p>
            )}
        </div>
    );
}
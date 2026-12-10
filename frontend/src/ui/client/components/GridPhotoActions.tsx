import { useState } from 'react';
import { t } from "@lingui/core/macro";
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

    return (
        <div className="card-body p-4 bg-base-100 flex flex-col items-center gap-3">
            {/* KK-03: rating-lg stars are the selection grid's primary touch target on mobile. */}
            <div className="rating rating-lg" role="radiogroup" aria-label={t`Bewertung für ${photoLabel}`}>
                <input type="radio" name={`grid_rating_${photo.id}`} className="rating-hidden" checked={Number(photo.rating || 0) === 0} aria-label={t`Nicht bewerten`} onChange={() => ratePhoto(photo.id, 0, comment)} />
                {[1, 2, 3, 4, 5].map(star => (
                    <input key={star} type="radio" name={`grid_rating_${photo.id}`}
                           className="mask mask-star-2 bg-primary"
                           aria-label={star === 1 ? t`1 Stern` : t`${star} Sterne`}
                           checked={Number(photo.rating) === star}
                           onChange={() => ratePhoto(photo.id, star, comment)} />
                ))}
            </div>
            <label htmlFor={`grid-comment-${photo.id}`} className="sr-only">{t`Kommentar für ${photoLabel}`}</label>
            <input id={`grid-comment-${photo.id}`} type="text" placeholder={t`Kommentar...`}
                   value={comment}
                   onChange={e => setComment(e.target.value)}
                   onBlur={() => { if (comment !== (photo.comment || '')) ratePhoto(photo.id, Number(photo.rating || 0), comment); }}
                   onKeyDown={(e) => { if(e.key === 'Enter') e.currentTarget.blur(); }}
                   className="input input-bordered input-sm min-h-11 w-full text-center"/>
        </div>
    );
}
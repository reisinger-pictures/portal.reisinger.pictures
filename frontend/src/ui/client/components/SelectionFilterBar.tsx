import { Trans } from "@lingui/react/macro";

interface Props {
    ratingFilter: string;
    setRatingFilter: (filter: string) => void;
}

export default function SelectionFilterBar({ ratingFilter, setRatingFilter }: Props) {
    const starRatings = ['5', '4', '3', '2', '1'];

    return (
        <div className="flex justify-center md:justify-start mb-6 overflow-x-auto pb-2">
            <div className="join shadow-sm">
                <button className={`btn join-item btn-sm min-h-11 ${ratingFilter === 'all' ? 'btn-neutral' : ''}`} onClick={() => setRatingFilter('all')}><Trans>Alle</Trans></button>
                <button className={`btn join-item btn-sm min-h-11 ${ratingFilter === 'unrated' ? 'btn-neutral' : ''}`} onClick={() => setRatingFilter('unrated')}><Trans>Neu</Trans></button>
                <button className={`btn join-item btn-sm min-h-11 ${ratingFilter === 'rated' ? 'btn-neutral' : ''}`} onClick={() => setRatingFilter('rated')}><Trans>Favoriten</Trans></button>
                
                {starRatings.map(star => (
                    <button 
                        key={star}
                        className={`btn join-item btn-sm min-h-11 ${ratingFilter === star ? 'btn-neutral' : ''}`}
                        onClick={() => setRatingFilter(star)}
                    >
                        {star} <span className="iconify mdi--star text-primary ml-0.5 text-base"></span>
                    </button>
                ))}

                <button className={`btn join-item btn-sm min-h-11 ${ratingFilter === '0' ? 'btn-neutral' : ''}`} onClick={() => setRatingFilter('0')}><Trans>Ignoriert</Trans></button>
            </div>
        </div>
    );
}

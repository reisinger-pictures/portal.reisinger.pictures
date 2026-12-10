import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface Props {
    ratingFilter: string;
    setRatingFilter: (filter: string) => void;
}

export default function SelectionFilterBar({ ratingFilter, setRatingFilter }: Props) {
    const starRatings = ['5', '4', '3', '2', '1'];

    // KK-08: every filter is a toggle button with an accessible state and
    // name; the group is labelled so screen-reader clients hear what the
    // bar filters by. "Unbewertet" replaces "Neu" — the filter means
    // "not yet rated", not "newly arrived".
    const filterButton = (value: string, label: React.ReactNode, accessibleName: string) => (
        <button
            type="button"
            aria-pressed={ratingFilter === value}
            aria-label={accessibleName}
            className={`btn join-item btn-sm min-h-11 ${ratingFilter === value ? 'btn-neutral' : ''}`}
            onClick={() => setRatingFilter(value)}
        >
            {label}
        </button>
    );

    return (
        <div className="flex justify-center md:justify-start mb-6 overflow-x-auto pb-2">
            <div className="join shadow-sm" role="group" aria-label={t`Nach Bewertung filtern`}>
                {filterButton('all', <Trans>Alle</Trans>, t`Alle Bilder anzeigen`)}
                {filterButton('unrated', <Trans>Unbewertet</Trans>, t`Nur unbewertete Bilder anzeigen`)}
                {filterButton('rated', <Trans>Favoriten</Trans>, t`Nur bewertete Bilder anzeigen`)}

                {starRatings.map(star => filterButton(
                    star,
                    <>{star} <span className="iconify mdi--star text-primary ml-0.5 text-base"></span></>,
                    star === '1' ? t`Nur Bilder mit 1 Stern anzeigen` : t`Nur Bilder mit ${star} Sternen anzeigen`,
                ))}

                {filterButton('0', <Trans>Ignoriert</Trans>, t`Nur ignorierte Bilder anzeigen`)}
            </div>
        </div>
    );
}

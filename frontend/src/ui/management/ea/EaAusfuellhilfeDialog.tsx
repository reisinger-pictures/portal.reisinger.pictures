import { useId } from 'react';
import { Trans } from '@lingui/react/macro';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import EaDialogHeader from './EaDialogHeader';
import EaAusfuellhilfePanel from './EaAusfuellhilfePanel';

interface Props {
    year: number;
    onClose: () => void;
}

/**
 * #495/#496: Die Übertragungshilfe für FinanzOnline ist ein eigener Dialog mit
 * eigener Adresse (`?dialog=ausfuellhilfe`) statt eines Inline-Panels im
 * Steuer-Tab. Inhalt, Reihenfolge und Datenquelle bleiben im
 * {@link EaAusfuellhilfePanel}; der Dialog liefert nur den Rahmen.
 */
export default function EaAusfuellhilfeDialog({year, onClose}: Props) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-w-6xl" role="dialog" aria-modal="true"
                 aria-labelledby={titleId} ref={dialogRef}
                 data-testid="ea-ausfuellhilfe-dialog">
                <EaDialogHeader
                    titleId={titleId}
                    title={<Trans>Werte für FinanzOnline</Trans>}
                    intro={<Trans>Manuelle Eintragung in FinanzOnline: Das Portal liefert die Werte, es übermittelt nichts elektronisch. Leere Felder bleiben leer und werden nicht als Null ausgewiesen.</Trans>}
                    onClose={onClose}
                />
                <EaAusfuellhilfePanel year={year}/>
            </div>
        </div>
    );
}

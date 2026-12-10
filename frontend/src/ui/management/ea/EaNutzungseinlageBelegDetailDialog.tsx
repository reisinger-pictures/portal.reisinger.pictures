import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro } from '../../../logic/formatCurrency';
import type { EaAsset, EaPlanYear } from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { formatGermanDate } from '../components/germanDateInput';
import { nutzungseinlageBelegPreviewUrl } from './nutzungseinlageBelegPreview';
import EaDialogHeader from './EaDialogHeader';

const cents = (value: number | null | undefined): string =>
    (value === null || value === undefined ? '—' : formatEuro(value / 100));

export interface EaNutzungseinlageBelegDetailDialogProps {
    asset: EaAsset;
    plan: EaPlanYear;
    onClose: () => void;
    /**
     * #377: optional edit opt-in. The asset panel no longer passes it — the Beleg
     * and its booking are created automatically — so the dialog is read-only there.
     */
    onEdit?: () => void;
}

/**
 * Read-only detail view of a generated Beleg der Nutzungseinlage. The status cell stays a
 * short badge; the details and the PDF preview live here. An edit action only
 * appears when a caller explicitly provides one.
 */
export default function EaNutzungseinlageBelegDetailDialog({
    asset,
    plan,
    onClose,
    onEdit,
}: EaNutzungseinlageBelegDetailDialogProps) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const previewUrl = nutzungseinlageBelegPreviewUrl(asset, plan);
    const createdAt = formatGermanDate(plan.nutzungseinlage_beleg_created_at?.slice(0, 10) ?? '');
    const createdAtDisplay = createdAt === '' ? '—' : createdAt;
    // NE-14: die Zeitform folgt dem Buchungsstand — ein bereits gebuchter
    // (oder historischer) Beleg wird nicht im Futur beschrieben.
    const isBooked = plan.ea_entry_id != null || plan.booked_at != null || plan.status === 'booked';
    const assetName = asset.name;
    const planYear = plan.year;
    const nutzungseinlageBelegNo = plan.nutzungseinlage_beleg_no ?? '';
    const previewLabel = plan.nutzungseinlage_beleg_no ?? assetName;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-nutzungseinlage-beleg-detail-title"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-4 sm:p-6 shadow-xl"
                 data-testid="ea-nutzungseinlage-beleg-detail-dialog">
                <EaDialogHeader
                    titleId="ea-nutzungseinlage-beleg-detail-title"
                    // #394/L6: an open number must not leave a blank in the title.
                    title={nutzungseinlageBelegNo !== ''
                        ? <Trans>Beleg der Nutzungseinlage {nutzungseinlageBelegNo}</Trans>
                        : <Trans>Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung</Trans>}
                    intro={<Trans>{assetName} · Jahr {planYear}</Trans>}
                    onClose={onClose}
                />

                <p className="text-sm mt-4">
                    {isBooked ? (
                        <Trans>Nur Ansicht. Der Beleg der Nutzungseinlage dokumentiert die Höhe der Nutzungseinlage; sein betrieblicher Anteil wurde automatisch am 31.12. als Ausgabe gebucht und mindert den Gewinn.</Trans>
                    ) : (
                        <Trans>Nur Ansicht. Der Beleg der Nutzungseinlage dokumentiert die Höhe der Nutzungseinlage; sein betrieblicher Anteil wird automatisch am 31.12. als Ausgabe gebucht und mindert den Gewinn.</Trans>
                    )}
                </p>

                {/* NE-05: zweispaltig kompakt auch auf schmalen Viewports. */}
                <dl className="grid grid-cols-2 gap-3 mt-4 text-sm" data-testid="ea-nutzungseinlage-beleg-detail-values">
                    <div>
                        <dt className="opacity-70"><Trans>Theoretische AfA</Trans></dt>
                        <dd className="font-medium">{cents(plan.theoretical_depreciation_cents ?? plan.depreciation_cents)}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Betriebliche Nutzung</Trans></dt>
                        <dd className="font-medium">
                            {plan.usage_percent === null ? '—' : `${plan.usage_percent} %`}
                        </dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Beleg der Nutzungseinlage</Trans></dt>
                        <dd className="font-medium">{cents(plan.nutzungseinlage_beleg_cents)}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Erstellt am</Trans></dt>
                        <dd className="font-medium">{createdAtDisplay}</dd>
                    </div>
                </dl>

                {/* NE-05: Vorschauhöhe am Viewport statt fester 512 px —
                    kein verschachteltes Scrollen auf 390-px-Handys. */}
                <iframe
                    src={previewUrl}
                    title={t`Vorschau des Belegs der Nutzungseinlage ${previewLabel}`}
                    className="mt-4 h-[50dvh] w-full rounded-box border border-base-300"
                    data-testid="ea-nutzungseinlage-beleg-detail-preview"
                />
                <p className="text-sm opacity-70 mt-2">
                    <Trans>Die Vorschau wird direkt vom Portal geladen und nicht im Browser gespeichert.</Trans>
                </p>

                {onEdit && (
                    <div className="form-actions mt-6">
                        <button type="button" className="btn btn-primary" onClick={onEdit}
                            data-testid="ea-nutzungseinlage-beleg-detail-edit">
                            <Trans>Bearbeiten</Trans>
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

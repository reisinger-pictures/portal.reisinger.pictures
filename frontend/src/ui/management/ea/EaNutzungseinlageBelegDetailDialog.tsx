import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro } from '../../../logic/formatCurrency';
import type { EaAsset, EaPlanYear } from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { nutzungseinlageBelegPreviewUrl } from './nutzungseinlageBelegPreview';

const cents = (value: number | null | undefined): string =>
    (value === null || value === undefined ? '—' : formatEuro(value / 100));

export interface EaNutzungseinlageBelegDetailDialogProps {
    asset: EaAsset;
    plan: EaPlanYear;
    onClose: () => void;
    /** Explicit opt-in to the existing Beleg der Nutzungseinlage form; never opened implicitly. */
    onEdit: () => void;
}

/**
 * Read-only detail view of a generated Beleg der Nutzungseinlage. The status cell stays a
 * short badge; the details and the PDF preview live here, and the edit form is
 * only reached through the explicit „Bearbeiten" action.
 */
export default function EaNutzungseinlageBelegDetailDialog({
    asset,
    plan,
    onClose,
    onEdit,
}: EaNutzungseinlageBelegDetailDialogProps) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const previewUrl = nutzungseinlageBelegPreviewUrl(asset, plan);
    const createdAt = plan.nutzungseinlage_beleg_created_at?.slice(0, 10) ?? '—';
    const assetName = asset.name;
    const planYear = plan.year;
    const nutzungseinlageBelegNo = plan.nutzungseinlage_beleg_no ?? '';
    const previewLabel = plan.nutzungseinlage_beleg_no ?? assetName;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-nutzungseinlage-beleg-detail-title"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl"
                 data-testid="ea-nutzungseinlage-beleg-detail-dialog">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-nutzungseinlage-beleg-detail-title" className="text-xl font-semibold">
                            <Trans>Beleg der Nutzungseinlage {nutzungseinlageBelegNo}</Trans>
                        </h2>
                        <p className="text-sm opacity-70">
                            <Trans>{assetName} · Jahr {planYear}</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-circle btn-ghost btn-sm" onClick={onClose}
                        aria-label={t`Schließen`}>
                        <span aria-hidden="true">✕</span>
                    </button>
                </div>

                <p className="text-sm mt-4">
                    <Trans>Nur Ansicht. Der Beleg der Nutzungseinlage dokumentiert die private Nutzung; er ist keine Ausgabe und verändert den Gewinn nicht.</Trans>
                </p>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4 text-sm" data-testid="ea-nutzungseinlage-beleg-detail-values">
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
                        <dd className="font-medium">{createdAt}</dd>
                    </div>
                </dl>

                <iframe
                    src={previewUrl}
                    title={t`Vorschau des Belegs der Nutzungseinlage ${previewLabel}`}
                    className="mt-4 h-128 w-full rounded-box border border-base-300"
                    data-testid="ea-nutzungseinlage-beleg-detail-preview"
                />
                <p className="text-sm opacity-70 mt-2">
                    <Trans>Die Vorschau wird direkt vom Portal geladen und nicht im Browser gespeichert.</Trans>
                </p>

                <div className="flex flex-wrap justify-end gap-2 mt-6">
                    <button type="button" className="btn btn-primary" onClick={onEdit}
                        data-testid="ea-nutzungseinlage-beleg-detail-edit">
                        <Trans>Bearbeiten</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

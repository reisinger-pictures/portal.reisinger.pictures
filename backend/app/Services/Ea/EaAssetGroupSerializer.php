<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaDocument;

/**
 * EAR · Lesemodell einer Anlagegruppe (Portal #57, #59).
 *
 * Belege werden transitiv aus den verknüpften Gütern abgeleitet; es gibt
 * keinen group↔document-Store. Die Antwort enthält nur Metadaten, nie Dateipfade.
 */
final class EaAssetGroupSerializer
{
    /**
     * @return array<string, mixed>
     */
    public function serialize(EaAssetGroup $group): array
    {
        return [
            'id' => (int) $group->id,
            'name' => $group->name,
            'business_share' => (int) $group->business_share,
            'scope' => (int) $group->business_share <= 50 ? 'nutzungseinlage' : 'business',
            'asset_ids' => $group->assets->map(fn (EaAsset $asset): int => (int) $asset->id)->values()->all(),
            'assets' => $group->assets->map(fn (EaAsset $asset): array => [
                'id' => (int) $asset->id,
                'name' => $asset->name,
                'invoice_no' => $asset->invoice_no,
                'cost_cents' => (int) $asset->cost_cents,
            ])->values()->all(),
            // Portal #59/D-90: transitiv über die Mitglieder.
            'document_ids' => $group->documentIds(),
            'documents' => $group->documents()->map(fn (EaDocument $document): array => [
                'id' => (int) $document->id,
                'receipt_no' => $document->receipt_no,
                'original_name' => $document->original_name,
            ])->values()->all(),
            'years' => $group->years->map(fn ($year): array => [
                'year' => (int) $year->year,
                'nutzungseinlage_beleg_no' => $year->nutzungseinlage_beleg_no,
                'nutzungseinlage_beleg_cents' => $year->nutzungseinlage_beleg_cents === null ? null : (int) $year->nutzungseinlage_beleg_cents,
                'usage_percent' => $year->usage_percent === null ? null : (int) $year->usage_percent,
                // D-133/V091: die eine AfA-Buchung dieses Gruppenjahrs.
                'ea_entry_id' => $year->ea_entry_id === null ? null : (int) $year->ea_entry_id,
                'booked_at' => $year->booked_at?->toIso8601String(),
            ])->values()->all(),
        ];
    }
}

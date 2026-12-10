<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Reference\EaYear;
use App\Exceptions\EaDocumentPositionException;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * EAR · Beleg-Positionen: Split und Merge sind zwei Richtungen derselben
 * Verknüpfung (Portal #59, D-90).
 *
 * Eine Position ist eine angereicherte Zeile der bestehenden Pivot
 * `ea_asset_documents`; es gibt keine zweite Wahrheitsquelle. Der Split
 * legt je Position ein eigenes Anlagegut an und benutzt dafür exakt denselben
 * Anlagepfad wie `/assets`. Der Merge ordnet alle mit den Belegen verknüpften
 * Güter einer bestehenden Gruppe zu (eine Abrechnungseinheit je D-89).
 * Alle Geldbeträge sind ganze Cent, alle Abfragen brand-scoped.
 */
final class EaDocumentPositionService
{
    private const METHODS = [DepreciationCalculator::METHOD_LINEAR, DepreciationCalculator::METHOD_DEGRESSIVE];

    public function __construct(
        private readonly EaAssetCreationService $creationService,
        private readonly EaAssetGroupService $groupService,
    ) {}

    /**
     * Reine Allokationsarithmetik: ganze Cent, kein Runden, kein Restverlust.
     * Ein Restbetrag ist zulässig; eine Überschreitung des Belegbetrags nicht.
     *
     * @param  list<array<string, mixed>>  $positions
     * @return array{allocated_cents: int, remaining_cents: int|null}
     */
    public function allocationTotals(array $positions, ?int $totalCents, bool $enforce = true): array
    {
        $allocated = 0;

        foreach ($positions as $position) {
            $amount = $position['amount_cents'] ?? null;
            if ($amount === null) {
                continue;
            }

            $allocated += (int) $amount;
        }

        if ($enforce && $totalCents !== null && $allocated > $totalCents) {
            throw new EaDocumentPositionException(EaDocumentPositionException::OVER_ALLOCATION_MESSAGE);
        }

        return [
            'allocated_cents' => $allocated,
            'remaining_cents' => $totalCents === null ? null : $totalCents - $allocated,
        ];
    }

    /**
     * Ein Beleg → N Anlagegüter (#397).
     *
     * Jede Position legt entweder ein neues Gut an (Bruttobetrag der Position
     * ist dessen Anschaffungswert) oder verknüpft einen Teilbetrag mit einem
     * bestehenden Gut (`asset_id`; dessen Anschaffungswert bleibt manuell
     * bestätigt und unverändert). Optional entsteht im selben Schritt — in
     * derselben Transaktion — eine neue Gruppe für alle Positionsgüter:
     * schlägt die Gruppenbildung fehl, hinterlässt der Split nichts (atomar).
     * Die Summe der Teilbeträge darf den Belegbetrag nie überschreiten (422);
     * ein Rest bleibt als `remaining_cents` sichtbar (Teilbetrag, #397/5).
     *
     * @param  list<array<string, mixed>>  $positions
     * @param  array{name?: mixed, business_share?: mixed}|null  $groupSpec  neue Gruppe (Name + Anteil) oder null
     * @return list<EaAssetDocument>
     */
    public function createPositions(EaDocument $document, array $positions, ?int $totalCents, ?array $groupSpec = null): array
    {
        if ($this->hasPositions($document)) {
            throw new EaDocumentPositionException(EaDocumentPositionException::DOUBLE_SPLIT_MESSAGE);
        }

        if ($this->isSignedMonthly($document)) {
            throw new EaDocumentPositionException(EaDocumentPositionException::SIGNED_MONTHLY_MESSAGE);
        }

        if ($positions === []) {
            throw new EaDocumentPositionException('Ein Beleg benötigt mindestens eine Position.');
        }

        $group = $groupSpec === null ? null : $this->validateGroupSpec($groupSpec);

        // Ein bestehendes Gut je Beleg nur einmal (Pivot ist je Gut eindeutig);
        // die Wiederholung wird sichtbar abgewiesen statt still verworfen.
        $seenAssetIds = [];
        foreach ($positions as $position) {
            $assetId = $position['asset_id'] ?? null;
            if ($assetId !== null) {
                if (isset($seenAssetIds[(int) $assetId])) {
                    throw new EaDocumentPositionException(EaDocumentPositionException::DUPLICATE_ASSET_POSITION_MESSAGE);
                }
                $seenAssetIds[(int) $assetId] = true;
            }
        }

        $total = $totalCents ?? ($document->total_cents === null ? null : (int) $document->total_cents);
        $this->allocationTotals($positions, $total);

        // Bestehende Güter vorab brand-scoped auflösen: ein fremdes Gut ist
        // hier kein Treffer (der Controller antwortet fremden IDs mit 404,
        // unbekannten mit derselben deutschen 422 wie hier).
        $existingAssets = [];
        foreach ($seenAssetIds as $assetId => $unused) {
            $asset = EaAsset::forCurrentBrand()->find($assetId);
            if ($asset === null) {
                throw new EaDocumentPositionException('Das gewählte Anlagegut wurde nicht gefunden.');
            }
            if ($group !== null) {
                try {
                    $this->groupService->assertAssignable($asset);
                } catch (InvalidArgumentException $exception) {
                    throw new EaDocumentPositionException(EaDocumentPositionException::BOOKED_MESSAGE, 0, $exception);
                }
                if ($asset->ea_asset_group_id !== null) {
                    $this->assertGroupMutable(EaAssetGroup::forCurrentBrand()->findOrFail($asset->ea_asset_group_id));
                }
            }
            $existingAssets[$assetId] = $asset;
        }

        return DB::transaction(function () use ($document, $positions, $totalCents, $group, $existingAssets): array {
            $created = [];
            $positionAssets = [];
            $ordinal = 1;
            $supplierInvoiceNo = $this->supplierInvoiceNumber($document);

            foreach ($positions as $position) {
                $validated = $this->validatePosition($position);
                $actualOrdinal = $validated['ordinal'] ?? $ordinal;

                if ($validated['asset_id'] !== null) {
                    // Teilbetrag auf ein bestehendes Gut (D-85): der Beleg ist
                    // Nachweis; Anschaffungswert und Plan des Guts bleiben
                    // unverändert (manuell bestätigt, #397/5).
                    $asset = $existingAssets[$validated['asset_id']];
                    if (EaAssetDocument::forCurrentBrand()
                        ->where('ea_asset_id', $asset->id)
                        ->where('ea_document_id', $document->id)
                        ->exists()) {
                        throw new EaDocumentPositionException('Dieses Anlagegut ist mit dem Beleg bereits verknüpft.');
                    }
                } else {
                    // Der Positionsschlüssel bleibt über Trennen/Wiedergruppieren
                    // stabil und hält Entnahmen bei gemeinsamer Belegnummer getrennt.
                    $positionKey = sprintf('%d-%d', $document->id, $actualOrdinal);

                    $asset = $this->creationService->create([
                        'brand' => BrandRegistry::currentId(),
                        'name' => $validated['name'],
                        // #211: die interne Belegnummer vergibt der Anlagepfad; die
                        // Nummer des Quellbelegs ist höchstens die Lieferantennummer.
                        'supplier_invoice_no' => $supplierInvoiceNo,
                        'supplier' => sprintf('Beleg #%d', $document->id),
                        'purchase_date' => $this->purchaseDate($document),
                        'cost_cents' => $validated['amount_cents'],
                        'useful_life_years' => $validated['useful_life_years'],
                        'business_share' => $validated['business_share'],
                        'scope' => $validated['business_share'] <= 50 ? 'nutzungseinlage' : 'business',
                        'method' => $validated['method'],
                        'degressive_rate' => $validated['degressive_rate'],
                        'ea_asset_group_id' => null,
                    ], null, $positionKey);
                }

                $positionAssets[] = $asset;
                $created[] = EaAssetDocument::create([
                    'brand' => BrandRegistry::currentId(),
                    'ea_asset_id' => $asset->id,
                    'ea_document_id' => $document->id,
                    'label' => $validated['label'],
                    'amount_cents' => $validated['amount_cents'],
                    'ordinal' => $actualOrdinal,
                ]);

                $ordinal++;
            }

            $createdGroup = null;
            if ($group !== null) {
                // Atomarer Zweischritt in einer Transaktion: Güter + Gruppe +
                // Zuordnungen oder nichts davon (#397 Persistenz).
                $createdGroup = EaAssetGroup::create([
                    'brand' => BrandRegistry::currentId(),
                    'name' => $group['name'],
                    'business_share' => $group['business_share'],
                ]);
                $affectedGroupIds = $this->linkAssetsToGroup($positionAssets, $createdGroup);
                $this->groupService->sync($createdGroup->refresh());
                foreach (array_keys($affectedGroupIds) as $affectedGroupId) {
                    $affected = EaAssetGroup::forCurrentBrand()->find($affectedGroupId);
                    if ($affected !== null) {
                        $this->groupService->sync($affected->refresh());
                    }
                }
            }

            if ($totalCents !== null) {
                $document->update(['total_cents' => $totalCents]);
            }

            $this->audit('positions_created', $document, [
                'count' => count($created),
                'allocated_cents' => $this->allocationTotals($positions, null)['allocated_cents'],
                'group_id' => $createdGroup?->id,
                'group_name' => $createdGroup?->name,
            ]);

            return $created;
        });
    }

    /** Entfernt NUR die Pivot-Zeile; das Gut und seine Buchung bleiben. */
    public function deletePosition(int $pivotId): void
    {
        $pivot = EaAssetDocument::forCurrentBrand()->findOrFail($pivotId);
        $document = EaDocument::forCurrentBrand()->findOrFail($pivot->ea_document_id);

        DB::transaction(function () use ($pivot, $document, $pivotId): void {
            $assetId = (int) $pivot->ea_asset_id;
            $pivot->delete();

            $this->audit('position_deleted', $document, [
                'position_id' => $pivotId,
                'asset_id' => $assetId,
            ]);
        });
    }

    /**
     * N Belege → eine bestehende Gruppe (oder das Lösen dieser Zuordnung).
     * Die Verknüpfung bleibt transitiv über die Mitgliedsgüter (D-89/D-90).
     */
    public function assignGroup(EaDocument $document, ?int $groupId): void
    {
        $this->assignDocumentsToGroup([$document], $groupId, null);
    }

    /**
     * N Belege → 1 Gruppe atomar (#397, n→n): alle mit den Belegen verknüpften
     * Güter (über die Pivot, D-85) bilden eine Abrechnungseinheit. Ziel ist
     * eine bestehende Gruppe, eine im selben Schritt neu angelegte Gruppe
     * (`$newGroupSpec`) oder `null` (Lösung). Scheitert ein Beleg oder Gut,
     * hinterlässt der Schritt nichts — auch keine neue Gruppe.
     *
     * @param  list<EaDocument>  $documents
     * @param  array{name?: mixed, business_share?: mixed}|null  $newGroupSpec
     */
    public function assignDocumentsToGroup(array $documents, ?int $groupId, ?array $newGroupSpec): ?EaAssetGroup
    {
        if ($documents === []) {
            throw new EaDocumentPositionException('Mindestens ein Beleg wird benötigt.');
        }
        foreach ($documents as $document) {
            if ($this->isSignedMonthly($document)) {
                throw new EaDocumentPositionException(EaDocumentPositionException::SIGNED_MONTHLY_MESSAGE);
            }
        }
        $group = $newGroupSpec === null ? null : $this->validateGroupSpec($newGroupSpec);
        if ($group !== null && $groupId !== null) {
            throw new EaDocumentPositionException(EaDocumentPositionException::GROUP_SPEC_MESSAGE);
        }

        $assetIds = EaAssetDocument::forCurrentBrand()
            ->whereIn('ea_document_id', array_map(static fn (EaDocument $document): int => (int) $document->id, $documents))
            ->pluck('ea_asset_id')
            ->unique()
            ->values()
            ->all();
        $assets = EaAsset::forCurrentBrand()->whereIn('id', $assetIds)->orderBy('id')->get()->all();

        if ($assets === []) {
            throw new EaDocumentPositionException(EaDocumentPositionException::NO_LINKED_ASSET_MESSAGE);
        }

        return DB::transaction(function () use ($documents, $assets, $groupId, $group): ?EaAssetGroup {
            // D-89 fail closed: jede Gruppe, deren Mitgliedschaft sich ändert,
            // muss frei von gebuchten Jahren sein — beim Zuordnen die Zielgruppe,
            // beim Trennen und beim Gruppenwechsel auch die verlassenen Gruppen.
            $target = $groupId === null ? null : EaAssetGroup::forCurrentBrand()->findOrFail($groupId);
            if ($target !== null) {
                $this->assertGroupMutable($target);
            }

            $affectedGroupIds = $this->affectedGroupIds($assets, $target?->id);
            foreach (array_keys($affectedGroupIds) as $affectedGroupId) {
                $this->assertGroupMutable(EaAssetGroup::forCurrentBrand()->findOrFail($affectedGroupId));
            }

            if ($group !== null) {
                $target = EaAssetGroup::create([
                    'brand' => BrandRegistry::currentId(),
                    'name' => $group['name'],
                    'business_share' => $group['business_share'],
                ]);
            }

            if ($target !== null) {
                $this->linkAssetsToGroup($assets, $target);
            } else {
                $this->detachAssetsFromGroups($assets);
            }

            foreach (array_keys($affectedGroupIds) as $affectedGroupId) {
                if ($target !== null && (int) $target->id === $affectedGroupId) {
                    continue;
                }
                $affected = EaAssetGroup::forCurrentBrand()->find($affectedGroupId);
                if ($affected !== null) {
                    $this->groupService->sync($affected->refresh());
                }
            }

            if ($target !== null) {
                $this->groupService->sync($target->refresh());
            }

            $assetIdList = array_map(static fn (EaAsset $asset): int => (int) $asset->id, $assets);
            foreach ($documents as $document) {
                $this->audit($target === null ? 'group_detached' : 'group_assigned', $document, [
                    'group_id' => $target?->id,
                    'group_name' => $target?->name,
                    'asset_ids' => $assetIdList,
                    'document_ids' => array_map(static fn (EaDocument $entry): int => (int) $entry->id, $documents),
                ]);
            }

            return $target;
        });
    }

    /**
     * Bringt die Güter in die Zielgruppe (D-89): alte Gruppenzugehörigkeit wird
     * kurz als Einzelgut wiederhergestellt, dann die Einzelabrechnung entfernt
     * und der Gruppenanteil wirksam (Scope folgt dem Gruppenanteil).
     *
     * @param  list<EaAsset>  $assets
     * @return array<int, true> die verlassenen Gruppen-IDs
     */
    private function linkAssetsToGroup(array $assets, EaAssetGroup $group): array
    {
        foreach ($assets as $asset) {
            try {
                $this->groupService->assertAssignable($asset);
            } catch (InvalidArgumentException $exception) {
                throw new EaDocumentPositionException(EaDocumentPositionException::BOOKED_MESSAGE, 0, $exception);
            }
        }

        $affectedGroupIds = [];
        foreach ($assets as $asset) {
            if ((int) $asset->ea_asset_group_id === (int) $group->id) {
                continue;
            }

            if ($asset->ea_asset_group_id !== null) {
                $affectedGroupIds[(int) $asset->ea_asset_group_id] = true;
                $asset->update(['ea_asset_group_id' => null]);
                // Ein Wechsel zwischen Gruppen stellt kurz die
                // Einzelbuchung wieder her; die Dienste sind idempotent.
                $this->groupService->restoreIndividualBookkeeping($asset);
            }

            $this->groupService->removeIndividualBookkeeping($asset);
            $asset->update([
                'ea_asset_group_id' => $group->id,
                'scope' => (int) $group->business_share <= 50 ? 'nutzungseinlage' : 'business',
            ]);
        }

        return $affectedGroupIds;
    }

    /**
     * @param  list<EaAsset>  $assets
     * @return array<int, true> die verlassenen Gruppen-IDs
     */
    private function detachAssetsFromGroups(array $assets): array
    {
        $affectedGroupIds = [];
        foreach ($assets as $asset) {
            if ($asset->ea_asset_group_id === null) {
                continue;
            }

            $affectedGroupIds[(int) $asset->ea_asset_group_id] = true;
            $asset->update([
                'ea_asset_group_id' => null,
                'scope' => (int) $asset->business_share <= 50 ? 'nutzungseinlage' : 'business',
            ]);
            $this->groupService->restoreIndividualBookkeeping($asset);
        }

        return $affectedGroupIds;
    }

    /**
     * @param  list<EaAsset>  $assets
     * @return array<int, true>
     */
    private function affectedGroupIds(array $assets, ?int $targetGroupId): array
    {
        $affected = [];
        foreach ($assets as $asset) {
            if ($asset->ea_asset_group_id === null || (int) $asset->ea_asset_group_id === $targetGroupId) {
                continue;
            }
            $affected[(int) $asset->ea_asset_group_id] = true;
        }

        return $affected;
    }

    /**
     * @param  array{name?: mixed, business_share?: mixed}  $spec
     * @return array{name: string, business_share: int}
     */
    private function validateGroupSpec(array $spec): array
    {
        $name = $spec['name'] ?? null;
        $share = $spec['business_share'] ?? null;
        if (! is_string($name) || trim($name) === '' || mb_strlen(trim($name)) > 190
            || ! is_int($share) || $share < 0 || $share > 100 || $share % 5 !== 0) {
            throw new EaDocumentPositionException(EaDocumentPositionException::GROUP_SPEC_MESSAGE);
        }

        return ['name' => trim($name), 'business_share' => $share];
    }

    /**
     * #397/#398: eine signierte Monatsbericht-PDF (Namen `Monatsbericht-…` oder
     * Altname `Berichtigung-monthly-…`, mit gespeicherter signierter Fassung)
     * ist der Monatsnachweis und wird nie zum Anlagegut oder Gruppenmitglied.
     */
    public function isSignedMonthly(EaDocument $document): bool
    {
        $isMonthlyName = preg_match('/(Monatsbericht|Berichtigung-monthly)-\d{4}-\d{1,2}(?!\d)/i', (string) $document->original_name) === 1;

        return $isMonthlyName && $document->signed_storage_path !== null;
    }

    /**
     * #397: editierbarer Gruppenname-Vorschlag aus der gedruckten Rechnung
     * (Belegnummer bzw. Dateiname) plus Zeitraum. Ein Lieferantenname wird am
     * Beleg nicht strukturiert gespeichert und daher nicht erfunden.
     */
    public function suggestedGroupName(EaDocument $document): string
    {
        $base = $document->receipt_no !== null && trim((string) $document->receipt_no) !== ''
            ? trim((string) $document->receipt_no)
            : preg_replace('/\.[^.]+$/', '', (string) $document->original_name) ?? (string) $document->original_name;
        $period = $document->year === null
            ? ''
            : sprintf(' %04d-%02d', (int) $document->year, $document->month === null ? 1 : (int) $document->month);

        return mb_substr(trim($base.$period), 0, 190);
    }

    private function assertGroupMutable(EaAssetGroup $group): void
    {
        try {
            $this->groupService->assertGroupMutable($group);
        } catch (InvalidArgumentException $exception) {
            throw new EaDocumentPositionException($exception->getMessage(), 0, $exception);
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function serializeDocument(EaDocument $document): array
    {
        $rows = EaAssetDocument::forCurrentBrand()
            ->where('ea_document_id', $document->id)
            ->orderBy('ordinal')
            ->orderBy('id')
            ->get();
        $assets = EaAsset::forCurrentBrand()
            ->whereIn('id', $rows->pluck('ea_asset_id'))
            ->get()
            ->keyBy('id');

        $positions = [];
        foreach ($rows as $row) {
            // Reine D-85-Verknüpfungen ohne Positionsdaten bleiben unsichtbar.
            if ($row->label === null && $row->amount_cents === null && $row->ordinal === null) {
                continue;
            }

            $asset = $assets->get($row->ea_asset_id);
            $positions[] = [
                'id' => (int) $row->id,
                'asset_id' => (int) $row->ea_asset_id,
                'asset_name' => $asset?->name,
                'asset_group_id' => $asset?->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id,
                'label' => $row->label,
                'amount_cents' => $row->amount_cents === null ? null : (int) $row->amount_cents,
                'ordinal' => $row->ordinal === null ? null : (int) $row->ordinal,
            ];
        }

        $totals = $this->allocationTotals($positions, $document->total_cents, false);

        // #397: dieselbe Datei darf mehrere Güter belegen (D-123/geteilte
        // Belege) — die verknüpften Güter und ihre Gruppen werden sichtbar
        // ausgeliefert, statt die Doppelzuordnung still zu verbergen.
        $groupIds = $assets->pluck('ea_asset_group_id')
            ->filter(static fn (mixed $groupId): bool => $groupId !== null)
            ->unique()
            ->map(static fn (mixed $groupId): int => (int) $groupId)
            ->values()
            ->all();

        // `storage_path` und `signed_storage_path` verlassen die API nie.
        return [
            'id' => (int) $document->id,
            'receipt_no' => $document->receipt_no,
            'original_name' => $document->original_name,
            'total_cents' => $document->total_cents === null ? null : (int) $document->total_cents,
            'allocated_cents' => $totals['allocated_cents'],
            'remaining_cents' => $totals['remaining_cents'],
            'asset_ids' => $assets->keys()->map(static fn (mixed $id): int => (int) $id)->values()->all(),
            'group_ids' => $groupIds,
            'suggested_group_name' => $this->suggestedGroupName($document),
            'positions' => $positions,
        ];
    }

    private function hasPositions(EaDocument $document): bool
    {
        return EaAssetDocument::forCurrentBrand()
            ->where('ea_document_id', $document->id)
            ->where(static function ($query): void {
                $query->whereNotNull('label')
                    ->orWhereNotNull('amount_cents')
                    ->orWhereNotNull('ordinal');
            })
            ->exists();
    }

    /**
     * @param  array<string, mixed>  $position
     * @return array<string, mixed>
     */
    private function validatePosition(array $position): array
    {
        // #397: mit `asset_id` ist die Position ein Teilbetrag auf ein
        // bestehendes Gut — Name/Anteil/Lebensdauer/Methode entfallen und
        // werden nicht erfunden; ohne `asset_id` entsteht ein neues Gut.
        $assetId = $position['asset_id'] ?? null;
        if ($assetId !== null && (! is_int($assetId) || $assetId < 1)) {
            throw new EaDocumentPositionException('Das gewählte Anlagegut wurde nicht gefunden.');
        }
        $isExisting = $assetId !== null;

        $name = $position['name'] ?? null;
        if (! $isExisting && (! is_string($name) || trim($name) === '')) {
            throw new EaDocumentPositionException('Jede Position benötigt einen Namen.');
        }

        $amount = $position['amount_cents'] ?? null;
        if (! is_int($amount) || $amount <= 0) {
            throw new EaDocumentPositionException('Der Positionsbetrag muss ein positiver Betrag in Euro sein.');
        }

        $share = $position['business_share'] ?? null;
        if (! $isExisting && (! is_int($share) || $share < 0 || $share > 100 || $share % 5 !== 0)) {
            throw new EaDocumentPositionException('Der Betriebsanteil muss 0–100 in 5-%-Schritten sein.');
        }

        $life = $position['useful_life_years'] ?? null;
        if (! $isExisting && (! is_int($life) || $life < 1 || $life > 50)) {
            throw new EaDocumentPositionException('Die Nutzungsdauer muss 1–50 Jahre betragen.');
        }

        $method = $position['method'] ?? null;
        if (! $isExisting && ! in_array($method, self::METHODS, true)) {
            throw new EaDocumentPositionException('Die AfA-Methode muss linear oder degressiv sein.');
        }

        $label = $position['label'] ?? null;
        if ($label !== null && ! is_string($label)) {
            throw new EaDocumentPositionException('Das Positionslabel muss eine Zeichenkette sein.');
        }

        $ordinal = $position['ordinal'] ?? null;
        if ($ordinal !== null && (! is_int($ordinal) || $ordinal < 0)) {
            throw new EaDocumentPositionException('Die Positionsreihenfolge muss eine nichtnegative ganze Zahl sein.');
        }

        $rate = $position['degressive_rate'] ?? null;
        if ($rate !== null && (! is_int($rate) || $rate < 100 || $rate > 3000)) {
            throw new EaDocumentPositionException('Der degressive Satz muss zwischen 100 und 3000 Basispunkten liegen.');
        }

        return [
            'asset_id' => $isExisting ? $assetId : null,
            'name' => $isExisting ? null : $name,
            'label' => $label,
            'amount_cents' => $amount,
            'business_share' => $isExisting ? null : $share,
            'useful_life_years' => $isExisting ? null : $life,
            'method' => $isExisting ? null : $method,
            'degressive_rate' => $isExisting ? null : $rate,
            'ordinal' => $ordinal,
        ];
    }

    private function purchaseDate(EaDocument $document): string
    {
        $year = $document->year === null ? EaYear::currentOrLast() : (int) $document->year;
        $month = $document->month === null ? 1 : (int) $document->month;

        return sprintf('%04d-%02d-15', $year, max(1, min(12, $month)));
    }

    /**
     * #211: der Belegnummernkreis `ANG-` gehört ausschließlich zum Anlagepfad.
     * Trägt ein Quellbeleg selbst eine ANG-Nummer (z. B. die Entnahme eines
     * bereits aufgeteilten Guts), wird sie nicht als Lieferantennummer weiter-
     * getragen. Alle anderen Belegnummern bleiben als Freitext erhalten.
     */
    private function supplierInvoiceNumber(EaDocument $document): ?string
    {
        $receiptNo = $document->receipt_no ?? sprintf('BD-%d', $document->id);

        return str_starts_with(mb_strtoupper(trim($receiptNo), 'UTF-8'), 'ANG-')
            ? null
            : $receiptNo;
    }

    /**
     * @param  array<string, mixed>  $extra
     */
    private function audit(string $action, EaDocument $document, array $extra = []): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_document',
            'subject_id' => $document->id,
            'payload' => array_merge([
                // Der Buchungsmonat kommt vom Beleg, nicht vom Änderungsdatum:
                // Positions- und Gruppenaktionen tragen sonst kein Datum.
                'year' => $document->year === null ? null : (int) $document->year,
                'month' => $document->month === null ? null : (int) $document->month,
                'receipt_no' => $document->receipt_no,
                'total_cents' => $document->total_cents,
                'description' => match ($action) {
                    'positions_created' => 'Belegpositionen angelegt.',
                    'position_deleted' => 'Belegposition gelöscht.',
                    'group_assigned' => 'Anlagegruppe zugeordnet.',
                    'group_detached' => 'Anlagegruppe getrennt.',
                    default => '',
                },
            ], $extra),
        ]);
    }
}

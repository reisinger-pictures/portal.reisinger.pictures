<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAuditLog;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaAssetGroupSerializer;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaMonthDirtyService;
use App\Support\BrandRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * EAR · Anlagegruppen (Portal #57).
 *
 * Eine Gruppe bündelt mehrere Anlagegüter zu einer Abrechnungseinheit. Belege
 * bleiben an den einzelnen Gütern; die Gruppe trägt nur den Betriebsanteil und
 * erzeugt eine Entnahme bzw. einen Beleg der Nutzungseinlage je Jahr.
 */
class EaAssetGroupController extends Controller
{
    public function __construct(
        private readonly EaAssetGroupService $service,
        private readonly EaAssetGroupSerializer $serializer,
        private readonly EaAssetCreationService $creationService,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {}

    public function index(): JsonResponse
    {
        $groups = EaAssetGroup::forCurrentBrand()
            ->with(['assets', 'years'])
            ->orderBy('name')
            ->get()
            ->map(fn (EaAssetGroup $group): array => $this->serializer->serialize($group));

        return response()->json(['groups' => $groups]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $this->validateGroup($request);

        $group = DB::transaction(function () use ($data): EaAssetGroup {
            $group = EaAssetGroup::create(array_merge($data, ['brand' => BrandRegistry::currentId()]));
            $this->service->sync($group);
            $this->audit('group_created', $group, [], ['business_share' => null, 'cost_cents' => 0]);

            return $group;
        });

        return response()->json(['group' => $this->serializer->serialize($group->refresh())], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $group = EaAssetGroup::forCurrentBrand()->findOrFail($id);
        $data = $this->validateGroup($request, $group->id);

        // D-136: eine reine Anteilsänderung ist nach dem Abschluss erlaubt. Sie
        // schreibt keine gebuchten Gruppenjahre und keine gebuchten Buchungen
        // um, sondern markiert die betroffenen Monate dirty und wird im Audit
        // mit ihrer Buchungswirkung erfasst. Jede andere Änderung (Name,
        // Mitgliedschaft, Löschen) bleibt bei gebuchten Jahren unaufhebbar
        // gesperrt.
        if ((string) $data['name'] !== (string) $group->name) {
            $blocked = $this->blockedByBookedYear([$group]);
            if ($blocked !== null) {
                return $blocked;
            }
        }

        // Alte Werte vor dem Update sichern. Gebuchte Zeilen werden nicht
        // umgeschrieben; nur die Audit-Zuordnung nach Buchungswirkung ändert
        // sich.
        $previous = [
            'business_share' => (int) $group->business_share,
            'cost_cents' => (int) $group->assets()->sum('cost_cents'),
        ];

        $affectedMonths = [];
        DB::transaction(function () use ($group, $data, $previous, &$affectedMonths): void {
            $group->update($data);
            $group = $group->refresh();
            // D-89: der geänderte Gruppenanteil überschreibt den eigenen
            // Anteil der Mitglieder — auch für den Scope. Bei gebuchten
            // Jahren betrifft das nur den Stammdatensatz; die gebuchten
            // Jahreszeilen bleiben unverändert.
            $scope = (int) $group->business_share <= 50 ? 'nutzungseinlage' : 'business';
            foreach ($group->assets as $member) {
                $member->update(['scope' => $scope]);
                // Gebuchte Jahre bleiben unberührt; nur offene Planzeilen
                // folgen dem neuen Gruppenanteil.
                $this->creationService->recalculateUnbookedPlanShares($member);
                // D-93: wird das Mitglied durch den neuen Anteil privat, so
                // wird sein degressiver Plan automatisch linear (kein neuer
                // Übergangs-Endpunkt). Auch hier bleiben gebuchte Jahre final.
                $this->creationService->convertUnbookedPlanToLinear($member);
            }
            $this->service->sync($group);
            $affectedMonths = $this->audit('group_updated', $group, [], $previous);
        });

        // D-136: die Dirty-Markierung folgt ausschließlich den Monaten der
        // Buchungswirkung aus dem geschriebenen Audit-Payload. Einzige Quelle
        // ist `affected_months`: NV → Dezember, AV → Januar des Folgejahrs,
        // unterjährig zusätzlich der Änderungsmonat. Es gibt bewusst keinen
        // Dezember für Betriebsgruppen, nur weil eine AfA im Dezember gebucht
        // wurde — die Berichtigung dieses Monats hätte keine Änderung.
        if ((int) $previous['business_share'] !== (int) $data['business_share']) {
            foreach ($affectedMonths as $month) {
                $this->dirty->markDirty(
                    (int) $month['year'],
                    (int) $month['month'],
                    'api.management.ea.asset-groups.update',
                    'ea_asset_group',
                    (int) $group->id,
                    $affectedMonths,
                );
            }
        }

        return response()->json(['group' => $this->serializer->serialize($group->refresh())]);
    }

    public function assign(Request $request, int $id): JsonResponse
    {
        $group = EaAssetGroup::forCurrentBrand()->findOrFail($id);
        $data = $request->validate([
            'asset_id' => ['required', 'integer', Rule::exists('ea_assets', 'id')->where('brand', BrandRegistry::currentId())],
        ]);
        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $data['asset_id']);

        try {
            $this->service->assertAssignable($asset);
        } catch (\InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        // Auch die Gruppe, die das Gut verlässt, ist von der Mitgliedschaft
        // betroffen und darf keine gebuchten Jahre enthalten.
        $affected = [$group];
        if ($asset->ea_asset_group_id !== null && (int) $asset->ea_asset_group_id !== $group->id) {
            $old = EaAssetGroup::forCurrentBrand()->find((int) $asset->ea_asset_group_id);
            if ($old !== null) {
                $affected[] = $old;
            }
        }
        $blocked = $this->blockedByBookedYear($affected);
        if ($blocked !== null) {
            return $blocked;
        }

        $previous = [
            'business_share' => (int) $group->business_share,
            'cost_cents' => (int) $group->assets()->sum('cost_cents'),
        ];

        DB::transaction(function () use ($group, $asset, $previous): void {
            if ($asset->ea_asset_group_id !== null && (int) $asset->ea_asset_group_id !== $group->id) {
                $old = EaAssetGroup::forCurrentBrand()->find($asset->ea_asset_group_id);
                $asset->update([
                    'ea_asset_group_id' => null,
                    'scope' => (int) $asset->business_share <= 50 ? 'nutzungseinlage' : 'business',
                ]);
                $this->service->restoreIndividualBookkeeping($asset);
                if ($old !== null) {
                    $this->service->sync($old->refresh());
                }
            }

            $this->service->removeIndividualBookkeeping($asset);
            // Portal #57: der Gruppenanteil überschreibt Anteil und Verzeichnis.
            $asset->update([
                'ea_asset_group_id' => $group->id,
                'scope' => (int) $group->business_share <= 50 ? 'nutzungseinlage' : 'business',
            ]);
            // D-89: der Plan eines später zugeordneten Guts muss denselben
            // Anteil verwenden wie die Gruppenbuchung (Entnahme/Beleg der Nutzungseinlage).
            $this->creationService->recalculateUnbookedPlanShares($asset);
            $this->service->sync($group->refresh());
            $this->audit('group_asset_assigned', $group, ['asset_id' => $asset->id], $previous);
        });

        return response()->json(['group' => $this->serializer->serialize($group->refresh())]);
    }

    public function unassign(int $id, int $assetId): JsonResponse
    {
        $group = EaAssetGroup::forCurrentBrand()->findOrFail($id);
        $asset = EaAsset::forCurrentBrand()->where('ea_asset_group_id', $group->id)->findOrFail($assetId);
        $blocked = $this->blockedByBookedYear([$group]);
        if ($blocked !== null) {
            return $blocked;
        }

        $previous = [
            'business_share' => (int) $group->business_share,
            'cost_cents' => (int) $group->assets()->sum('cost_cents'),
        ];

        DB::transaction(function () use ($group, $asset, $previous): void {
            $asset->update([
                'ea_asset_group_id' => null,
                'scope' => (int) $asset->business_share <= 50 ? 'nutzungseinlage' : 'business',
            ]);
            // D-89: nur noch offene Jahre wechseln zurück auf den eigenen
            // Anteil — gebuchte Jahre bleiben in der ursprünglichen Aufteilung.
            $this->creationService->recalculateUnbookedPlanShares($asset);
            $this->service->restoreIndividualBookkeeping($asset);
            $this->service->sync($group->refresh());
            $this->audit('group_asset_unassigned', $group, ['asset_id' => $asset->id], $previous);
        });

        return response()->json(['group' => $this->serializer->serialize($group->refresh())]);
    }

    public function destroy(int $id): JsonResponse
    {
        $group = EaAssetGroup::forCurrentBrand()->findOrFail($id);
        // Das Lösen aller Mitglieder stellt deren Einzelbuchung wieder her;
        // bei gebuchten Jahren darf diese Änderung nicht stattfinden.
        $blocked = $this->blockedByBookedYear([$group]);
        if ($blocked !== null) {
            return $blocked;
        }

        $previous = [
            'business_share' => (int) $group->business_share,
            'cost_cents' => (int) $group->assets()->sum('cost_cents'),
        ];

        DB::transaction(function () use ($group, $previous): void {
            foreach ($group->assets as $asset) {
                $asset->update([
                    'ea_asset_group_id' => null,
                    'scope' => (int) $asset->business_share <= 50 ? 'nutzungseinlage' : 'business',
                ]);
                $this->creationService->recalculateUnbookedPlanShares($asset);
                $this->service->restoreIndividualBookkeeping($asset);
            }
            $this->audit('group_deleted', $group, [], $previous);
            $group->delete();
        });

        return response()->json(['success' => true]);
    }

    /**
     * @return array<string, mixed>
     */
    private function validateGroup(Request $request, ?int $id = null): array
    {
        return $request->validate([
            'name' => [
                'required', 'string', 'max:190',
                Rule::unique('ea_asset_groups', 'name')
                    ->where('brand', BrandRegistry::currentId())
                    ->ignore($id),
            ],
            'business_share' => ['required', 'integer', 'min:0', 'max:100', 'multiple_of:5'],
        ]);
    }

    /**
     * @param  list<EaAssetGroup>  $groups
     */
    private function blockedByBookedYear(array $groups): ?JsonResponse
    {
        foreach ($groups as $group) {
            if ($this->service->hasBookedYear($group)) {
                return response()->json(['error' => EaAssetGroupService::BOOKED_GROUP_MESSAGE], 422);
            }
        }

        return null;
    }

    /**
     * D-136: der Audit trägt den alten und den neuen Anteil, die
     * Cent-Differenz, die Belegnummer und die Monate der Buchungswirkung.
     * Gebuchte Zeilen bleiben unberührt; nur die Zuordnung ändert sich.
     *
     * @param  array<string, mixed>  $extra
     * @param  array{business_share?: int|null, cost_cents?: int}|null  $previous
     * @return list<array{year: int, month: int}>
     */
    private function audit(string $action, EaAssetGroup $group, array $extra = [], ?array $previous = null): array
    {
        $group->refresh()->loadMissing('years', 'assets');
        $newShare = (int) $group->business_share;
        $oldShare = $previous !== null && ($previous['business_share'] ?? null) !== null
            ? (int) $previous['business_share']
            : null;
        $newCost = (int) $group->assets->sum(static fn (EaAsset $asset): int => (int) $asset->cost_cents);
        $oldCost = $previous !== null && isset($previous['cost_cents'])
            ? (int) $previous['cost_cents']
            : $newCost;
        $affectedMonths = $this->service->affectedMonths($group, $oldShare, $newShare);

        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_asset_group',
            'subject_id' => $group->id,
            'payload' => array_merge([
                'name' => $group->name,
                'business_share' => $newShare,
                'previous_business_share' => $oldShare,
                'new_business_share' => $newShare,
                'amount_delta_cents' => Share::apply($newCost, $newShare)
                    - Share::apply($oldCost, $oldShare ?? $newShare),
                'affected_months' => $affectedMonths,
                'change_year' => (int) now()->format('Y'),
                'change_month' => (int) now()->format('n'),
                'receipt_no' => EaAssetGroupService::RECEIPT_PREFIX.$group->id,
                'description' => $this->auditDescription($action, (string) $group->name, $oldShare, $newShare),
            ], $extra),
        ]);

        return $affectedMonths;
    }

    private function auditDescription(string $action, string $name, ?int $oldShare, int $newShare): string
    {
        $label = match ($action) {
            'group_created' => 'Anlagegruppe erstellt',
            'group_updated' => 'Anlagegruppe geändert',
            'group_deleted' => 'Anlagegruppe gelöscht',
            'group_asset_assigned' => 'Anlagegut zugeordnet',
            'group_asset_unassigned' => 'Anlagegut getrennt',
            default => $action,
        };
        $share = $oldShare !== null && $oldShare !== $newShare
            ? sprintf('Betriebsanteil von %d %% auf %d %%', $oldShare, $newShare)
            : sprintf('Betriebsanteil %d %%', $newShare);

        return sprintf('%s: %s – %s.', $label, $name, $share);
    }
}

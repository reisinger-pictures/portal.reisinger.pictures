<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\ActionDraft;
use App\Models\Coupon;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\GalleryGroup;
use App\Models\LightroomCatalog;
use App\Models\Product;
use App\Models\TextSnippet;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Ea\EaMonthLockService;
use App\Support\BrandRegistry;
use App\Support\GalleryGroupSubtree;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model as EloquentModel;
use Illuminate\Support\Carbon;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;

/**
 * Human-facing "Papierkorb" for the first-wave MCP-deletable entities.
 *
 * Both listing and restore are brand-scoped (or owner-scoped for the brandless
 * Lightroom catalogs) and accept only trashed rows. Restore re-checks the
 * domain invariants at restore time — a row that was deletable is not
 * necessarily restorable — and never sends mail or re-runs a destructive
 * side effect.
 */
final class TrashService
{
    /** @var array<string, array{model: class-string<EloquentModel>, track: ?string}> */
    private const DOMAINS = [
        'workflow_project' => ['model' => WorkflowItem::class, 'track' => 'project'],
        'workflow_photo_job' => ['model' => WorkflowItem::class, 'track' => 'photo'],
        'action_draft' => ['model' => ActionDraft::class, 'track' => null],
        'ea_invoice_preparation' => ['model' => EaInvoicePreparation::class, 'track' => null],
        'ea_entry' => ['model' => EaEntry::class, 'track' => null],
        'gallery_group' => ['model' => GalleryGroup::class, 'track' => null],
        'product' => ['model' => Product::class, 'track' => null],
        'text_snippet' => ['model' => TextSnippet::class, 'track' => null],
        'coupon' => ['model' => Coupon::class, 'track' => null],
        'lightroom_catalog' => ['model' => LightroomCatalog::class, 'track' => null],
    ];

    /** @var array<string, string|null> */
    private array $actorLabels = [];

    public function isDomain(string $domain): bool
    {
        return array_key_exists($domain, self::DOMAINS);
    }

    /**
     * @return list<array{id: mixed, label: string, deleted_at: ?string, deleted_by: ?string, deleted_by_label: ?string, domain: string}>
     */
    public function list(string $domain, User $actor): array
    {
        $query = $this->query($domain, $actor)->onlyTrashed();

        // The track filter belongs to the list view. Restore deliberately
        // loads the row first and rejects a missing track with a 409 instead
        // of hiding it behind a 404.
        $track = self::DOMAINS[$domain]['track'];
        if ($track !== null) {
            $query->whereNotNull($track.'_status');
        }

        return $query
            ->latest('deleted_at')
            ->get()
            ->map(fn (EloquentModel $item): array => $this->serialize($domain, $item))
            ->values()
            ->all();
    }

    public function restore(string $domain, mixed $id, User $actor): EloquentModel
    {
        $item = $this->query($domain, $actor)->onlyTrashed()->findOrFail($id);

        $this->assertRestorable($domain, $item);

        if ($domain === 'workflow_project' || $domain === 'workflow_photo_job') {
            return $this->restoreBoardItem($domain, $item, $actor);
        }

        $item->restoreBy($actor);

        return $item->refresh();
    }

    /**
     * @return array{id: mixed, label: string, deleted_at: ?string, deleted_by: ?string, deleted_by_label: ?string, domain: string}
     */
    public function serialize(string $domain, EloquentModel $item): array
    {
        /** @var Carbon|null $deletedAt */
        $deletedAt = $item->getAttribute('deleted_at');

        $deletedBy = $item->getAttribute('deleted_by') === null
            ? null
            : (string) $item->getAttribute('deleted_by');

        return [
            'id' => $item->getKey(),
            'label' => $this->label($domain, $item),
            'deleted_at' => $deletedAt?->toISOString(),
            'deleted_by' => $deletedBy,
            'deleted_by_label' => $this->actorLabel($deletedBy),
            'domain' => $domain,
        ];
    }

    /** Display name of an actor; falls back to the e-mail, never to a raw UUID. */
    private function actorLabel(?string $userId): ?string
    {
        if ($userId === null || $userId === '') {
            return null;
        }
        if (! array_key_exists($userId, $this->actorLabels)) {
            $user = User::query()->select(['name', 'email'])->find($userId);
            $name = $user === null ? '' : trim((string) $user->name);
            $this->actorLabels[$userId] = $user === null
                ? null
                : ($name !== '' ? $name : (string) $user->email);
        }

        return $this->actorLabels[$userId];
    }

    private function query(string $domain, User $actor): Builder
    {
        /** @var class-string<EloquentModel> $modelClass */
        $modelClass = self::DOMAINS[$domain]['model'];
        $query = $modelClass::query();

        if ($domain === 'lightroom_catalog') {
            // Brandless by design: the owner is the isolation boundary, as in
            // LightroomCatalogController::scopedQuery().
            $query->where('user_id', $actor->getKey());
        } else {
            $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
        }

        return $query;
    }

    private function assertRestorable(string $domain, EloquentModel $item): void
    {
        switch ($domain) {
            case 'action_draft':
                /** @var ActionDraft $item */
                if (! $item->isDraft()) {
                    throw new ConflictHttpException('Ein ausgeführter Entwurf kann nicht wiederhergestellt werden.');
                }
                break;
            case 'ea_invoice_preparation':
                /** @var EaInvoicePreparation $item */
                if ($item->paid_at !== null) {
                    throw new ConflictHttpException('Eine bezahlte Rechnungsvorbereitung kann nicht wiederhergestellt werden.');
                }
                $this->assertMonthUnlocked((int) $item->year, (int) $item->month);
                break;
            case 'ea_entry':
                /** @var EaEntry $item */
                $this->assertMonthUnlocked((int) $item->year, (int) $item->month);
                break;
            case 'coupon':
                /** @var Coupon $item */
                if ((int) $item->used_count > 0) {
                    throw new ConflictHttpException('Ein bereits verwendeter Coupon kann nicht wiederhergestellt werden.');
                }
                if (Coupon::whereCodeMatches((string) $item->code)
                    ->where('brand', BrandRegistry::currentId())
                    ->whereKeyNot($item->getKey())
                    ->exists()) {
                    throw new ConflictHttpException('Dieser Coupon-Code ist bereits vergeben.');
                }
                break;
            case 'gallery_group':
                /** @var GalleryGroup $item */
                $parentId = $item->parent_id;
                if ($parentId !== null
                    && ((string) $parentId === (string) $item->getKey()
                        || GalleryGroupSubtree::parentChainContains((string) $parentId, (string) $item->getKey()))) {
                    throw new ConflictHttpException('Die Gruppe würde einen Zyklus in der Hierarchie erzeugen.');
                }
                break;
            case 'workflow_project':
            case 'workflow_photo_job':
                $column = $domain === 'workflow_project' ? 'project_status' : 'photo_status';
                if ($item->getAttribute($column) === null) {
                    throw new ConflictHttpException('Der Eintrag hat keinen Status mehr auf dieser Spur.');
                }
                break;
        }
    }

    private function assertMonthUnlocked(int $year, int $month): void
    {
        if (app(EaMonthLockService::class)->lockReason($year, $month) !== null) {
            throw new ConflictHttpException(
                'Der Monat ist abgeschlossen oder signiert; die Buchung kann nicht wiederhergestellt werden.'
            );
        }
    }

    /**
     * Board restores run under the same brand-wide lock as every other board
     * mutation and re-append the item to its column; events are untouched.
     */
    private function restoreBoardItem(string $domain, WorkflowItem $item, User $actor): WorkflowItem
    {
        $track = $domain === 'workflow_project' ? 'project' : 'photo';
        $brand = BrandRegistry::normalizeId($item->getAttribute('brand'));

        /** @var WorkflowItem $restored */
        $restored = app(WorkflowPositionService::class)->transaction(
            $brand,
            function () use ($domain, $item, $actor, $track, $brand): WorkflowItem {
                /** @var WorkflowItem $locked */
                $locked = WorkflowItem::query()
                    ->forBrand($brand)
                    ->onlyTrashed()
                    ->lockForUpdate()
                    ->findOrFail($item->getKey());

                $this->assertRestorable($domain, $locked);
                $locked->restoreBy($actor);

                $columnQuery = WorkflowItem::query()
                    ->forBrand($brand)
                    ->where('owner_id', $locked->owner_id)
                    ->whereNotNull($track.'_status');

                app(WorkflowPositionService::class)->positionItem($columnQuery, $locked, $track, null);

                return $locked;
            },
        );

        return $restored;
    }

    private function label(string $domain, EloquentModel $item): string
    {
        $value = match ($domain) {
            'workflow_project' => $item->getAttribute('client_name') ?: $item->getAttribute('title'),
            'workflow_photo_job' => $item->getAttribute('title'),
            'action_draft' => $item->getAttribute('summary'),
            'ea_invoice_preparation' => $item->getAttribute('invoice_number'),
            'ea_entry' => $item->getAttribute('description') ?: $item->getAttribute('receipt_no'),
            'gallery_group' => $item->getAttribute('name'),
            'product' => $item->getAttribute('name'),
            'text_snippet' => $item->getAttribute('title'),
            'coupon' => $item->getAttribute('code'),
            'lightroom_catalog' => $item->getAttribute('name'),
        };

        $label = trim((string) ($value ?? ''));

        return $label !== '' ? $label : $domain;
    }
}

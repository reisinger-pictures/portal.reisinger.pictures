<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Enums\Brand;
use App\Models\ActionDraft;
use App\Models\Coupon;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\GalleryGroup;
use App\Models\LightroomCatalog;
use App\Models\Product;
use App\Models\TextSnippet;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Console\Command;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Throwable;

/**
 * Durable removal of trashed rows whose grace period has elapsed.
 *
 * This command never calls a model's `delete()`: the portal's delete services
 * now soft-delete, so re-invoking them would never reclaim the row. Instead it
 * reuses the model's own observers (Scout unsearchable, dispatched file/booking
 * cleanup) and calls `forceDelete()` directly. A row that throws stays trashed
 * and is retried on the next run.
 */
class PurgeSoftDeleted extends Command
{
    protected $signature = 'app:purge-soft-deleted {--days=30} {--dry-run}';

    protected $description = 'Entfernt weich gelöschte Zeilen dauerhaft, deren Aufbewahrungsfrist abgelaufen ist.';

    private const MAX_FAILURE_DETAILS = 20;

    private const DEFAULT_MODELS = [
        WorkflowItem::class,
        ActionDraft::class,
        EaInvoicePreparation::class,
        EaEntry::class,
        GalleryGroup::class,
        Product::class,
        TextSnippet::class,
        Coupon::class,
        LightroomCatalog::class,
    ];

    private int $purgedCount = 0;

    private int $wouldPurgeCount = 0;

    private int $failedCount = 0;

    /** @var array<int, array{model: string, domain: string, id: string, exception: string, message: string}> */
    private array $failureDetails = [];

    public function handle(): int
    {
        $days = max(0, (int) $this->option('days'));
        $cutoff = now()->subDays($days);
        $dryRun = (bool) $this->option('dry-run');

        $this->purgedCount = 0;
        $this->wouldPurgeCount = 0;
        $this->failedCount = 0;
        $this->failureDetails = [];

        foreach ($this->modelClasses() as $modelClass) {
            if (! $this->isPurgeable($modelClass)) {
                // A model without SoftDeletes has no trash to purge.
                continue;
            }

            foreach ($this->domains($modelClass, $cutoff) as $domain) {
                $this->purgeDomain($modelClass, $domain, $cutoff, $dryRun);
            }
        }

        if ($this->failedCount > 0) {
            $details = array_slice($this->failureDetails, 0, self::MAX_FAILURE_DETAILS);
            Log::error('app.purge_soft_deleted.failures', [
                'purged_count' => $this->purgedCount,
                'failed_count' => $this->failedCount,
                'failures' => $details,
                'failures_omitted' => $this->failedCount - count($details),
            ]);

            foreach ($details as $detail) {
                $this->error(sprintf(
                    '  %s [%s] #%s: %s (%s)',
                    $detail['model'],
                    $detail['domain'],
                    $detail['id'],
                    $detail['exception'],
                    $detail['message'],
                ));
            }

            $this->error(sprintf(
                'FAILURE: %d Zeile(n) konnten nicht dauerhaft gelöscht werden; Retry beim nächsten Lauf.',
                $this->failedCount,
            ));

            return self::FAILURE;
        }

        if ($dryRun) {
            $this->info(sprintf(
                'DRY-RUN: %d Zeile(n) älter als %s würden dauerhaft gelöscht; nichts wurde geändert.',
                $this->wouldPurgeCount,
                $cutoff->toDateTimeString(),
            ));
            Log::info('app.purge_soft_deleted.dry_run', [
                'would_purge_count' => $this->wouldPurgeCount,
                'cutoff' => $cutoff->toDateTimeString(),
            ]);

            return self::SUCCESS;
        }

        $this->info(sprintf('Purge abgeschlossen. %d Zeile(n) dauerhaft gelöscht.', $this->purgedCount));
        Log::info('app.purge_soft_deleted.completed', [
            'purged_count' => $this->purgedCount,
            'cutoff' => $cutoff->toDateTimeString(),
        ]);

        return self::SUCCESS;
    }

    /**
     * @param  class-string<Model>  $modelClass
     * @param  array{label: string, brand: string|null, scoped: bool}  $domain
     */
    private function purgeDomain(string $modelClass, array $domain, Carbon $cutoff, bool $dryRun): void
    {
        $previousBrand = BrandRegistry::config();
        $brandEnum = $domain['brand'] === null ? null : Brand::tryFrom($domain['brand']);

        try {
            if ($brandEnum !== null) {
                BrandRegistry::set($brandEnum);
            }

            $rows = $this->candidates($modelClass, $domain, $cutoff)->get();

            foreach ($rows as $row) {
                if (! $row instanceof Model) {
                    continue;
                }

                if ($dryRun) {
                    $this->wouldPurgeCount++;
                    $this->line(sprintf('DRY-RUN: %s [%s] #%s', $domain['label'], $this->shortName($modelClass), (string) $row->getKey()));

                    continue;
                }

                try {
                    // Scout's forceDeleted observer removes the row from the
                    // search index; no soft delete() may be re-invoked here.
                    $row->forceDelete();
                    $this->purgedCount++;
                    $this->info(sprintf(
                        'Gelöscht: %s [domain=%s] #%s',
                        $this->shortName($modelClass),
                        $domain['label'],
                        (string) $row->getKey(),
                    ));
                    $this->logPurged($modelClass, $domain['label'], $row);
                } catch (Throwable $exception) {
                    $this->recordFailure($modelClass, $domain['label'], $row, $exception);
                }
            }
        } finally {
            BrandRegistry::set($previousBrand);
        }
    }

    /**
     * @param  class-string<Model>  $modelClass
     * @param  array{label: string, brand: string|null, scoped: bool}  $domain
     */
    private function candidates(string $modelClass, array $domain, Carbon $cutoff): Builder
    {
        /** @var Builder $query */
        $query = $modelClass::query()
            ->withTrashed()
            ->whereNotNull('deleted_at')
            ->where('deleted_at', '<', $cutoff);

        if ($domain['scoped']) {
            if ($domain['brand'] === null) {
                $query->whereNull($query->getQuery()->from.'.brand');
            } else {
                $query->where($query->getQuery()->from.'.brand', $domain['brand']);
            }
        }

        return $query;
    }

    /**
     * @param  class-string<Model>  $modelClass
     * @return list<array{label: string, brand: string|null, scoped: bool}>
     */
    private function domains(string $modelClass, Carbon $cutoff): array
    {
        /** @var Model $prototype */
        $prototype = new $modelClass;
        $table = $prototype->getTable();

        if (! Schema::hasColumn($table, 'brand')) {
            return [['label' => 'global', 'brand' => null, 'scoped' => false]];
        }

        $brands = $this->candidates($modelClass, ['label' => 'global', 'brand' => null, 'scoped' => false], $cutoff)
            ->distinct()
            ->pluck($table.'.brand')
            ->map(static fn (mixed $brand): ?string => BrandRegistry::normalizeId($brand))
            ->unique()
            ->values();

        $domains = [];
        foreach ($brands as $brand) {
            $domains[] = [
                'label' => $brand ?? 'legacy',
                'brand' => $brand,
                'scoped' => true,
            ];
        }

        return $domains;
    }

    /**
     * @param  class-string<Model>  $modelClass
     */
    private function isPurgeable(string $modelClass): bool
    {
        // withTrashed() is a builder scope (routed through __callStatic), not a
        // model method, so method_exists() cannot be used to detect it.
        return is_subclass_of($modelClass, Model::class)
            && in_array(SoftDeletes::class, class_uses_recursive($modelClass), true)
            && method_exists($modelClass, 'forceDelete');
    }

    /**
     * @return array<int, class-string<Model>>
     */
    private function modelClasses(): array
    {
        $configured = config('trash.purge_models');

        return is_array($configured) && $configured !== [] ? $configured : self::DEFAULT_MODELS;
    }

    /**
     * @param  class-string<Model>  $modelClass
     */
    private function logPurged(string $modelClass, string $domain, Model $row): void
    {
        $actor = $row->getAttribute('deleted_by');
        Log::info(sprintf(
            'app.purge_soft_deleted.purged model=%s domain=%s id=%s actor=%s',
            $this->shortName($modelClass),
            $domain,
            (string) $row->getKey(),
            $actor === null ? 'system' : (string) $actor,
        ));
    }

    /**
     * @param  class-string<Model>  $modelClass
     */
    private function recordFailure(string $modelClass, string $domain, Model $row, Throwable $exception): void
    {
        $this->failedCount++;

        if (count($this->failureDetails) >= self::MAX_FAILURE_DETAILS) {
            return;
        }

        $this->failureDetails[] = [
            'model' => $this->shortName($modelClass),
            'domain' => $domain,
            'id' => (string) $row->getKey(),
            'exception' => $exception::class,
            'message' => mb_substr($exception->getMessage(), 0, 300),
        ];
    }

    /**
     * @param  class-string<Model>  $modelClass
     */
    private function shortName(string $modelClass): string
    {
        return class_basename($modelClass);
    }
}

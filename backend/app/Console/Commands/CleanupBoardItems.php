<?php

namespace App\Console\Commands;

use App\Models\WorkflowItem;
use App\Services\WorkflowPositionService;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

class CleanupBoardItems extends Command
{
    protected $signature = 'app:cleanup-board-items';

    protected $description = 'Löscht veraltete Workflow-Einträge in Endstatus nach einer konfigurierbaren Grace-Periode.';

    /**
     * Final statuses per track. `bezahlt` is deliberately not final: payment
     * is an ordinary project status and does not trigger a hard delete.
     *
     * @var array<string, list<string>>
     */
    private const FINAL_STATUSES = [
        'project' => ['abgeschlossen', 'storniert'],
        'photo' => ['exportiert', 'abgebrochen'],
    ];

    public function handle(WorkflowPositionService $positions): int
    {
        $graceDays = max(0, (int) env('BOARD_CLEANUP_GRACE_DAYS', 7));
        $cutoffDate = Carbon::now()->subDays($graceDays);
        $deletedCount = 0;

        foreach ($this->boardBrands() as $brand) {
            $deleted = $positions->transaction(
                $brand,
                function () use ($brand, $cutoffDate, $positions): array {
                    $items = [];

                    // Both tracks are evaluated before any delete. An item
                    // final on both tracks is therefore deleted exactly once,
                    // while both of its owner columns get reindexed.
                    foreach (self::FINAL_STATUSES as $track => $statuses) {
                        $column = WorkflowPositionService::columnForTrack($track);

                        WorkflowItem::query()
                            ->forBrand($brand)
                            ->whereNotNull($column)
                            ->whereIn($column, $statuses)
                            ->where('updated_at', '<', $cutoffDate)
                            ->get()
                            ->each(function (WorkflowItem $item) use (&$items, $track, $column): void {
                                $items[$item->getKey()] ??= [
                                    'model' => $item,
                                    'label' => $item->client_name ?? $item->title ?? (string) $item->getKey(),
                                    'status' => (string) $item->{$column},
                                    'track' => $track,
                                    'columns' => [],
                                ];

                                // Deleting the shared row also leaves a hole
                                // in a still-active track: collect every
                                // non-null status column of the doomed item.
                                foreach (array_keys(self::FINAL_STATUSES) as $itemTrack) {
                                    $itemColumn = WorkflowPositionService::columnForTrack($itemTrack);
                                    if ($item->{$itemColumn} === null) {
                                        continue;
                                    }

                                    $items[$item->getKey()]['columns'][$itemTrack] = [
                                        'owner_id' => (string) $item->owner_id,
                                        'status' => (string) $item->{$itemColumn},
                                    ];
                                }
                            });
                    }

                    $columns = [];
                    foreach ($items as $entry) {
                        /** @var WorkflowItem $item */
                        $item = $entry['model'];
                        $item->delete();

                        foreach ($entry['columns'] as $track => $column) {
                            $key = $track."\0".$column['owner_id']."\0".$column['status'];
                            $columns[$key] = ['track' => $track] + $column;
                        }
                    }

                    foreach ($columns as $column) {
                        $positions->reindexOwnerColumn(
                            WorkflowItem::query()
                                ->forBrand($brand)
                                ->where(WorkflowPositionService::columnForTrack($column['track']), $column['status']),
                            $column['track'],
                            $column['owner_id'],
                        );
                    }

                    return array_map(static fn (array $entry): array => [
                        'label' => $entry['label'],
                        'status' => $entry['status'],
                        'track' => $entry['track'],
                        'id' => (string) $entry['model']->getKey(),
                    ], array_values($items));
                },
            );

            $deletedCount += $this->reportDeleted($deleted);
        }

        $this->info("Cleanup abgeschlossen. {$deletedCount} Workflow-Einträge wurden dauerhaft gelöscht.");

        return self::SUCCESS;
    }

    /**
     * @param  list<array{label: string, status: string, track: string, id: string}>  $deleted
     */
    private function reportDeleted(array $deleted): int
    {
        foreach ($deleted as $item) {
            $this->info('Gelöscht: '.$item['label']);
            Log::info(
                "Automatisches Cleanup: Workflow-Eintrag {$item['label']} "
                ."(id {$item['id']}, Track {$item['track']}, Status {$item['status']}) gelöscht",
            );
        }

        return count($deleted);
    }

    /**
     * @return list<string|null>
     */
    private function boardBrands(): array
    {
        return WorkflowItem::query()
            ->distinct()
            ->pluck('brand')
            ->map(static fn (mixed $brand): ?string => BrandRegistry::normalizeId($brand))
            ->unique()
            ->values()
            ->all();
    }
}

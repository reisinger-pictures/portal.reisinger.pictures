<?php

namespace App\Console\Commands;

use App\Models\WorkflowItem;
use App\Services\WorkflowPositionService;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Illuminate\Console\Command;
use Illuminate\Database\Eloquent\Builder;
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
                    // A row is deleted when every track it actually carries is
                    // final. A null track means "not visible on that board"
                    // and does not veto the delete; at least one track is set.
                    $items = WorkflowItem::query()
                        ->forBrand($brand)
                        ->where(static function (Builder $query): void {
                            $query->whereNotNull('project_status')->orWhereNotNull('photo_status');
                        })
                        ->where(static function (Builder $query): void {
                            $query->whereNull('project_status')
                                ->orWhereIn('project_status', self::FINAL_STATUSES['project']);
                        })
                        ->where(static function (Builder $query): void {
                            $query->whereNull('photo_status')
                                ->orWhereIn('photo_status', self::FINAL_STATUSES['photo']);
                        })
                        ->where('updated_at', '<', $cutoffDate)
                        ->get();

                    $deleted = [];
                    $columns = [];
                    foreach ($items as $item) {
                        $track = $item->project_status !== null ? 'project' : 'photo';
                        $status = (string) $item->{WorkflowPositionService::columnForTrack($track)};
                        $deleted[] = [
                            'label' => $item->client_name ?? $item->title ?? (string) $item->getKey(),
                            'status' => $status,
                            'track' => $track,
                            'id' => (string) $item->getKey(),
                        ];

                        $item->delete();

                        // Each track has its own dense column. Reindex every
                        // track this row was visible in so both owner columns
                        // close their hole.
                        foreach (array_keys(self::FINAL_STATUSES) as $itemTrack) {
                            $statusColumn = WorkflowPositionService::columnForTrack($itemTrack);
                            if ($item->{$statusColumn} === null) {
                                continue;
                            }

                            $ownerId = (string) $item->owner_id;
                            $itemStatus = (string) $item->{$statusColumn};
                            $key = $itemTrack."\0".$ownerId."\0".$itemStatus;
                            $columns[$key] = ['track' => $itemTrack, 'owner_id' => $ownerId, 'status' => $itemStatus];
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

                    return $deleted;
                },
            );

            $deletedCount += $this->reportDeleted($deleted);
        }

        $this->info("Cleanup abgeschlossen. {$deletedCount} Workflow-Einträge wurden in den Papierkorb verschoben.");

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

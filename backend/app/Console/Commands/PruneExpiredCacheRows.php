<?php

declare(strict_types=1);

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use PDO;
use Throwable;

class PruneExpiredCacheRows extends Command
{
    protected $signature = 'app:prune-expired-cache-rows';

    protected $description = 'Entfernt abgelaufene Zeilen aus dem Datenbank-Cache.';

    private const BATCH_SIZE = 5000;

    private const DELETE_CHUNK_SIZE = 1000;

    private const MAX_BATCHES = 200;

    private const TIME_BUDGET_SECONDS = 30;

    private const POSTGRES_CONNECT_TIMEOUT_SECONDS = 2;

    private const POSTGRES_STATEMENT_TIMEOUT = '1s';

    public function handle(): int
    {
        $storeName = (string) config('cache.default');
        $store = config("cache.stores.{$storeName}");

        if (! is_array($store) || ($store['driver'] ?? null) !== 'database') {
            $this->info('Skipped: the default cache store is not database-backed.');

            return self::SUCCESS;
        }

        $table = $store['table'] ?? 'cache';
        $lockTable = $store['lock_table'] ?? null;

        if (! is_string($table) || $table === '' || $table === 'cache_locks' || $table === $lockTable) {
            $this->info('Skipped: the configured cache table is not a cache data table.');

            return self::SUCCESS;
        }

        $configuredConnection = DB::connection($store['connection'] ?? null);
        $driver = $configuredConnection->getDriverName();
        if ($driver !== 'pgsql') {
            $this->info('Skipped: database cache pruning requires PostgreSQL for bounded query timeouts.');
            Log::warning('Skipped database cache pruning because the configured driver has no bounded query timeout.', [
                'event' => 'cache.expired_rows.prune_unsupported_driver',
                'cache_table' => $table,
                'database_driver' => $driver,
                'required_driver' => 'pgsql',
                'backlog_check_complete' => false,
                'backlog_remains' => null,
                'incomplete_reason' => 'unsupported_driver',
            ]);

            return self::SUCCESS;
        }

        // Laravel exposes the URL-parsed, effective write config here (including
        // a selected write host for read/write connections). Copy it so pruning
        // never changes the app connection or sends DELETEs to a read replica.
        $connectionConfig = $configuredConnection->getConfig();
        unset($connectionConfig['name'], $connectionConfig['read'], $connectionConfig['write'], $connectionConfig['url']);
        $connectionConfig['options'] = array_replace(
            is_array($connectionConfig['options'] ?? null) ? $connectionConfig['options'] : [],
            [PDO::ATTR_TIMEOUT => self::POSTGRES_CONNECT_TIMEOUT_SECONDS],
        );
        $connectionConfig['server_options'] = array_replace(
            is_array($connectionConfig['server_options'] ?? null) ? $connectionConfig['server_options'] : [],
            ['statement_timeout' => self::POSTGRES_STATEMENT_TIMEOUT],
        );

        $pruningConnectionName = 'cache_prune_'.Str::uuid();

        try {
            $connection = DB::connectUsing($pruningConnectionName, $connectionConfig);

            return $this->pruneExpiredRows($connection, $table);
        } finally {
            DB::purge($pruningConnectionName);
        }
    }

    private function pruneExpiredRows(Connection $connection, string $table): int
    {
        $maxBatches = min(
            self::MAX_BATCHES,
            max(1, (int) config('cache.database_prune_max_batches', self::MAX_BATCHES)),
        );
        $expiredAt = now()->timestamp;
        $deadline = hrtime(true) + self::TIME_BUDGET_SECONDS * 1_000_000_000;
        $totalDeleted = 0;
        $batches = 0;
        $backlogRemains = null;
        $backlogCheckComplete = false;
        $incompleteReason = null;

        while ($batches < $maxBatches && hrtime(true) < $deadline) {
            try {
                $keys = $connection->table($table)
                    ->where('expiration', '<=', $expiredAt)
                    ->orderBy('expiration')
                    ->limit(self::BATCH_SIZE)
                    ->pluck('key');
            } catch (Throwable $exception) {
                if (! $this->isStatementTimeout($exception)) {
                    $this->logFailure($connection, $table, $totalDeleted, $batches, $maxBatches, $exception);

                    throw $exception;
                }

                $incompleteReason = 'statement_timeout';

                break;
            }

            if ($keys->isEmpty()) {
                break;
            }

            $batches++;
            $batchDeleted = 0;

            // SQL Server allows at most 2,100 parameters per statement. Keep
            // each DELETE well below that ceiling while retaining the TTL
            // recheck in every chunk.
            foreach ($keys->chunk(self::DELETE_CHUNK_SIZE) as $keyChunk) {
                if (hrtime(true) >= $deadline) {
                    $incompleteReason = 'time_budget';

                    break;
                }

                try {
                    $deleted = $connection->table($table)
                        ->whereIn('key', $keyChunk)
                        ->where('expiration', '<=', $expiredAt)
                        ->delete();
                } catch (Throwable $exception) {
                    if (! $this->isStatementTimeout($exception)) {
                        $this->logFailure($connection, $table, $totalDeleted, $batches, $maxBatches, $exception);

                        throw $exception;
                    }

                    $incompleteReason = 'statement_timeout';

                    break;
                }

                $batchDeleted += $deleted;
                $totalDeleted += $deleted;
            }

            if ($incompleteReason !== null) {
                break;
            }

            // Rows may all have received a new TTL after selection. Avoid
            // repeatedly selecting that same set without making progress.
            if ($batchDeleted === 0) {
                break;
            }
        }

        if ($incompleteReason === null) {
            if (hrtime(true) >= $deadline) {
                $incompleteReason = 'time_budget';
            } else {
                try {
                    $backlogRemains = $connection->table($table)
                        ->where('expiration', '<=', now()->timestamp)
                        ->exists();
                    $backlogCheckComplete = true;
                } catch (Throwable $exception) {
                    if (! $this->isStatementTimeout($exception)) {
                        $this->logFailure($connection, $table, $totalDeleted, $batches, $maxBatches, $exception);

                        throw $exception;
                    }

                    $incompleteReason = 'statement_timeout';
                }
            }
        }

        $backlogStatus = $backlogCheckComplete
            ? ($backlogRemains ? 'yes' : 'no')
            : 'unknown (check incomplete)';

        $this->info(sprintf(
            'Pruned %d expired cache row(s) in %d batch(es); expired backlog remains: %s.',
            $totalDeleted,
            $batches,
            $backlogStatus,
        ));

        if ($backlogRemains === true || ! $backlogCheckComplete) {
            Log::warning(
                $backlogCheckComplete
                    ? 'Expired database cache rows remain after pruning.'
                    : 'Expired database cache backlog check did not complete.',
                [
                    'event' => $backlogCheckComplete
                        ? 'cache.expired_rows.backlog'
                        : 'cache.expired_rows.prune_incomplete',
                    'cache_table' => $table,
                    'database_driver' => $connection->getDriverName(),
                    'deleted_rows' => $totalDeleted,
                    'batches' => $batches,
                    'max_batches' => $maxBatches,
                    'batch_size' => self::BATCH_SIZE,
                    'backlog_check_complete' => $backlogCheckComplete,
                    'backlog_remains' => $backlogRemains,
                    'incomplete_reason' => $incompleteReason,
                    'time_budget_seconds' => self::TIME_BUDGET_SECONDS,
                    'statement_timeout' => $connection->getDriverName() === 'pgsql'
                        ? self::POSTGRES_STATEMENT_TIMEOUT
                        : null,
                ],
            );
        }

        return self::SUCCESS;
    }

    private function logFailure(
        Connection $connection,
        string $table,
        int $totalDeleted,
        int $batches,
        int $maxBatches,
        Throwable $exception,
    ): void {
        Log::error('Expired database cache pruning failed before backlog could be confirmed.', [
            'event' => 'cache.expired_rows.prune_failed',
            'cache_table' => $table,
            'database_driver' => $connection->getDriverName(),
            'deleted_rows' => $totalDeleted,
            'batches' => $batches,
            'max_batches' => $maxBatches,
            'batch_size' => self::BATCH_SIZE,
            'backlog_check_complete' => false,
            'backlog_remains' => null,
            'failure_class' => $exception::class,
            'failure_code' => (string) $exception->getCode(),
        ]);
    }

    private function isStatementTimeout(Throwable $exception): bool
    {
        for ($current = $exception; $current !== null; $current = $current->getPrevious()) {
            $message = strtolower($current->getMessage());
            $hasCancellationState = (string) $current->getCode() === '57014'
                || str_contains($message, 'sqlstate[57014]');

            if ($hasCancellationState && str_contains($message, 'statement timeout')) {
                return true;
            }
        }

        return false;
    }
}

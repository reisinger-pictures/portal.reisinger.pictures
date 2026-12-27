<?php

namespace Tests\Feature;

use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Foundation\Testing\DatabaseTruncation;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use PDO;
use Tests\TestCase;

class PruneExpiredCacheRowsTest extends TestCase
{
    // The command uses a separate PostgreSQL connection, so fixtures must be
    // committed and visible outside the test's app connection.
    use DatabaseTruncation;

    /**
     * Only cache data tables hold committed fixtures in these tests; truncating
     * every application table between tests would be unnecessary.
     *
     * @var list<string>
     */
    protected array $tablesToTruncate = ['cache', 'cache_locks'];

    protected function tearDown(): void
    {
        try {
            DB::table('cache')->delete();
            DB::table('cache_locks')->delete();
        } finally {
            parent::tearDown();
        }
    }

    public function test_it_drains_more_than_one_batch_and_keeps_live_rows_and_locks(): void
    {
        config([
            'cache.default' => 'prune-test-database',
            'cache.stores.prune-test-database' => [
                'driver' => 'database',
                'connection' => config('database.default'),
                'table' => 'cache',
                'lock_table' => 'cache_locks',
            ],
        ]);

        DB::table('cache')->insert([
            [
                'key' => 'prune-test-expired',
                'value' => 'expired',
                'expiration' => now()->timestamp - 1,
            ],
            [
                'key' => 'prune-test-live',
                'value' => 'live',
                'expiration' => now()->timestamp + 600,
            ],
        ]);
        for ($offset = 0; $offset < 6009; $offset += 1000) {
            $rows = [];
            $end = min($offset + 1000, 6009);
            for ($index = $offset; $index < $end; $index++) {
                $rows[] = [
                    'key' => 'prune-test-expired-'.$index,
                    'value' => 'expired',
                    'expiration' => now()->timestamp - 1,
                ];
            }
            DB::table('cache')->insert($rows);
        }
        DB::table('cache_locks')->insert([
            'key' => 'prune-test-lock',
            'owner' => 'owner',
            'expiration' => now()->timestamp - 1,
        ]);

        $connection = DB::connection();
        $deleteStatements = [];
        $statementTimeouts = [];
        $pruneConnectionNames = [];
        $pruneConnectionConfigs = [];
        $inspectingPruneTimeout = false;
        DB::listen(function (QueryExecuted $query) use (
            $connection,
            &$deleteStatements,
            &$statementTimeouts,
            &$pruneConnectionNames,
            &$pruneConnectionConfigs,
            &$inspectingPruneTimeout,
        ): void {
            $sql = strtolower($query->sql);
            if (str_starts_with($sql, 'delete from') && str_contains($sql, 'cache')) {
                $deleteStatements[] = $query;
            }

            if ($connection->getDriverName() === 'pgsql'
                && str_contains($sql, 'cache')
                && (str_starts_with($sql, 'select') || str_starts_with($sql, 'delete from'))) {
                $pruneConnectionName = $query->connectionName;
                if ($pruneConnectionName === null || ! str_starts_with($pruneConnectionName, 'cache_prune_')) {
                    return;
                }

                $pruneConnectionNames[] = $pruneConnectionName;
                $pruneConnection = DB::connection($pruneConnectionName);
                $pruneConnectionConfigs[] = $pruneConnection->getConfig();

                if (! $inspectingPruneTimeout) {
                    $inspectingPruneTimeout = true;
                    try {
                        $statementTimeouts[] = (string) $pruneConnection->scalar(
                            "select current_setting('statement_timeout')",
                        );
                    } finally {
                        $inspectingPruneTimeout = false;
                    }
                }
            }
        });

        $this->artisan('app:prune-expired-cache-rows')
            ->expectsOutputToContain(
                'Pruned 6010 expired cache row(s) in 2 batch(es); expired backlog remains: no.',
            )
            ->assertSuccessful();

        $this->assertCount(7, $deleteStatements, '5,000- and 1,010-key batches must split into 1,000-key DELETE statements.');
        foreach ($deleteStatements as $query) {
            $this->assertLessThanOrEqual(1001, count($query->bindings));
            $this->assertStringContainsString('expiration', strtolower($query->sql));
        }

        if ($connection->getDriverName() === 'pgsql') {
            $this->assertNotEmpty($statementTimeouts);
            $this->assertSame(['1s'], array_values(array_unique($statementTimeouts)));
            $this->assertNotEmpty($pruneConnectionNames);
            $this->assertSame(
                2,
                $pruneConnectionConfigs[0]['options'][PDO::ATTR_TIMEOUT] ?? null,
            );
            $this->assertSame(
                '1s',
                $pruneConnectionConfigs[0]['server_options']['statement_timeout'] ?? null,
            );
            foreach (array_unique($pruneConnectionNames) as $pruneConnectionName) {
                $this->assertArrayNotHasKey($pruneConnectionName, DB::getConnections());
            }
        }

        $this->assertDatabaseMissing('cache', ['key' => 'prune-test-expired']);
        $this->assertDatabaseMissing('cache', ['key' => 'prune-test-expired-6008']);
        $this->assertDatabaseHas('cache', ['key' => 'prune-test-live']);
        $this->assertDatabaseHas('cache_locks', ['key' => 'prune-test-lock']);
    }

    public function test_it_is_a_no_op_when_the_default_cache_store_is_not_database(): void
    {
        config(['cache.default' => 'file']);
        DB::table('cache')->insert([
            'key' => 'prune-test-non-database',
            'value' => 'expired',
            'expiration' => now()->timestamp - 1,
        ]);

        $this->artisan('app:prune-expired-cache-rows')->assertSuccessful();

        $this->assertDatabaseHas('cache', ['key' => 'prune-test-non-database']);
    }

    public function test_it_skips_non_postgres_cache_connections_without_querying_and_logs_a_warning(): void
    {
        config([
            'cache.default' => 'prune-test-mysql',
            'cache.stores.prune-test-mysql' => [
                'driver' => 'database',
                'connection' => 'prune-test-mysql',
                'table' => 'cache',
                'lock_table' => 'cache_locks',
            ],
            'database.connections.prune-test-mysql' => [
                'driver' => 'mysql',
                'host' => '127.0.0.1',
                'port' => 1,
                'database' => 'prune_test_unused',
                'username' => 'unused',
                'password' => '',
                'unix_socket' => '',
                'charset' => 'utf8mb4',
                'collation' => 'utf8mb4_unicode_ci',
                'prefix' => '',
                'prefix_indexes' => true,
                'strict' => true,
                'engine' => null,
                'options' => [],
            ],
        ]);
        $queryExecuted = false;
        DB::listen(static function (QueryExecuted $query) use (&$queryExecuted): void {
            if ($query->connectionName === 'prune-test-mysql') {
                $queryExecuted = true;
            }
        });
        Log::spy();

        $this->artisan('app:prune-expired-cache-rows')
            ->expectsOutputToContain(
                'Skipped: database cache pruning requires PostgreSQL for bounded query timeouts.',
            )
            ->assertSuccessful();

        $this->assertFalse($queryExecuted, 'Unsupported database connections must be skipped before any data query.');
        Log::shouldHaveReceived('warning')
            ->once()
            ->withArgs(static fn (string $message, array $context): bool => str_contains($message, 'no bounded query timeout')
                && ($context['event'] ?? null) === 'cache.expired_rows.prune_unsupported_driver'
                && ($context['database_driver'] ?? null) === 'mysql'
                && ($context['required_driver'] ?? null) === 'pgsql'
                && ($context['incomplete_reason'] ?? null) === 'unsupported_driver');
    }

    public function test_it_logs_a_structured_warning_when_the_bounded_run_leaves_backlog(): void
    {
        config([
            'cache.default' => 'prune-test-database',
            'cache.database_prune_max_batches' => 1,
            'cache.stores.prune-test-database' => [
                'driver' => 'database',
                'connection' => config('database.default'),
                'table' => 'cache',
                'lock_table' => 'cache_locks',
            ],
        ]);

        // A one-batch test override keeps the fixture small while leaving one
        // expired row beyond the command's configured cap.
        for ($offset = 0; $offset < 5_001; $offset += 500) {
            $rows = [];
            $end = min($offset + 500, 5_001);
            for ($index = $offset; $index < $end; $index++) {
                $rows[] = [
                    'key' => 'prune-backlog-'.$index,
                    'value' => 'expired',
                    'expiration' => now()->timestamp - 1,
                ];
            }
            DB::table('cache')->insert($rows);
        }

        Log::spy();

        $this->artisan('app:prune-expired-cache-rows')->assertSuccessful();

        $this->assertDatabaseMissing('cache', ['key' => 'prune-backlog-0']);
        $this->assertDatabaseHas('cache', ['key' => 'prune-backlog-5000']);
        $this->assertSame(
            1,
            DB::table('cache')->where('key', 'like', 'prune-backlog-%')->count(),
            'Exactly 5,000 of the 5,001 expired rows should be removed by one batch.',
        );
        Log::shouldHaveReceived('warning')
            ->once()
            ->withArgs(static fn (string $message, array $context): bool => str_contains($message, 'remain after pruning')
                && ($context['event'] ?? null) === 'cache.expired_rows.backlog'
                && ($context['backlog_check_complete'] ?? false) === true
                && ($context['backlog_remains'] ?? false) === true
                && ($context['deleted_rows'] ?? null) === 5_000
                && ($context['batches'] ?? null) === 1
                && ($context['max_batches'] ?? null) === 1);
    }

    public function test_postgres_prune_does_not_change_the_existing_session_statement_timeout(): void
    {
        $connection = DB::connection();
        if ($connection->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Session statement_timeout is PostgreSQL-specific.');
        }

        config([
            'cache.default' => 'prune-test-database',
            'cache.stores.prune-test-database' => [
                'driver' => 'database',
                'connection' => config('database.default'),
                'table' => 'cache',
                'lock_table' => 'cache_locks',
            ],
        ]);

        $originalTimeout = (string) $connection->scalar("select current_setting('statement_timeout')");
        $connection->select('select set_config(?, ?, false)', ['statement_timeout', '7s']);

        try {
            DB::table('cache')->insert([
                'key' => 'prune-timeout-restore',
                'value' => 'expired',
                'expiration' => now()->timestamp - 1,
            ]);

            $this->artisan('app:prune-expired-cache-rows')->assertSuccessful();

            $this->assertSame('7s', (string) $connection->scalar("select current_setting('statement_timeout')"));
        } finally {
            $connection->select(
                'select set_config(?, ?, false)',
                ['statement_timeout', $originalTimeout],
            );
        }
    }
}

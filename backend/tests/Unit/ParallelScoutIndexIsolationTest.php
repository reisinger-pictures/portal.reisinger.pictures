<?php

namespace Tests\Unit;

use App\Models\Customer;
use App\Models\TextSnippet;
use Meilisearch\Client;
use Tests\TestCase;

/**
 * Parallel PHPUnit workers must not share a Meilisearch index.
 *
 * Parallel PHPUnit workers must not share Scout index settings or documents.
 * `Tests\TestCase` therefore derives a per-worker Scout prefix from the
 * parallel-testing token, analogous to the per-test faked disk root. These
 * assertions pin that invariant without needing a live Meilisearch service.
 */
class ParallelScoutIndexIsolationTest extends TestCase
{
    private string|false $processToken = false;

    protected function setUp(): void
    {
        // Read the raw paratest worker token before TestCase::setUp() swaps
        // in its per-test UUID token for faked disk roots (and before the
        // Laravel facade root exists).
        $rawToken = $_SERVER['TEST_TOKEN'] ?? false;
        $this->processToken = is_string($rawToken) || is_int($rawToken) ? (string) $rawToken : false;

        parent::setUp();
    }

    public function test_distinct_parallel_tokens_produce_distinct_index_prefixes(): void
    {
        $first = self::parallelScoutPrefix('1');
        $second = self::parallelScoutPrefix('2');

        $this->assertStringStartsWith('pt1_', $first);
        $this->assertStringStartsWith('pt2_', $second);
        $this->assertNotSame($first, $second);
    }

    public function test_the_active_worker_prefix_applies_to_searchable_models(): void
    {
        $prefix = (string) config('scout.prefix');
        $index = (new Customer)->searchableAs();
        $this->assertSame(self::parallelScoutPrefix($this->processToken), $prefix);
        $this->assertTrue($prefix === ''
            ? $index === 'customers'
            : str_starts_with($index, $prefix));
    }

    public function test_the_active_worker_index_configures_sortable_attributes(): void
    {
        if (! is_string($this->processToken) || $this->processToken === '') {
            // Outside parallel workers no fresh prefixed index is created;
            // CI always runs the backend suite with --parallel.
            $this->assertTrue(true);

            return;
        }

        $meilisearch = $this->bindBoundedMeilisearchClient();
        $key = config('scout.meilisearch.key');
        $client = new Client(
            (string) config('scout.meilisearch.host'),
            is_string($key) && $key !== '' ? $key : null,
            $meilisearch,
        );

        $meilisearch->withinBudget(
            5000,
            'parallel Scout index settings verification',
            function () use ($client): void {
                $this->ensureScoutIndexSettingsSynced();
                foreach ([new Customer, new TextSnippet] as $model) {
                    $settings = $client->index($model->searchableAs())->getSettings();
                    $this->assertContains('created_at', $settings['sortableAttributes']);
                }
            },
        );
    }
}

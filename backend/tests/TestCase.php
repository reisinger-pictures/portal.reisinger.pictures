<?php

namespace Tests;

use App\Enums\Brand;
use App\Services\Auth\BrowserSessionService;
use App\Support\BloodPdfRenderer;
use App\Support\BrandRegistry;
use App\Support\PdfStreamReader;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\ParallelTesting;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Laravel\Scout\EngineManager;
use Meilisearch\Client as MeilisearchClient;
use RuntimeException;
use Symfony\Component\Process\Process;
use Tests\Support\BoundedMeilisearch;

abstract class TestCase extends BaseTestCase
{
    // One-time-per-process provisioning (five indexes: create + settings +
    // task waits) gets its own generous budget, separate from the 5s
    // per-operation budgets of the tests that need the indexes.
    private const SCOUT_INDEX_SETTINGS_TIMEOUT_MS = 30000;

    /**
     * Replace the native bloodpdf CLI with a stub for tests that only need
     * to inspect the generated HTML/view data or assert downstream PDF bytes.
     */
    protected function fakePdfRenderer(?callable $onHtml = null, string $output = '%PDF-1.7 fake'): void
    {
        $this->app->instance(BloodPdfRenderer::class, new class($onHtml, $output)
        {
            public function __construct(
                private $onHtml,
                private string $output,
            ) {}

            public function render(string $html): string
            {
                if ($this->onHtml !== null) {
                    ($this->onHtml)($html);
                }

                return $this->output;
            }
        });
    }

    /** Extract readable text from PDF bytes via the configured pdftotext binary. */
    protected function extractPdfText(string $pdf): string
    {
        $input = tempnam(sys_get_temp_dir(), 'pdf-text-in-');
        if ($input === false) {
            throw new RuntimeException('Could not allocate temporary file for pdftotext input.');
        }

        $output = false;
        try {
            $output = tempnam(sys_get_temp_dir(), 'pdf-text-out-');
            if ($output === false) {
                throw new RuntimeException('Could not allocate temporary file for pdftotext output.');
            }

            file_put_contents($input, $pdf);
            $process = new Process([
                (string) config('ea.pdf_text_binary', 'pdftotext'),
                '-layout',
                $input,
                $output,
            ], timeout: 30);
            $process->run();
            if (! $process->isSuccessful()) {
                throw new RuntimeException('pdftotext failed: '.$process->getErrorOutput());
            }

            return (string) file_get_contents($output);
        } finally {
            @unlink($input);
            if ($output !== false) {
                @unlink($output);
            }
        }
    }

    /** Inflate FlateDecode content streams (for engine-agnostic stream checks). */
    protected function pdfInflatedContent(string $pdf): string
    {
        return PdfStreamReader::inflateFlateStreams($pdf);
    }

    protected function assertPrivateNoStore(TestResponse $response): void
    {
        $cacheControl = (string) $response->headers->get('Cache-Control');
        $directives = array_map('trim', explode(',', strtolower($cacheControl)));

        $this->assertContains('private', $directives);
        $this->assertContains('no-store', $directives);
    }

    /**
     * Bind Laravel Scout's SDK client to the test transport that requires an
     * active monotonic operation budget for every request.
     */
    protected function bindBoundedMeilisearchClient(): BoundedMeilisearch
    {
        $meilisearch = app(BoundedMeilisearch::class);
        $key = config('scout.meilisearch.key');

        $this->app->instance(BoundedMeilisearch::class, $meilisearch);
        $this->app->forgetInstance(MeilisearchClient::class);
        $this->app->forgetInstance(EngineManager::class);
        $this->app->singleton(MeilisearchClient::class, fn (): MeilisearchClient => new MeilisearchClient(
            (string) config('scout.meilisearch.host'),
            is_string($key) && $key !== '' ? $key : null,
            $meilisearch,
        ));

        return $meilisearch;
    }

    /**
     * The token that gives the faked disk roots of this test a unique name.
     */
    private ?string $fakedDiskToken = null;

    /** Whether this process already configured its Scout indexes in Meilisearch. */
    private static bool $scoutSettingsSynced = false;

    /**
     * The disks whose faked roots are removed when this test ends.
     *
     * @var list<string>
     */
    private array $fakedDiskNames = [];

    public function createApplication()
    {
        $app = parent::createApplication();

        // SQLite test harness only. A migration that adds a column *with* a
        // foreign key makes the schema grammar rebuild the whole table (create
        // temp copy, drop, rename). The `contract_signers` identity triggers
        // from V039 reference `contracts`, so that rename fails with
        // "error in trigger ...: no such table: main.contracts" and a fresh
        // `migrate` stops at V103 on the local/test engine. Legacy alter-table
        // behaviour keeps trigger bodies untouched; production is PostgreSQL.
        // `migrate:fresh` (RefreshDatabase) flushes the connection after
        // dropping tables, so the pragma must be re-applied to every newly
        // established SQLite connection, not only the initial one.
        if ($app['db']->connection()->getDriverName() === 'sqlite') {
            $app['db']->connection()->statement('PRAGMA legacy_alter_table = ON');
            $app['events']->listen(ConnectionEstablished::class, static function (ConnectionEstablished $event): void {
                if ($event->connection->getDriverName() === 'sqlite') {
                    $event->connection->statement('PRAGMA legacy_alter_table = ON');
                }
            });
        }

        return $app;
    }

    protected function setUp(): void
    {
        parent::setUp();

        // Laravel Scout reads config('scout.prefix') dynamically in
        // searchableAs(), so each parallel PHPUnit worker gets isolated
        // Meilisearch indexes and cannot mix its search fixtures with another
        // worker's indexed documents.
        // Resolve the process token before isolateFakedDiskRoots() installs
        // its per-test token.
        $workerToken = ParallelTesting::token();
        config(['scout.prefix' => self::parallelScoutPrefix($workerToken)]);

        $this->isolateFakedDiskRoots();

        if (! app()->bound('brand.context')) {
            BrandRegistry::set(Brand::B2B);
        }
    }

    protected function tearDown(): void
    {
        $this->restoreParallelTestingToken();

        parent::tearDown();
    }

    /**
     * The Scout index prefix for a parallel worker token, or the configured
     * prefix when running outside parallel processes.
     */
    protected static function parallelScoutPrefix(string|false $token): string
    {
        return is_string($token) && $token !== ''
            ? 'pt'.$token.'_'
            : (string) config('scout.prefix');
    }

    /**
     * Configure this process's Scout indexes once, only when a Meilisearch
     * test needs them. Callers must invoke this OUTSIDE their own
     * `withinBudget(...)` operation: the provisioning runs under its own
     * budget, and a nested call would be clamped to the caller's remaining
     * 5s deadline and time out on a slow first-time setup.
     */
    protected function ensureScoutIndexSettingsSynced(): void
    {
        if (self::$scoutSettingsSynced) {
            return;
        }

        $meilisearch = app(BoundedMeilisearch::class);
        $meilisearch->withinBudget(self::SCOUT_INDEX_SETTINGS_TIMEOUT_MS, 'Scout index settings setup', function () use ($meilisearch): void {
            $meilisearch->syncConfiguredIndexSettings();
        });

        self::$scoutSettingsSynced = true;
    }

    /**
     * Give every faked disk of this test its own root directory.
     *
     * `Storage::fake()` roots a disk at a fixed, process-independent path
     * (`storage/framework/testing/disks/<disk>`) and *empties* that directory
     * on every call. Two PHP processes that fake the same disk therefore
     * share one directory: the `cleanDirectory()` of one process deletes the
     * files of the other, and a disk-wide assertion sees files the test
     * never wrote. The failure is not hypothetical — a foreign file
     * (`model-age-proofs/foreign/file1.bin`) made
     * `ModelRegistrationTest::test_failed_age_proof_metadata_write_removes_uploaded_file`
     * fail in 8 of 10 concurrent runs.
     *
     * Laravel's own answer to this is the parallel-testing token: it suffixes
     * the fake root with `_<token>`. That token identifies a *worker
     * process*, so two independent runs in the same checkout still share the
     * root. A per-test token makes the root unique per test and per process
     * at the same time, so a disk assertion can only ever see the files of
     * its own test.
     *
     * The token is installed *after* `parent::setUp()`, because the framework
     * resolves the token while it boots the test environment (compiled view
     * path, cache prefix, test database). Those must stay stable for the
     * whole worker process — only `Storage::fake()` needs the per-test value.
     */
    private function isolateFakedDiskRoots(): void
    {
        $token = (string) Str::uuid();
        $this->fakedDiskToken = $token;

        // The disk list is read before the test runs: a test may replace the
        // whole `filesystems.disks` configuration, and the cleanup must still
        // know every root that was faked.
        $this->fakedDiskNames = array_keys((array) config('filesystems.disks'));

        ParallelTesting::resolveTokenUsing(static fn (): string => $token);

        // The configuration and the faked disk must name the same directory:
        // code that reads the disk root from the configuration has to see the
        // per-test root, not the process-wide one.
        config(['filesystems.disks.local.root' => $this->fakedDiskRoot('local')]);

        $this->beforeApplicationDestroyed(function () use ($token): void {
            $this->removeFakedDiskRoots($token);
        });
    }

    /**
     * Hand the parallel-testing token back to the framework.
     *
     * The framework resolves the token for the compiled view path, the cache
     * prefix and the test database. Those are resolved while the test
     * environment boots and while it is torn down, so the per-test token must
     * not be active there.
     */
    private function restoreParallelTestingToken(): void
    {
        ParallelTesting::resolveTokenUsing(null);

        $this->fakedDiskToken = null;
    }

    /**
     * The root directory a faked disk of this test uses.
     */
    protected function fakedDiskRoot(string $disk): string
    {
        return storage_path('framework/testing/disks/'.$disk.'_test_'.$this->fakedDiskToken);
    }

    /**
     * Remove the faked disk roots of this test.
     *
     * Without this the roots would pile up in `storage/framework/testing/disks`
     * — one directory per test — and fill the disk.
     */
    private function removeFakedDiskRoots(string $token): void
    {
        $filesystem = new Filesystem;

        foreach ($this->fakedDiskNames as $disk) {
            $root = storage_path('framework/testing/disks/'.$disk.'_test_'.$token);

            if ($filesystem->isDirectory($root)) {
                $filesystem->deleteDirectory($root);
            }
        }
    }

    /**
     * Issue a CSRF token through the real API path and return the cookie value
     * plus the headers a browser would send.
     *
     * The token is minted by the middleware itself, so this helper cannot drift
     * from the signing format: a request without the cookie is rejected, and the
     * first response of any `/api/*` call carries the signed token. Since #486
     * the token is signed over the presented session hash, so a test that acts
     * with a browser session passes that session's cookie here.
     *
     * @return array{cookie: string, headers: array<string, string>}
     */
    protected function csrfCredentials(?string $sessionCookie = null): array
    {
        // JSON test requests only send cookies with `withCredentials()`; the
        // XSRF token is minted for the session cookie presented on /api/ping,
        // so the cookie must actually travel.
        $this->withCredentials();

        if ($sessionCookie !== null) {
            // JSON requests only carry cookies with credentials enabled, and
            // the minted token must be bound to this session, so the ping has
            // to see the cookie too.
            $this->withUnencryptedCookie($this->sessionCookieName(), $sessionCookie);
            $this->withCredentials();
        }

        $token = (string) $this->getJson('/api/ping')->getCookie('XSRF-TOKEN', false)?->getValue();
        if ($token === '') {
            throw new RuntimeException('The API did not issue an XSRF-TOKEN cookie.');
        }

        return [
            'cookie' => $token,
            'headers' => [
                'X-XSRF-TOKEN' => $token,
                // The test client builds absolute URLs from `app.url`, so this
                // is exactly the effective request origin.
                'Origin' => rtrim((string) config('app.url'), '/'),
            ],
        ];
    }

    protected function sessionCookieName(): string
    {
        return app(BrowserSessionService::class)->cookieName();
    }

    /**
     * Register a local disk below a user-owned, per-test system temp root.
     *
     * Storage::fake uses a fixed project-local root that may contain artifacts
     * owned by another UID, so this helper never falls back to that tree.
     */
    protected function useTemporaryStorageDisk(string $disk): string
    {
        $temporaryDirectory = realpath(sys_get_temp_dir());
        if ($temporaryDirectory === false) {
            throw new RuntimeException('Unable to resolve the system temporary directory.');
        }

        $root = $temporaryDirectory.DIRECTORY_SEPARATOR.'portal-test-storage-'.Str::uuid();
        if (! @mkdir($root, 0700)) {
            throw new RuntimeException("Unable to create temporary storage root [{$root}].");
        }

        $this->beforeApplicationDestroyed(function () use ($root): void {
            $this->cleanupTemporaryStorageRoot($root);
        });

        Storage::set($disk, Storage::build([
            'driver' => 'local',
            'root' => $root,
            'throw' => false,
        ]));

        return $root;
    }

    /**
     * Point the `ftp_inbox` disk at a real, writable, per-test directory and
     * return its absolute path.
     *
     * The slug write path creates `ftp/<ftp_slug>` on disk before it commits the
     * slug (D-2), so any test that changes a slug needs a root the process can
     * actually write to. A fixed `/var/www/ftp` cannot serve: it does not exist
     * on a developer machine and is not creatable there — nor in CI, where the
     * suite runs as root but into a workspace-owned tree.
     *
     * A real directory, not a fake disk: the behaviour under test *is*
     * filesystem behaviour, and `Storage::fake()` would not exercise it. The
     * config value is moved with the directory, so `homeDirectoryFor()` and the
     * provisioning path agree on one path.
     */
    protected function useTemporaryFtpInboxRoot(): string
    {
        $temporaryDirectory = realpath(sys_get_temp_dir());
        if ($temporaryDirectory === false) {
            throw new RuntimeException('Unable to resolve the system temporary directory.');
        }

        $root = $temporaryDirectory.DIRECTORY_SEPARATOR.'portal-ftp-inbox-'.Str::uuid();
        if (! @mkdir($root, 0700)) {
            throw new RuntimeException("Unable to create temporary FTP inbox root [{$root}].");
        }

        $this->beforeApplicationDestroyed(function () use ($root): void {
            $this->cleanupTemporaryStorageRoot($root);
        });

        config(['filesystems.disks.ftp_inbox.root' => $root]);

        return $root;
    }

    protected function cleanupTemporaryStorageRoot(string $root): void
    {
        if (! is_dir($root)) {
            return;
        }

        (new Filesystem)->deleteDirectory($root);

        if (is_dir($root)) {
            throw new RuntimeException("Unable to clean temporary storage root [{$root}].");
        }
    }
}

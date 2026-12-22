<?php

declare(strict_types=1);

namespace Tests\Feature\Trash;

use App\Models\Product;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Mockery;
use RuntimeException;
use Tests\TestCase;

/**
 * The purge command is generic over the models configured for it; these
 * fixtures exercise the durable-delete contract without depending on the
 * soft-delete migration of the nine production models.
 */
class PurgeSoftDeletedTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        foreach (['purge_test_docs', 'plain_test_docs', 'failing_test_docs'] as $tableName) {
            Schema::dropIfExists($tableName);
            Schema::create($tableName, function (Blueprint $table): void {
                $table->id();
                $table->string('name');
                $table->string('brand')->nullable();
                $table->timestamp('deleted_at')->nullable();
                $table->unsignedBigInteger('deleted_by')->nullable();
                $table->timestamps();
            });
        }

        config(['trash.purge_models' => [PurgeDoc::class]]);
    }

    private function doc(array $attributes = [], ?string $modelClass = null): Model
    {
        $modelClass ??= PurgeDoc::class;

        return $modelClass::create(array_merge(['name' => 'fixture', 'brand' => 'rp'], $attributes));
    }

    private function trash(Model $model, int $daysAgo, ?int $actor = null): void
    {
        DB::table($model->getTable())
            ->where('id', $model->getKey())
            ->update([
                'deleted_at' => now()->subDays($daysAgo),
                'deleted_by' => $actor,
            ]);
    }

    private function exists(Model $model): bool
    {
        return DB::table($model->getTable())->where('id', $model->getKey())->exists();
    }

    public function test_row_deleted_29_days_ago_is_not_purged(): void
    {
        $doc = $this->doc();
        $this->trash($doc, 29);

        $this->artisan('app:purge-soft-deleted')->assertSuccessful();

        $this->assertTrue($this->exists($doc));
    }

    public function test_row_deleted_31_days_ago_is_purged_and_logged_without_pii(): void
    {
        Log::spy();
        $doc = $this->doc(['name' => 'do-not-log-this']);
        $this->trash($doc, 31, 42);

        $this->artisan('app:purge-soft-deleted')->assertSuccessful();

        $this->assertFalse($this->exists($doc));
        Log::shouldHaveReceived('info')->with(Mockery::on(static function (mixed $message) use ($doc): bool {
            return is_string($message)
                && str_contains($message, 'model=PurgeDoc')
                && str_contains($message, 'domain=rp')
                && str_contains($message, 'id='.$doc->getKey())
                && str_contains($message, 'actor=42')
                && ! str_contains($message, 'do-not-log-this');
        }))->once();
    }

    /**
     * The 30-day grace period is exclusive: a row exactly 30 days in the
     * trash stays (not yet "past" the period), one second more is purged.
     * 29/31 alone cannot tell `<` from `<=` or a 29-day cutoff.
     */
    public function test_the_exact_grace_boundary_day_is_kept_and_one_second_older_is_purged(): void
    {
        $this->travelTo(Carbon::parse('2026-06-15 12:00:00'));

        $exactly30 = $this->doc();
        $this->trash($exactly30, 30);
        $justPast30 = $this->doc();
        DB::table('purge_test_docs')->where('id', $justPast30->getKey())
            ->update(['deleted_at' => now()->subDays(30)->subSecond()]);

        $this->artisan('app:purge-soft-deleted')->assertSuccessful();

        $this->assertTrue($this->exists($exactly30), 'exactly 30 days in the trash is not yet past the grace period');
        $this->assertFalse($this->exists($justPast30));
    }

    public function test_dry_run_leaves_the_row_and_exits_zero(): void
    {
        $doc = $this->doc();
        $this->trash($doc, 90);

        $this->artisan('app:purge-soft-deleted', ['--dry-run' => true])
            ->expectsOutputToContain('DRY-RUN:')
            ->assertSuccessful();

        $this->assertTrue($this->exists($doc));
    }

    public function test_model_without_soft_deletes_is_untouched(): void
    {
        config(['trash.purge_models' => [PurgeDoc::class, PlainDoc::class]]);

        $plain = $this->doc(['brand' => 'plain-brand'], PlainDoc::class);
        $this->trash($plain, 90);
        $purged = $this->doc();
        $this->trash($purged, 90);

        $this->artisan('app:purge-soft-deleted')->assertSuccessful();

        $this->assertTrue($this->exists($plain));
        $this->assertFalse($this->exists($purged));
    }

    public function test_one_failing_row_fails_closed_without_blocking_other_rows(): void
    {
        config(['trash.purge_models' => [FailingPurgeDoc::class, PurgeDoc::class]]);

        $failing = $this->doc(['brand' => 'fail-brand'], FailingPurgeDoc::class);
        $this->trash($failing, 90);
        $good = $this->doc();
        $this->trash($good, 90);

        $this->artisan('app:purge-soft-deleted')
            ->expectsOutputToContain('FAILURE:')
            ->assertFailed();

        $this->assertTrue($this->exists($failing));
        $this->assertFalse($this->exists($good));
    }

    public function test_each_brand_is_scanned_and_only_old_rows_are_purged(): void
    {
        $oldRp = $this->doc();
        $this->trash($oldRp, 31);
        $oldOther = $this->doc(['brand' => 'othr']);
        $this->trash($oldOther, 31);
        $freshRp = $this->doc();
        $this->trash($freshRp, 5);
        $freshOther = $this->doc(['brand' => 'othr']);
        $this->trash($freshOther, 5);

        $this->artisan('app:purge-soft-deleted')
            ->expectsOutputToContain('domain=othr')
            ->assertSuccessful();

        $this->assertFalse($this->exists($oldRp));
        $this->assertFalse($this->exists($oldOther));
        $this->assertTrue($this->exists($freshRp));
        $this->assertTrue($this->exists($freshOther));
    }

    public function test_custom_day_window_is_honoured(): void
    {
        $doc = $this->doc();
        $this->trash($doc, 20);

        $this->artisan('app:purge-soft-deleted', ['--days' => 10])->assertSuccessful();

        $this->assertFalse($this->exists($doc));
    }

    public function test_null_brand_rows_are_purged_in_the_legacy_domain(): void
    {
        $doc = $this->doc(['brand' => null]);
        $this->trash($doc, 90);

        $this->artisan('app:purge-soft-deleted', ['--dry-run' => true])
            ->expectsOutputToContain('DRY-RUN: legacy')
            ->assertSuccessful();

        $this->assertTrue($this->exists($doc));
    }

    public function test_default_registry_purges_a_real_soft_deleted_model(): void
    {
        config()->offsetUnset('trash.purge_models');

        $product = Product::factory()->create();
        DB::table('products')
            ->where('id', $product->getKey())
            ->update(['deleted_at' => now()->subDays(31)]);

        $this->artisan('app:purge-soft-deleted')
            ->expectsOutputToContain('domain=rp')
            ->assertSuccessful();

        $this->assertDatabaseMissing('products', ['id' => $product->getKey()]);
    }
}

class PurgeDoc extends Model
{
    use SoftDeletes;

    protected $table = 'purge_test_docs';

    protected $fillable = ['name', 'brand', 'deleted_at', 'deleted_by'];
}

class PlainDoc extends Model
{
    protected $table = 'plain_test_docs';

    protected $fillable = ['name', 'brand', 'deleted_at', 'deleted_by'];
}

class FailingPurgeDoc extends PurgeDoc
{
    protected $table = 'failing_test_docs';

    public function forceDelete()
    {
        throw new RuntimeException('simulated purge failure');
    }
}

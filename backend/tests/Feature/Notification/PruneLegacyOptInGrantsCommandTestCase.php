<?php

namespace Tests\Feature\Notification;

use App\Models\User;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use PHPUnit\Framework\Attributes\Group;
use Tests\TestCase;

/**
 * Shared contract coverage for the legacy opt-in-grant prune commands.
 *
 * The gallery command (`user_galleries` / `gallery_id`) and the gallery-group
 * command (`user_gallery_groups` / `gallery_group_id`) share one contract;
 * only the command name, the pivot table/column and the related model differ.
 * The concrete test cases supply those plus their domain-specific fixtures.
 *
 * A candidate is not proof of an opt-in-only row, so the deletion is
 * restricted to the rows the operator selected. The tests below pin that
 * selection: an unselected candidate survives, a selected row that is no longer
 * a candidate is kept and reported, and the dry run deletes nothing.
 */
abstract class PruneLegacyOptInGrantsCommandTestCase extends TestCase
{
    use RefreshDatabase;

    abstract protected function command(): string;

    abstract protected function pivotTable(): string;

    abstract protected function pivotForeignIdColumn(): string;

    abstract protected function createRelatedModel(): Model;

    /** @return array{0: User, 1: Model} */
    abstract protected function candidateRow(): array;

    /** @return array{0: User, 1: Model} */
    abstract protected function redundantRow(): array;

    public function test_the_dry_run_lists_the_candidate_row_without_deleting_it(): void
    {
        [$client, $related] = $this->candidateRow();

        $this->assertSame(0, Artisan::call($this->command()));

        $output = Artisan::output();
        $this->assertStringContainsString('candidate', $output);
        $this->assertStringContainsString($related->name, $output);

        // The dry run deletes nothing.
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_the_dry_run_with_a_selection_deletes_nothing(): void
    {
        [$client, $related] = $this->candidateRow();

        $this->assertSame(0, Artisan::call(sprintf(
            '%s --only=%s:%s',
            $this->command(),
            $client->id,
            $related->id,
        )));

        $this->assertStringContainsString('Dry run', Artisan::output());
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_the_apply_run_deletes_the_selected_candidate_row(): void
    {
        [$client, $related] = $this->candidateRow();

        $this->assertSame(0, Artisan::call(sprintf(
            '%s --only=%s:%s --apply',
            $this->command(),
            $client->id,
            $related->id,
        )));

        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
        ]);
    }

    public function test_a_selection_from_a_file_is_applied(): void
    {
        [$client, $related] = $this->candidateRow();

        $file = tempnam(sys_get_temp_dir(), 'opt-in-');
        file_put_contents($file, $client->id.':'.$related->id."\n");

        try {
            $this->assertSame(0, Artisan::call(sprintf(
                '%s --only-ids=%s --apply',
                $this->command(),
                $file,
            )));
        } finally {
            @unlink($file);
        }

        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
        ]);
    }

    public function test_an_unselected_candidate_survives_the_apply_run(): void
    {
        [$selected, $selectedRelated] = $this->candidateRow();
        [$untouched, $untouchedRelated] = $this->candidateRow();

        $this->assertSame(0, Artisan::call(sprintf(
            '%s --only=%s:%s --apply',
            $this->command(),
            $selected->id,
            $selectedRelated->id,
        )));

        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $selected->id,
            $this->pivotForeignIdColumn() => $selectedRelated->id,
        ]);
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $untouched->id,
            $this->pivotForeignIdColumn() => $untouchedRelated->id,
            'wants_notifications' => 1,
        ]);
    }

    #[Group('smoke')]
    public function test_a_selected_row_that_is_not_a_candidate_is_kept_and_reported(): void
    {
        [$client, $related] = $this->redundantRow();

        $this->assertSame(0, Artisan::call(sprintf(
            '%s --only=%s:%s --apply',
            $this->command(),
            $client->id,
            $related->id,
        )));

        $output = Artisan::output();
        $this->assertStringContainsString('redundant', $output);
        $this->assertStringContainsString('was NOT deleted', $output);
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_the_apply_run_without_a_selection_deletes_every_candidate(): void
    {
        // The blunt instrument: without a selection, `--apply` removes all
        // candidates. It is documented as such — the per-row selection is the
        // safe path.
        [$first, $firstRelated] = $this->candidateRow();
        [$second, $secondRelated] = $this->candidateRow();

        $this->assertSame(0, Artisan::call($this->command().' --apply'));

        $this->assertStringContainsString('every candidate is deleted', Artisan::output());
        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $first->id,
            $this->pivotForeignIdColumn() => $firstRelated->id,
        ]);
        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $second->id,
            $this->pivotForeignIdColumn() => $secondRelated->id,
        ]);
    }

    public function test_a_truncated_list_refuses_the_blanket_apply_run(): void
    {
        [$first, $firstRelated] = $this->candidateRow();
        [$second, $secondRelated] = $this->candidateRow();

        $this->assertSame(1, Artisan::call($this->command().' --limit=1 --apply'));

        $this->assertStringContainsString('truncated', Artisan::output());
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $first->id,
            $this->pivotForeignIdColumn() => $firstRelated->id,
            'wants_notifications' => 1,
        ]);
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $second->id,
            $this->pivotForeignIdColumn() => $secondRelated->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_a_selected_row_behind_the_limit_is_still_inspected_and_deleted(): void
    {
        [$first, $firstRelated] = $this->candidateRow();
        [$second, $secondRelated] = $this->candidateRow();

        // The limit truncates the listing; the selected row is inspected
        // anyway, so the action set stays complete and explicit.
        $this->assertSame(0, Artisan::call(sprintf(
            '%s --limit=1 --only=%s:%s --apply',
            $this->command(),
            $second->id,
            $secondRelated->id,
        )));

        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $first->id,
            $this->pivotForeignIdColumn() => $firstRelated->id,
            'wants_notifications' => 1,
        ]);
        $this->assertDatabaseMissing($this->pivotTable(), [
            'user_id' => $second->id,
            $this->pivotForeignIdColumn() => $secondRelated->id,
        ]);
    }

    public function test_a_row_without_a_user_or_the_related_row_is_listed_and_counted(): void
    {
        // A row whose user or related row is gone cannot be classified. It is
        // reported and counted, never silently dropped.
        $related = $this->createRelatedModel();
        $goneUserId = (string) Str::uuid();

        // This intentionally malformed fixture is outside the production FK
        // invariant. SQLite can defer the check; PostgreSQL drops it within the
        // test transaction, which is rolled back after the test.
        $this->allowOrphanPivotFixture();
        DB::table($this->pivotTable())->insert([
            'user_id' => $goneUserId,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);

        $this->assertSame(0, Artisan::call($this->command().' --apply'));

        $output = Artisan::output();
        $this->assertStringContainsString('orphaned', $output);
        $this->assertStringContainsString('orphaned: 1', $output);
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $goneUserId,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_an_invalid_selection_is_refused(): void
    {
        $this->assertSame(1, Artisan::call($this->command().' --only=not-a-pair --apply'));

        $this->assertStringContainsString('Invalid --only value', Artisan::output());
    }

    public function test_a_selected_pair_that_matches_no_flagged_row_is_reported_and_fails(): void
    {
        // A typo in the related id must not look like a successful repair.
        [$client, $related] = $this->candidateRow();
        $typo = (string) Str::uuid();

        $this->assertSame(1, Artisan::call(sprintf(
            '%s --only=%s:%s',
            $this->command(),
            $client->id,
            $typo,
        )));

        $output = Artisan::output();
        $this->assertStringContainsString('unmatched', $output);
        $this->assertStringContainsString('matched no flagged row', $output);
        $this->assertStringContainsString('There is no pivot row for this pair at all', $output);
        $this->assertStringContainsString('unmatched: 1', $output);

        // Nothing was deleted.
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_a_selected_pair_with_a_pivot_row_without_the_opt_in_flag_is_reported(): void
    {
        // The pivot row exists, but it carries no opt-in flag: there is nothing
        // to repair. The selection is still reported, and it is told apart from
        // a pair that was inspected and kept.
        $client = User::factory()->create();
        $related = $this->createRelatedModel();
        DB::table($this->pivotTable())->insert([
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 0,
        ]);

        // A second, flagged row: the database has something to repair, so the
        // unmatched selection is a failure and not a no-op.
        $this->candidateRow();

        $this->assertSame(1, Artisan::call(sprintf(
            '%s --only=%s:%s',
            $this->command(),
            $client->id,
            $related->id,
        )));

        $output = Artisan::output();
        $this->assertStringContainsString('unmatched', $output);
        $this->assertStringContainsString('it carries no opt-in flag', $output);
        $this->assertStringContainsString('unmatched: 1', $output);
        $this->assertDatabaseHas($this->pivotTable(), [
            'user_id' => $client->id,
            $this->pivotForeignIdColumn() => $related->id,
            'wants_notifications' => 0,
        ]);
    }

    public function test_a_selection_against_a_database_without_opt_in_rows_stays_green(): void
    {
        // The trade-off of the non-zero exit code: a database that holds no
        // flagged row needs no repair, so the run stays green instead of making
        // a script that selects rows look like a failure.
        $client = User::factory()->create();
        $related = $this->createRelatedModel();

        $this->assertSame(0, Artisan::call(sprintf(
            '%s --only=%s:%s --apply',
            $this->command(),
            $client->id,
            $related->id,
        )));

        $output = Artisan::output();
        $this->assertStringContainsString('Nothing to repair', $output);
        $this->assertStringContainsString('matched no flagged row', $output);
    }

    public function test_the_command_does_nothing_without_a_flagged_row(): void
    {
        $this->assertSame(0, Artisan::call($this->command().' --apply'));

        $this->assertStringContainsString('Nothing to repair', Artisan::output());
    }

    protected function allowOrphanPivotFixture(): void
    {
        if (DB::connection()->getDriverName() === 'sqlite') {
            DB::statement('PRAGMA defer_foreign_keys = ON');

            return;
        }

        DB::statement('ALTER TABLE '.$this->pivotTable().' DROP CONSTRAINT '.$this->pivotTable().'_user_id_foreign');
    }
}

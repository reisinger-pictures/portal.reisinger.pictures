<?php

namespace Tests\Feature\Notification;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Contract coverage for `notifications:prune-legacy-group-opt-in-grants`.
 *
 * The command is the reviewable half of the legacy residual of the owner
 * decision 2026-10-21 (D-46 / AD-10): the flagged rows of `user_gallery_groups`
 * are ambiguous — an opt-in-only row (the defect) or a real grant that was
 * additionally subscribed to — and the migration therefore deletes nothing.
 * The command classifies every flagged row with the own grant reader and
 * proposes the deletion of the rows whose grant is only justified by
 * themselves.
 *
 * The shared command contract lives in
 * {@see PruneLegacyOptInGrantsCommandTestCase}; this class supplies the
 * gallery-group pivot, its fixtures and the domain-specific cases.
 */
class PruneLegacyGroupOptInGrantsCommandTest extends PruneLegacyOptInGrantsCommandTestCase
{
    protected function command(): string
    {
        return 'notifications:prune-legacy-group-opt-in-grants';
    }

    protected function pivotTable(): string
    {
        return 'user_gallery_groups';
    }

    protected function pivotForeignIdColumn(): string
    {
        return 'gallery_group_id';
    }

    protected function createRelatedModel(): Model
    {
        return GalleryGroup::factory()->create();
    }

    public function test_the_deleted_row_keeps_the_subscription_in_the_subscription_table(): void
    {
        // The repair removes the grant row, not the subscription: the state was
        // moved into its own table by the migration.
        [$client, $group] = $this->candidateRow();

        DB::table('group_notification_subscriptions')->insert([
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->assertSame(0, Artisan::call(sprintf(
            'notifications:prune-legacy-group-opt-in-grants --only=%s:%s --apply',
            $client->id,
            $group->id,
        )));

        $this->assertDatabaseMissing('user_gallery_groups', [
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
        ]);
        $this->assertDatabaseHas('group_notification_subscriptions', [
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_a_row_that_grants_nothing_is_reported_as_inert_and_kept(): void
    {
        // An empty group grants no gallery at all: the row can neither be the
        // justification of an access nor a grant that has to be repaired.
        [$client, $group] = $this->inertRow();

        $this->assertSame(0, Artisan::call(sprintf(
            'notifications:prune-legacy-group-opt-in-grants --only=%s:%s --apply',
            $client->id,
            $group->id,
        )));

        $output = Artisan::output();
        $this->assertStringContainsString('inert', $output);
        $this->assertStringContainsString('inert: 1', $output);
        $this->assertDatabaseHas('user_gallery_groups', [
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
            'wants_notifications' => 1,
        ]);
    }

    public function test_a_selection_from_a_file_is_applied(): void
    {
        [$client, $group] = $this->candidateRow();

        $file = tempnam(sys_get_temp_dir(), 'group-opt-in-');
        file_put_contents($file, $client->id.':'.$group->id."\n");

        try {
            $this->assertSame(0, Artisan::call(sprintf(
                'notifications:prune-legacy-group-opt-in-grants --only-ids=%s --apply',
                $file,
            )));
        } finally {
            @unlink($file);
        }

        $this->assertDatabaseMissing('user_gallery_groups', [
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_the_dry_run_prints_the_selection_pair_next_to_the_names(): void
    {
        // The names are for reading, the pair is for the selection: the
        // operator must not have to map the e-mail and the group name to the
        // `user_id:gallery_group_id` pair of `--only` by hand.
        [$client, $group] = $this->candidateRow();

        $this->assertSame(0, Artisan::call('notifications:prune-legacy-group-opt-in-grants'));

        $output = Artisan::output();

        // The human-readable columns stay.
        $this->assertStringContainsString($client->email, $output);
        $this->assertStringContainsString($group->name, $output);

        // The pair of the selection is printed with them.
        $this->assertStringContainsString($client->id.':'.$group->id, $output);
        $this->assertStringContainsString('selection', $output);
    }

    public function test_the_orphaned_verdict_says_that_it_is_a_defensive_classification(): void
    {
        // Both foreign keys of `user_gallery_groups` cascade on delete, so a
        // deleted user or a deleted group deletes the pivot row itself. In an
        // intact database the operator never sees this verdict — the output
        // has to say so, or the classification looks like a defect.
        $group = GalleryGroup::factory()->create();
        $goneUserId = (string) Str::uuid();

        $this->allowOrphanPivotFixture();
        DB::table('user_gallery_groups')->insert([
            'user_id' => $goneUserId,
            'gallery_group_id' => $group->id,
            'wants_notifications' => 1,
        ]);

        $this->assertSame(0, Artisan::call('notifications:prune-legacy-group-opt-in-grants'));

        $output = Artisan::output();

        $this->assertStringContainsString('orphaned', $output);
        $this->assertStringContainsString('cascade on delete', $output);
        $this->assertStringContainsString('foreign key check is deferred', $output);
    }

    /**
     * A client whose flagged pivot row is the only thing that still grants the
     * subtree of the group.
     *
     * @return array{0: User, 1: GalleryGroup}
     */
    protected function candidateRow(): array
    {
        $group = GalleryGroup::factory()->create();
        Gallery::factory()->create(['type' => 'delivery', 'gallery_group_id' => $group->id]);

        $client = User::factory()->create();
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        // The legacy write path of the opt-in: the row landed in the grant
        // pivot and carries the opt-in flag.
        DB::table('user_gallery_groups')->insert([
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
            'wants_notifications' => 1,
        ]);

        return [$client->fresh(), $group];
    }

    /**
     * A flagged row whose group subtree is granted through another path as
     * well.
     *
     * @return array{0: User, 1: GalleryGroup}
     */
    protected function redundantRow(): array
    {
        $org = Org::factory()->create();
        $group = GalleryGroup::factory()->create();
        Gallery::factory()->create(['type' => 'delivery', 'gallery_group_id' => $group->id]);
        $org->galleryGroups()->attach($group->id);

        $client = User::factory()->create(['org_id' => $org->id]);
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        DB::table('user_gallery_groups')->insert([
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
            'wants_notifications' => 1,
        ]);

        return [$client, $group];
    }

    /**
     * A flagged row whose group grants nothing at all.
     *
     * @return array{0: User, 1: GalleryGroup}
     */
    private function inertRow(): array
    {
        $group = GalleryGroup::factory()->create();

        $client = User::factory()->create();
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        DB::table('user_gallery_groups')->insert([
            'user_id' => $client->id,
            'gallery_group_id' => $group->id,
            'wants_notifications' => 1,
        ]);

        return [$client, $group];
    }
}

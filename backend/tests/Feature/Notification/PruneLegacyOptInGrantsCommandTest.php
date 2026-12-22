<?php

namespace Tests\Feature\Notification;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;

/**
 * Contract coverage for `notifications:prune-legacy-opt-in-grants`.
 *
 * The command is the reviewable half of the legacy residual of the owner
 * decision 2026-10-20 (D-45 / AD-9): the flagged rows of `user_galleries` are
 * ambiguous — an opt-in-only row (the defect) or a real grant that was
 * additionally subscribed to — and the migration therefore deletes nothing.
 * The command classifies every flagged row with the own grant reader and
 * proposes the deletion of the rows whose grant is only justified by
 * themselves.
 *
 * The shared command contract lives in
 * {@see PruneLegacyOptInGrantsCommandTestCase}; this class supplies the
 * gallery pivot and its fixtures.
 */
class PruneLegacyOptInGrantsCommandTest extends PruneLegacyOptInGrantsCommandTestCase
{
    protected function command(): string
    {
        return 'notifications:prune-legacy-opt-in-grants';
    }

    protected function pivotTable(): string
    {
        return 'user_galleries';
    }

    protected function pivotForeignIdColumn(): string
    {
        return 'gallery_id';
    }

    protected function createRelatedModel(): Model
    {
        return Gallery::factory()->create(['type' => 'delivery']);
    }

    /**
     * A client who subscribed to an org gallery and lost the membership: the
     * flagged pivot row is the only thing that still grants the gallery.
     *
     * @return array{0: User, 1: Gallery}
     */
    protected function candidateRow(): array
    {
        $org = Org::factory()->create();
        $gallery = Gallery::factory()->create(['type' => 'delivery']);
        $gallery->orgs()->attach($org);

        $client = User::factory()->create(['org_id' => $org->id]);
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        // The legacy write path of the opt-in: the row landed in the grant
        // pivot and carries the opt-in flag.
        DB::table('user_galleries')->insert([
            'user_id' => $client->id,
            'gallery_id' => $gallery->id,
            'wants_notifications' => 1,
        ]);

        $client->forceFill(['org_id' => null])->save();

        return [$client->fresh(), $gallery];
    }

    /**
     * A flagged row whose gallery is granted through another path as well.
     *
     * @return array{0: User, 1: Gallery}
     */
    protected function redundantRow(): array
    {
        $org = Org::factory()->create();
        $gallery = Gallery::factory()->create(['type' => 'delivery']);
        $gallery->orgs()->attach($org);

        $client = User::factory()->create(['org_id' => $org->id]);
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        DB::table('user_galleries')->insert([
            'user_id' => $client->id,
            'gallery_id' => $gallery->id,
            'wants_notifications' => 1,
        ]);

        return [$client, $gallery];
    }
}

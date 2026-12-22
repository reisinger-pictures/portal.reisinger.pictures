<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\PhotographerStatement;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Die Freigabe-/Auszahlungsaktionen auf einem Fotografen-Statement sind
 * Geld und irreversibel: `approve` sperrt die Zeile gegen Neuberechnung,
 * `pay` markiert sie als ausgezahlt. Diese Suite bindet die drei Wächter,
 * die ein reiner Happy-Path-Test nicht sieht:
 *
 *  - Rollen-Gate: nur Super-Admin darf handeln (Middleware `super_admin`).
 *  - State-Guard: `approve` bewegt nur `pending`, `pay` nur `approved`.
 *    Ohne ihn würde ein erneuter Aufruf z. B. eine `rollover`-Zeile
 *    freigeben oder eine bereits bezahlte Zeile erneut "bezahlen".
 *  - Idempotenz/Replay: ein zweiter Aufruf ändert weder Status noch
 *    `updated_at` (kein zweiter Audit-/Nebenwirkungslauf).
 */
class PayoutStatementActionsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutMiddleware(BrandContextMiddleware::class);
        BrandRegistry::set(Brand::B2B);
    }

    protected function tearDown(): void
    {
        BrandRegistry::set(null);
        parent::tearDown();
    }

    private function role(UserRole $role): Role
    {
        return Role::firstOrCreate(['name' => $role->value]);
    }

    private function user(UserRole $role, ?string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach($this->role($role));

        return $user;
    }

    private function statement(User $photographer, string $status, int $month = 1): PhotographerStatement
    {
        return PhotographerStatement::factory()->create([
            'user_id' => $photographer->id,
            'month' => $month,
            'year' => 2026,
            'status' => $status,
        ]);
    }

    private function as(User $user): static
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)]);
    }

    public function test_approve_and_pay_reject_non_super_admin_roles(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $statement = $this->statement($photographer, 'pending');

        $this->as($this->user(UserRole::ADMIN))
            ->postJson("/api/management/payouts/{$statement->id}/approve")
            ->assertForbidden();
        $this->as($this->user(UserRole::ADMIN))
            ->postJson("/api/management/payouts/{$statement->id}/pay")
            ->assertForbidden();
        $this->as($photographer)
            ->postJson("/api/management/payouts/{$statement->id}/approve")
            ->assertForbidden();

        $this->assertDatabaseHas('photographer_statements', [
            'id' => $statement->id,
            'status' => 'pending',
        ]);
    }

    public function test_approve_moves_only_a_pending_statement(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, null);

        $pending = $this->statement($photographer, 'pending', 1);
        $rollover = $this->statement($photographer, 'rollover', 2);
        $paid = $this->statement($photographer, 'paid', 3);

        foreach ([$pending, $rollover, $paid] as $statement) {
            $this->as($superAdmin)
                ->postJson("/api/management/payouts/{$statement->id}/approve")
                ->assertOk()
                ->assertJsonPath('success', true);
        }

        $this->assertSame('approved', $pending->refresh()->status);
        $this->assertSame('rollover', $rollover->refresh()->status);
        $this->assertSame('paid', $paid->refresh()->status);
    }

    public function test_approve_is_idempotent_and_does_not_touch_the_row_twice(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, null);
        $statement = $this->statement($photographer, 'pending');

        $this->as($superAdmin)
            ->postJson("/api/management/payouts/{$statement->id}/approve")
            ->assertOk();

        // Pin the timestamp: an unconditional second UPDATE would move it to
        // "now" and fail the equality below; the pinned value cannot match by
        // accident within the same second.
        $pinnedUpdatedAt = now()->subDay()->startOfSecond();
        $statement->refresh()->forceFill(['updated_at' => $pinnedUpdatedAt])->saveQuietly();

        $this->as($superAdmin)
            ->postJson("/api/management/payouts/{$statement->id}/approve")
            ->assertOk()
            ->assertJsonPath('success', true);

        $statement->refresh();
        $this->assertSame('approved', $statement->status);
        $this->assertTrue($pinnedUpdatedAt->equalTo($statement->updated_at));
    }

    public function test_pay_moves_only_an_approved_statement(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, null);

        $approved = $this->statement($photographer, 'approved', 1);
        $pending = $this->statement($photographer, 'pending', 2);
        $paid = $this->statement($photographer, 'paid', 3);

        foreach ([$approved, $pending, $paid] as $statement) {
            $this->as($superAdmin)
                ->postJson("/api/management/payouts/{$statement->id}/pay")
                ->assertOk()
                ->assertJsonPath('success', true);
        }

        $this->assertSame('paid', $approved->refresh()->status);
        $this->assertSame('pending', $pending->refresh()->status);
        $this->assertSame('paid', $paid->refresh()->status);
    }

    public function test_pay_is_idempotent_and_does_not_touch_the_row_twice(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, null);
        $statement = $this->statement($photographer, 'approved');

        $this->as($superAdmin)
            ->postJson("/api/management/payouts/{$statement->id}/pay")
            ->assertOk();

        $pinnedUpdatedAt = now()->subDay()->startOfSecond();
        $statement->refresh()->forceFill(['updated_at' => $pinnedUpdatedAt])->saveQuietly();

        $this->as($superAdmin)
            ->postJson("/api/management/payouts/{$statement->id}/pay")
            ->assertOk()
            ->assertJsonPath('success', true);

        $statement->refresh();
        $this->assertSame('paid', $statement->status);
        $this->assertTrue($pinnedUpdatedAt->equalTo($statement->updated_at));
    }

    public function test_unknown_statement_returns_not_found(): void
    {
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, null);

        $this->as($superAdmin)
            ->postJson('/api/management/payouts/'.Str::uuid().'/approve')
            ->assertNotFound();
    }

    public function test_brand_bound_super_admin_cannot_act_under_a_foreign_brand_context(): void
    {
        $photographer = $this->user(UserRole::PHOTOGRAPHER);
        $superAdmin = $this->user(UserRole::SUPER_ADMIN, 'rp');
        $statement = $this->statement($photographer, 'pending');

        BrandRegistry::set(new BrandConfig(
            id: 'srp',
            name: 'Fremde Marke',
            theme: 'rp',
            portalName: 'Fremdes Portal',
            impressumUrl: null,
            logoPath: null,
        ));

        $this->as($superAdmin)
            ->postJson("/api/management/payouts/{$statement->id}/approve")
            ->assertForbidden();

        $this->assertDatabaseHas('photographer_statements', [
            'id' => $statement->id,
            'status' => 'pending',
        ]);
    }
}

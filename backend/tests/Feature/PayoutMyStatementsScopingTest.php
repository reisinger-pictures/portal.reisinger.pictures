<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\PhotographerStatement;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * GET /api/payouts/my-statements ist die einzige Abrechnungssicht eines
 * Fotografen und enthält Geldbeträge. Der Test bindet das serverseitige
 * Scoping: die Antwort darf ausschließlich Statements des authentifizierten
 * Users enthalten.
 *
 * Gefangener Defekt: fällt das `where('user_id', …)` (oder wird es durch einen
 * Brand-Filter ersetzt), liefert der Endpunkt fremde Einkommensabrechnungen
 * aus – ein Datenleck über Marktgrenzen hinweg, das die UI nicht verhindern
 * kann, weil sie dem Server vertraut.
 */
class PayoutMyStatementsScopingTest extends TestCase
{
    use RefreshDatabase;

    private function user(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    private function statement(User $user, int $month): PhotographerStatement
    {
        return PhotographerStatement::factory()->create([
            'user_id' => $user->id,
            'month' => $month,
            'year' => 2026,
            'status' => 'pending',
        ]);
    }

    public function test_photographer_sees_only_their_own_statements(): void
    {
        $own = $this->user(UserRole::PHOTOGRAPHER, 'rp');
        $foreign = $this->user(UserRole::PHOTOGRAPHER, 'srp');
        $ownJanuary = $this->statement($own, 1);
        $ownFebruary = $this->statement($own, 2);
        $foreignStatement = $this->statement($foreign, 1);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($own),
        ])->getJson('/api/payouts/my-statements');

        $response->assertOk();
        $response->assertJsonCount(2);
        $response->assertJsonStructure([['id', 'user_id', 'month', 'year', 'status', 'total_payable_cents']]);

        $returnedIds = collect($response->json())->pluck('id');
        $this->assertTrue($returnedIds->contains($ownJanuary->id));
        $this->assertTrue($returnedIds->contains($ownFebruary->id));
        $this->assertFalse($returnedIds->contains($foreignStatement->id));
        $response->assertJsonMissing(['id' => $foreignStatement->id]);
        $this->assertSame([$own->id], collect($response->json())->pluck('user_id')->unique()->values()->all());
    }

    public function test_foreign_brand_photographer_sees_only_their_own_statement(): void
    {
        $rpPhotographer = $this->user(UserRole::PHOTOGRAPHER, 'rp');
        $srpPhotographer = $this->user(UserRole::PHOTOGRAPHER, 'srp');
        $rpStatement = $this->statement($rpPhotographer, 1);
        $srpStatement = $this->statement($srpPhotographer, 1);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($srpPhotographer),
        ])->getJson('/api/payouts/my-statements');

        $response->assertOk();
        $response->assertJsonCount(1);
        $response->assertJsonPath('0.id', $srpStatement->id);
        $response->assertJsonPath('0.user_id', $srpPhotographer->id);
        $response->assertJsonMissing(['id' => $rpStatement->id]);
    }

    public function test_client_without_statements_gets_an_empty_list(): void
    {
        $client = $this->user(UserRole::CLIENT);
        $this->statement($this->user(UserRole::PHOTOGRAPHER), 1);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($client),
        ])->getJson('/api/payouts/my-statements');

        $response->assertOk();
        $response->assertExactJson([]);
    }
}

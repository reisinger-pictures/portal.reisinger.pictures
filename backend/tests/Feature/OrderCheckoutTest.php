<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\LicenseModifier;
use App\Models\LicenseUseCase;
use App\Models\Order;
use App\Models\Photo;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Mollie\Api\Http\Requests\CreatePaymentRequest;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\AuthTokenFactory;
use Tests\Support\FakesMollie;
use Tests\TestCase;

class OrderCheckoutTest extends TestCase
{
    use FakesMollie;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // The checkout is a Mollie checkout; the provider answer is faked so
        // these tests assert pricing and entitlement, not the provider.
        $this->configureMollie();
        $this->fakeMollie([
            CreatePaymentRequest::class => $this->mollieCreateResponder(),
        ]);
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'company_street', 'brand' => 'rp'], ['value' => 'Teststreet 1']);

        LicenseUseCase::forceCreate(['id' => '11111111-1111-1111-1111-111111111111', 'name' => 'Tageszeitung', 'base_price' => 8000, 'flatrate_tier' => 'print', 'brand' => 'rp']);
        LicenseModifier::forceCreate(['id' => '22222222-2222-2222-2222-222222222222', 'name' => 'Titelseite', 'percent_surcharge' => 100.00, 'is_included_in_flatrate' => true, 'brand' => 'rp']);
        LicenseModifier::forceCreate(['id' => '33333333-3333-3333-3333-333333333333', 'name' => 'Weltweit', 'percent_surcharge' => 50.00, 'is_included_in_flatrate' => false, 'brand' => 'rp']);
    }

    #[Group('smoke')]
    public function test_checkout_calculates_delta_pricing_with_flatrate_and_modifiers()
    {
        $user = User::factory()->create(['flatrate_level' => 'print']);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::POWER_USER->value]));
        $token = AuthTokenFactory::forUser($user);

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/orders/checkout', [
                'items' => [
                    [
                        'photoId' => $photo->id,
                        'tier' => 'print',
                        'useCaseId' => '11111111-1111-1111-1111-111111111111',
                        'modifierIds' => ['22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333'],
                    ],
                ],
                'billing_name' => 'Test', 'billing_street' => 'Str 1', 'billing_zip' => '1234', 'billing_city' => 'City', 'withdrawal_waived' => true,
            ]);

        $response->assertStatus(200);
        $orderId = $response->json('order_id');

        // Use Case = 80€ (Flatrate 'print' >= 'print', also Basis = 0€)
        // Mod 1 (Titel) = +100% (80€). Da is_included_in_flatrate = true, bleibt es 0€.
        // Mod 2 (Weltweit) = +50% (40€). is_included_in_flatrate = false, also +40€.
        // Total = 40.00
        $this->assertDatabaseHas('orders', ['id' => $orderId, 'total_amount' => 4000]);
    }

    public function test_checkout_blocks_commercial_license_for_editorial_photo()
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        $user->roles()->attach(Role::firstOrCreate(['name' => 'power_user']));
        $token = AuthTokenFactory::forUser($user);

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id, 'is_editorial_only' => true]);

        $useCase = LicenseUseCase::create([
            'name' => 'Commercial License',
            'base_price' => 45000,
            'flatrate_tier' => 'original',
            'is_commercial' => true,
        ]);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/orders/checkout', [
                'items' => [
                    [
                        'photoId' => $photo->id,
                        'tier' => 'original',
                        'useCaseId' => $useCase->id,
                        'modifierIds' => [],
                    ],
                ],
                'billing_name' => 'Test', 'billing_street' => 'Str 1', 'billing_zip' => '1234', 'billing_city' => 'City', 'withdrawal_waived' => true,
            ]);

        $response->assertStatus(403);
        $response->assertJson(['error' => "Das Bild '{$photo->filename}' ist nur für redaktionelle Nutzung freigegeben."]);
    }

    public function test_admin_without_flatrate_pays_full_price()
    {
        $user = User::factory()->create(['flatrate_level' => 'none']);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
        $token = AuthTokenFactory::forUser($user);

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/orders/checkout', [
                'items' => [
                    [
                        'photoId' => $photo->id,
                        'tier' => 'original',
                        'useCaseId' => '11111111-1111-1111-1111-111111111111',
                        'modifierIds' => [],
                    ],
                ],
                'billing_name' => 'Test', 'billing_street' => 'Str 1', 'billing_zip' => '1234', 'billing_city' => 'City', 'withdrawal_waived' => true,
            ]);

        $response->assertStatus(200);
        $orderId = $response->json('order_id');

        // Use Case (Original) = 80€ Base * 4.0 (Keine Flatrate -> voller Preis)
        // Preis = 80€ (Base) * (Keine Modifikatoren) -> Backend Price Service gibt einfach Base zurück.
        $this->assertDatabaseHas('orders', ['id' => $orderId, 'total_amount' => 8000]);
    }

    public function test_checkout_rejects_duplicate_photo_ids()
    {
        $user = User::factory()->create(['flatrate_level' => 'none']);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::POWER_USER->value]));
        $token = AuthTokenFactory::forUser($user);

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $item = [
            'photoId' => $photo->id,
            'tier' => 'web',
            'useCaseId' => '11111111-1111-1111-1111-111111111111',
            'modifierIds' => [],
        ];

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/orders/checkout', [
                'items' => [$item, $item],
                'billing_name' => 'Test', 'billing_street' => 'Str 1', 'billing_zip' => '1234', 'billing_city' => 'City', 'withdrawal_waived' => true,
            ]);

        $response->assertStatus(422);
        $response->assertJson(['error' => 'Jedes Foto kann nur einmal bestellt werden.']);
        $this->assertSame(0, Order::count());
    }

    public function test_checkout_rejects_duplicate_photo_ids_in_non_canonical_uuid_spellings()
    {
        $user = User::factory()->create(['flatrate_level' => 'none']);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::POWER_USER->value]));
        $token = AuthTokenFactory::forUser($user);

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $item = [
            'photoId' => $photo->id,
            'tier' => 'web',
            'useCaseId' => '11111111-1111-1111-1111-111111111111',
            'modifierIds' => [],
        ];

        foreach ([strtoupper((string) $photo->id), str_replace('-', '', (string) $photo->id)] as $spelling) {
            $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
                ->postJson('/api/orders/checkout', [
                    'items' => [$item, array_merge($item, ['photoId' => $spelling])],
                    'billing_name' => 'Test', 'billing_street' => 'Str 1', 'billing_zip' => '1234', 'billing_city' => 'City', 'withdrawal_waived' => true,
                ]);

            $response->assertStatus(422);
            $response->assertJson(['error' => 'Jedes Foto kann nur einmal bestellt werden.']);
        }
        $this->assertSame(0, Order::count());
    }
}

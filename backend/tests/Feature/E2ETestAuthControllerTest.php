<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * The E2E session helper replaces the removed password login for browser
 * tests. It mints a full session for any e-mail, so its environment guard is
 * a security boundary: registered only in local/testing and refused again at
 * runtime.
 */
class E2ETestAuthControllerTest extends TestCase
{
    use RefreshDatabase;

    public function test_test_login_opens_a_session_for_an_existing_user(): void
    {
        User::factory()->create(['email' => 'e2e@example.com']);

        $response = $this->postJson('/api/test/login', ['email' => 'e2e@example.com']);

        $response->assertOk();
        $this->assertNotNull($response->getCookie('rp_jwt', false));
        $this->assertNotNull($response->getCookie('rp_jwt_refresh', false));
    }

    public function test_test_login_rejects_an_unknown_email(): void
    {
        $this->postJson('/api/test/login', ['email' => 'missing@example.com'])
            ->assertUnauthorized();
    }

    public function test_test_login_is_registered_in_testing_but_refuses_outside_local_and_testing(): void
    {
        User::factory()->create(['email' => 'e2e@example.com']);
        $this->assertTrue(Route::has('api.test.login'));

        $this->app['env'] = 'production';

        try {
            $this->postJson('/api/test/login', ['email' => 'e2e@example.com'])
                ->assertNotFound();
        } finally {
            $this->app['env'] = 'testing';
        }
    }
}

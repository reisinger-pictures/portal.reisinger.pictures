<?php

namespace Tests\Feature;

use App\Http\Middleware\AtomicThrottleRequests;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * F5: the public search/gallery/media and contract join routes used to carry
 * no throttle at all (bootstrap never calls `throttleApi()`), unlike the
 * neighbouring public endpoints that sit on `throttle:api`.
 *
 * Media delivery keeps a looser positional budget instead of `throttle:api`
 * (120/min): one gallery page legitimately loads many derivatives, so the
 * bound must stop scraping without breaking browsing. The count-first
 * contract-content GET and sign POST use specialized atomic limiters covered
 * by ContractRateLimitsTest. The Mollie webhook, `/ping` and signed MCP
 * transfer routes keep their existing budgets and must not gain
 * `throttle:api` here.
 */
class PublicThrottleTest extends TestCase
{
    use RefreshDatabase;

    /** @return array<string, string> route name => expected throttle middleware */
    private static function throttledPublicRoutes(): array
    {
        return [
            'api.search' => 'throttle:api',
            'api.search.locations' => 'throttle:api',
            'api.photos.context' => 'throttle:api',
            'api.galleries.show' => 'throttle:api',
            'api.media.serve' => 'throttle:600,1',
            'api.contracts.join.check' => 'throttle:api',
            'api.contracts.join.join' => 'throttle:api',
            'api.settings.brand-config' => 'throttle:api',
            'api.sitemap.galleries' => 'throttle:api',
            'api.sitemap.images' => 'throttle:api',
            'api.invites.check' => 'throttle:api',
            'api.org-invites.check' => 'throttle:api',
            'api.orders.quote-decode' => 'throttle:api',
        ];
    }

    public function test_public_heavy_routes_are_throttled_without_auth(): void
    {
        foreach (self::throttledPublicRoutes() as $name => $throttle) {
            $route = Route::getRoutes()->getByName($name);
            $this->assertNotNull($route, "Route {$name} ist nicht registriert.");

            $middleware = $route->gatherMiddleware();
            $this->assertContains($throttle, $middleware, "Route {$name} trägt {$throttle} nicht.");
            $this->assertNotContains('auth:api', $middleware, "Route {$name} darf öffentlich bleiben.");
        }
    }

    public function test_contract_content_get_keeps_its_count_first_limiter(): void
    {
        $route = Route::getRoutes()->getByName('api.contracts.sign.content');
        $this->assertNotNull($route, 'Route api.contracts.sign.content ist nicht registriert.');

        $middleware = $route->gatherMiddleware();
        $this->assertContains(
            AtomicThrottleRequests::class.':contract-content',
            $middleware,
        );
    }

    public function test_ping_webhook_and_signed_mcp_transfers_do_not_gain_the_api_limiter(): void
    {
        foreach (['api.ping', 'api.webhooks.mollie', 'api.mcp.files.download', 'api.mcp.files.upload'] as $name) {
            $route = Route::getRoutes()->getByName($name);
            $this->assertNotNull($route, "Route {$name} ist nicht registriert.");

            $this->assertNotContains(
                'throttle:api',
                $route->gatherMiddleware(),
                "Route {$name} muss ihr bestehendes Budget behalten.",
            );
        }
    }

    public function test_throttled_public_route_answers_429_past_the_api_limit(): void
    {
        // An unknown gallery slug answers 404 cheaply and throttling counts
        // before the controller runs, so the budget alone drives the 429.
        config(['app.throttle_api' => 2]);

        $this->getJson('/api/galleries/no-such-gallery')->assertNotFound();
        $this->getJson('/api/galleries/no-such-gallery')->assertNotFound();
        $this->getJson('/api/galleries/no-such-gallery')->assertStatus(429);
    }
}

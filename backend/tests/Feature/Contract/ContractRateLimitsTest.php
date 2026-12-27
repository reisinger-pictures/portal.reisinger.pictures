<?php

namespace Tests\Feature\Contract;

use App\Http\Middleware\AtomicThrottleRequests;
use App\Http\Middleware\CachePrivateNoStore;
use App\Models\User;
use App\Support\ActorIdentity;
use Illuminate\Cache\RateLimiter;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Request;
use Illuminate\Routing\Route;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

class ContractRateLimitsTest extends TestCase
{
    use RefreshDatabase;

    public function test_content_get_has_atomic_token_and_ip_buckets_and_blocks_a_distinct_token_spray(): void
    {
        $route = $this->routeFor('GET', '/api/contracts/sign/content-probe-token');
        $middleware = $route->gatherMiddleware();
        $this->assertContains(CachePrivateNoStore::class, $middleware);
        $this->assertContains(AtomicThrottleRequests::class.':contract-content', $middleware);

        /** @var list<Limit> $limits */
        $limits = $this->limitsFor('contract-content', 'GET', '/api/contracts/sign/content-probe-token');
        $this->assertCount(2, $limits);
        $this->assertSame(600, $limits[0]->maxAttempts);
        $this->assertSame('contract-content:ip:127.0.0.1', $limits[0]->key);
        $this->assertSame(30, $limits[1]->maxAttempts);
        $this->assertSame(
            'contract-content:token:'.hash('sha256', 'content-probe-token'),
            $limits[1]->key
        );
        $this->assertStringNotContainsString('content-probe-token', $limits[1]->key);

        // Model the prior 599 distinct guesses in this IP window. The next
        // token is admitted, but another fresh token from the same IP is 429.
        $ipKey = $this->atomicCacheKey('contract-content', $limits[0]->key);
        Cache::put($ipKey, 599, 60);
        Cache::put($ipKey.':timer', time() + 60, 60);

        $this->getJson('/api/contracts/sign/distinct-content-guess-one')->assertNotFound();
        $response = $this->getJson('/api/contracts/sign/distinct-content-guess-two')->assertStatus(429);
        $this->assertPrivateNoStore($response);
        $this->assertFalse(Cache::has($this->atomicCacheKey(
            'contract-content',
            'contract-content:token:'.hash('sha256', 'distinct-content-guess-two'),
        )), 'An IP-rejected token guess must not allocate a per-token cache row.');
    }

    public function test_content_token_limit_429_has_private_no_store(): void
    {
        $limits = $this->limitsFor('contract-content', 'GET', '/api/contracts/sign/content-token-limit');
        $tokenKey = $this->atomicCacheKey('contract-content', $limits[1]->key);
        Cache::put($tokenKey, 30, 60);
        Cache::put($tokenKey.':timer', time() + 60, 60);

        $response = $this->getJson('/api/contracts/sign/content-token-limit')
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.')
            ->assertHeader('X-RateLimit-Limit', '30')
            ->assertHeader('X-RateLimit-Remaining', '0')
            ->assertHeader('Retry-After');
        $this->assertPrivateNoStore($response);
    }

    public function test_join_api_throttle_429_has_private_no_store_for_get_and_post(): void
    {
        config(['app.throttle_api' => 1]);
        $limits = $this->limitsFor('api', 'GET', '/api/contracts/join/join-throttle-probe');
        $apiKey = md5('api'.$limits[0]->key);
        Cache::put($apiKey, 1, 60);
        Cache::put($apiKey.':timer', time() + 60, 60);

        $response = $this->getJson('/api/contracts/join/join-throttle-probe')
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.')
            ->assertHeader('X-RateLimit-Limit', '1')
            ->assertHeader('X-RateLimit-Remaining', '0')
            ->assertHeader('Retry-After');
        $this->assertPrivateNoStore($response);

        $response = $this->postJson('/api/contracts/join/join-throttle-probe', [
            'name' => 'Probe',
            'email' => 'probe@example.com',
        ])
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.')
            ->assertHeader('X-RateLimit-Limit', '1')
            ->assertHeader('X-RateLimit-Remaining', '0')
            ->assertHeader('Retry-After');
        $this->assertPrivateNoStore($response);
    }

    public function test_non_sign_api_routes_keep_the_single_generic_api_limit(): void
    {
        config(['app.throttle_api' => 37]);
        $limits = $this->limitsFor('api', 'GET', '/api/ping');

        $this->assertCount(1, $limits);
        $this->assertSame(37, $limits[0]->maxAttempts);
        $this->assertSame('127.0.0.1', $limits[0]->key);
    }

    public function test_all_public_contract_bearer_routes_apply_private_no_store_middleware(): void
    {
        foreach ([
            ['GET', '/api/contracts/join/join-probe'],
            ['POST', '/api/contracts/join/join-probe'],
            ['GET', '/api/contracts/sign/sign-probe'],
            ['POST', '/api/contracts/sign/sign-probe'],
            ['POST', '/api/contracts/sign/sign-probe/party-data'],
            ['GET', '/api/contracts/sign/sign-probe/download'],
            ['POST', '/api/contracts/sign/sign-probe/identity-document'],
            ['POST', '/api/contracts/sign/sign-probe/page-exit'],
        ] as [$method, $uri]) {
            $route = $this->routeFor($method, $uri);
            $this->assertContains(
                CachePrivateNoStore::class,
                $route->gatherMiddleware(),
                "{$method} {$uri} must apply private/no-store to ordinary responses.",
            );
        }
    }

    public function test_party_data_route_uses_the_atomic_api_throttle(): void
    {
        config(['app.throttle_api' => 1]);
        $token = 'party-data-probe';
        $route = $this->routeFor('POST', '/api/contracts/sign/'.$token.'/party-data');
        $middleware = $route->gatherMiddleware();

        $this->assertContains(CachePrivateNoStore::class, $middleware);
        $this->assertContains(AtomicThrottleRequests::class.':api', $middleware);
        $this->assertNotContains('throttle:api', $middleware);

        // Same real limits as the sign POST: the generic API/actor bucket
        // first, then the 10/min per-token bucket keyed by token hash.
        /** @var list<Limit> $limits */
        $limits = $this->limitsFor('api', 'POST', '/api/contracts/sign/'.$token.'/party-data');
        $this->assertCount(2, $limits);
        $this->assertSame(1, $limits[0]->maxAttempts);
        $this->assertSame('127.0.0.1', $limits[0]->key);
        $this->assertSame(10, $limits[1]->maxAttempts);
        $this->assertSame(
            'contract-sign:token:'.hash('sha256', $token),
            $limits[1]->key
        );
        $this->assertStringNotContainsString($token, $limits[1]->key);

        // The generic API bucket rejects first, without allocating the
        // per-token cache row (mirrors the sign POST ordering).
        $apiKey = md5('api'.$limits[0]->key);
        $this->assertSame($this->atomicCacheKey('api', $limits[0]->key), $apiKey);
        Cache::put($apiKey, 1, 60);
        Cache::put($apiKey.':timer', time() + 60, 60);

        $response = $this->postJson('/api/contracts/sign/'.$token.'/party-data', [])
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.');
        $this->assertPrivateNoStore($response);

        $tokenCacheKey = $this->atomicCacheKey('api', $limits[1]->key);
        $this->assertFalse(
            Cache::has($tokenCacheKey),
            'An API-rejected party-data request must not allocate a per-token cache row.',
        );
        $this->assertFalse(Cache::has($tokenCacheKey.':timer'));
    }

    public function test_signed_withdrawal_routes_apply_private_no_store_without_changing_throttles(): void
    {
        foreach ([
            ['GET', '/api/contracts/withdraw/00000000-0000-4000-8000-000000000001', 'throttle:30,1'],
            ['POST', '/api/contracts/withdraw/00000000-0000-4000-8000-000000000001', 'throttle:10,1'],
        ] as [$method, $uri, $throttle]) {
            $middleware = $this->routeFor($method, $uri)->gatherMiddleware();
            $this->assertContains(CachePrivateNoStore::class, $middleware);
            $this->assertContains('signed:relative', $middleware);
            $this->assertContains($throttle, $middleware);
        }

        foreach ([
            ['POST', '/api/contracts/withdraw/lookup'],
            ['GET', '/api/contracts/withdraw/form.pdf'],
        ] as [$method, $uri]) {
            $this->assertNotContains(
                CachePrivateNoStore::class,
                $this->routeFor($method, $uri)->gatherMiddleware(),
                "{$method} {$uri} remains an intentionally public withdrawal endpoint.",
            );
        }
    }

    public function test_method_mismatch_on_signed_withdrawal_path_is_no_store_but_public_paths_are_not(): void
    {
        // JSON requests pass the global mutation boundary so the router's
        // method-mismatch response is what gets classified here.
        $signedMismatch = $this->putJson('/api/contracts/withdraw/00000000-0000-4000-8000-000000000001');
        $signedMismatch->assertStatus(405);
        $this->assertPrivateNoStore($signedMismatch);

        // DELETE matches neither the POST lookup route nor the signed
        // GET/POST {contract} routes that also match these segments, so
        // both public paths produce a genuine router method mismatch.
        $publicMismatch = $this->deleteJson('/api/contracts/withdraw/lookup');
        $publicMismatch->assertStatus(405);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $publicMismatch->headers->get('Cache-Control'),
            'The public lookup path must not receive the bearer no-store policy.',
        );

        $publicMismatch = $this->deleteJson('/api/contracts/withdraw/form.pdf');
        $publicMismatch->assertStatus(405);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $publicMismatch->headers->get('Cache-Control'),
            'The public form.pdf path must not receive the bearer no-store policy.',
        );
    }

    public function test_all_mcp_bearer_routes_apply_private_no_store_middleware(): void
    {
        foreach ([
            ['POST', '/api/mcp'],
            ['POST', '/api/mcp/ordinary-rpc-secret'],
            ['GET', '/api/mcp/files/download'],
            ['POST', '/api/mcp/files/upload'],
        ] as [$method, $uri]) {
            $route = $this->routeFor($method, $uri);
            $this->assertContains(
                CachePrivateNoStore::class,
                $route->gatherMiddleware(),
                "{$method} {$uri} must apply private/no-store to ordinary responses.",
            );
        }
    }

    public function test_management_contract_serialization_routes_apply_private_no_store_middleware(): void
    {
        foreach ([
            ['GET', '/api/management/contracts'],
            ['POST', '/api/management/contracts'],
            ['GET', '/api/management/contracts/00000000-0000-4000-8000-000000000001'],
            ['PUT', '/api/management/contracts/00000000-0000-4000-8000-000000000001'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/open'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/reopen'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/close'],
            ['GET', '/api/management/contracts/00000000-0000-4000-8000-000000000001/instances'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/self'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/00000000-0000-4000-8000-000000000002/link'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/draft/append'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/draft/patch'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/00000000-0000-4000-8000-000000000002/identity/invalidate'],
            ['POST', '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/00000000-0000-4000-8000-000000000002/customer'],
            ['GET', '/api/management/contracts/00000000-0000-4000-8000-000000000001/download'],
            ['GET', '/api/management/contracts/00000000-0000-4000-8000-000000000001/preview'],
            ['GET', '/api/management/contracts/00000000-0000-4000-8000-000000000001/preview-pdf'],
        ] as [$method, $uri]) {
            $route = $this->routeFor($method, $uri);
            $this->assertContains(
                CachePrivateNoStore::class,
                $route->gatherMiddleware(),
                "{$method} {$uri} must protect the contract response from caching.",
            );
        }
    }

    public function test_global_mutation_boundary_rejection_is_no_store_on_contract_routes(): void
    {
        $response = $this->call(
            'POST',
            '/api/contracts/sign/mutation-boundary-probe',
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'text/plain'],
            'invalid',
        );
        $response
            ->assertStatus(415)
            ->assertExactJson(['error' => 'Unsupported mutation content type.']);
        $this->assertPrivateNoStore($response);
    }

    public function test_global_mutation_rejection_is_no_store_on_mcp_bearer_paths_but_not_management_paths(): void
    {
        $rpcResponse = $this->call(
            'POST',
            '/api/mcp/mutation-boundary-probe',
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'text/plain'],
            'invalid',
        );
        $rpcResponse->assertStatus(415);
        $this->assertPrivateNoStore($rpcResponse);

        $fileTransferResponse = $this->call(
            'POST',
            '/api/mcp/files/upload',
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'text/plain'],
            'invalid',
        );
        $fileTransferResponse->assertStatus(415);
        $this->assertPrivateNoStore($fileTransferResponse);

        $catalogResponse = $this->call(
            'POST',
            '/api/mcp/catalog',
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'text/plain'],
            'invalid',
        );
        $catalogResponse->assertStatus(415);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $catalogResponse->headers->get('Cache-Control'),
            'MCP catalog requests are management reads, not bearer-secret routes.',
        );

        $tokenManagementResponse = $this->call(
            'POST',
            '/api/mcp/tokens',
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'text/plain'],
            'invalid',
        );
        $tokenManagementResponse->assertStatus(415);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $tokenManagementResponse->headers->get('Cache-Control'),
            'MCP token-management requests are not bearer-secret routes.',
        );

        foreach ([
            '/api/management/contracts',
            '/api/management/contracts/00000000-0000-4000-8000-000000000001/open',
            '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers',
            '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/self',
            '/api/management/contracts/00000000-0000-4000-8000-000000000001/signers/00000000-0000-4000-8000-000000000002/link',
        ] as $uri) {
            $response = $this->call(
                'POST',
                $uri,
                [],
                [],
                [],
                ['CONTENT_TYPE' => 'text/plain'],
                'invalid',
            )->assertStatus(415);
            $this->assertPrivateNoStore($response);
        }
    }

    public function test_framework_method_mismatch_uses_bearer_classification_without_capturing_catalog(): void
    {
        $rpcRoute = $this->routeFor('POST', '/api/mcp/method-mismatch-secret');
        $this->assertSame('api.mcp.rpc', $rpcRoute->getName());
        $this->assertSame('api.mcp.catalog', $this->routeFor('GET', '/api/mcp/catalog')->getName());
        $this->assertSame('api.mcp.tokens.store', $this->routeFor('POST', '/api/mcp/tokens')->getName());

        $contractResponse = $this->putJson('/api/contracts/sign/method-mismatch-token', [])
            ->assertStatus(405);
        $this->assertPrivateNoStore($contractResponse);

        $response = $this->getJson('/api/mcp/method-mismatch-secret')
            ->assertStatus(405);
        $this->assertPrivateNoStore($response);

        $fileTransferResponse = $this->getJson('/api/mcp/files/upload')
            ->assertStatus(405);
        $this->assertPrivateNoStore($fileTransferResponse);

        $catalogResponse = $this->postJson('/api/mcp/catalog', [])
            ->assertStatus(405);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $catalogResponse->headers->get('Cache-Control'),
            'The framework exception policy must not classify MCP catalog paths as bearer routes.',
        );

        $managementResponse = $this->call(
            'PATCH',
            '/api/management/contracts/00000000-0000-4000-8000-000000000001/open',
        )->assertStatus(405);
        $this->assertPrivateNoStore($managementResponse);
    }

    public function test_sign_post_uses_an_ordered_atomic_api_bucket_before_the_token_bucket(): void
    {
        config(['app.throttle_api' => 1]);
        $token = 'sign-api-limit-probe';
        $route = $this->routeFor('POST', '/api/contracts/sign/'.$token);
        $middleware = app('router')->gatherRouteMiddleware($route);
        $this->assertContains(CachePrivateNoStore::class, $middleware);
        $this->assertContains(AtomicThrottleRequests::class.':api', $middleware);
        $this->assertNotContains('throttle:api', $middleware);
        $this->assertNull(app(RateLimiter::class)->limiter('contract-sign'));

        /** @var list<Limit> $limits */
        $limits = $this->limitsFor('api', 'POST', '/api/contracts/sign/'.$token);
        $this->assertCount(2, $limits);
        $this->assertSame(1, $limits[0]->maxAttempts);
        $this->assertSame('127.0.0.1', $limits[0]->key);
        $this->assertSame(10, $limits[1]->maxAttempts);
        $this->assertSame(
            'contract-sign:token:'.hash('sha256', $token),
            $limits[1]->key
        );
        $this->assertStringNotContainsString($token, $limits[1]->key);

        // The API/actor-IP limit is now the first atomic bucket. Reaching it
        // rejects before allocating or incrementing this request's token row.
        $apiKey = md5('api'.$limits[0]->key);
        $this->assertSame($this->atomicCacheKey('api', $limits[0]->key), $apiKey);
        $ordinaryApiLimits = $this->limitsFor('api', 'GET', '/api/ping');
        $this->assertSame(md5('api'.$ordinaryApiLimits[0]->key), $apiKey);
        $this->assertSame(
            md5('api'.$limits[1]->key),
            $this->atomicCacheKey('api', $limits[1]->key),
        );
        Cache::put($apiKey, 1, 60);
        Cache::put($apiKey.':timer', time() + 60, 60);

        $response = $this->postJson('/api/contracts/sign/'.$token, [])
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.');
        $this->assertPrivateNoStore($response);

        $tokenCacheKey = $this->atomicCacheKey('api', $limits[1]->key);
        $this->assertFalse(
            Cache::has($tokenCacheKey),
            'An API-rejected request must not allocate a per-token cache row.',
        );
        $this->assertFalse(Cache::has($tokenCacheKey.':timer'));
    }

    public function test_sign_token_bucket_429_has_private_no_store(): void
    {
        $token = 'sign-token-limit-probe';
        $limits = $this->limitsFor('api', 'POST', '/api/contracts/sign/'.$token);
        $tokenKey = $this->atomicCacheKey('api', $limits[1]->key);
        Cache::put($tokenKey, 10, 60);
        Cache::put($tokenKey.':timer', time() + 60, 60);

        $response = $this->postJson('/api/contracts/sign/'.$token, [])
            ->assertStatus(429)
            ->assertJsonPath('message', 'Too Many Attempts.')
            ->assertHeader('X-RateLimit-Limit', '10')
            ->assertHeader('X-RateLimit-Remaining', '0')
            ->assertHeader('Retry-After');
        $this->assertPrivateNoStore($response);
    }

    public function test_sign_api_bucket_preserves_the_configured_actor_identity_key(): void
    {
        config(['app.throttle_api' => 37]);
        $user = User::factory()->create();
        $limits = $this->limitsFor(
            'api',
            'POST',
            '/api/contracts/sign/actor-identity-probe',
            $user,
        );

        $this->assertSame(37, $limits[0]->maxAttempts);
        $this->assertSame(ActorIdentity::cacheIdentifier($user), $limits[0]->key);
    }

    public function test_identity_upload_uses_atomic_five_per_token_and_twenty_per_ip_limits(): void
    {
        $route = $this->routeFor('POST', '/api/contracts/sign/upload-probe-token/identity-document');
        $middleware = $route->gatherMiddleware();
        $this->assertContains(CachePrivateNoStore::class, $middleware);
        $this->assertContains(AtomicThrottleRequests::class.':contract-identity-upload', $middleware);
        $this->assertNotContains('throttle:20,1', $middleware);

        /** @var list<Limit> $limits */
        $limits = $this->limitsFor(
            'contract-identity-upload',
            'POST',
            '/api/contracts/sign/upload-probe-token/identity-document',
        );
        $this->assertCount(2, $limits);
        $this->assertSame(20, $limits[0]->maxAttempts);
        $this->assertSame('contract-identity-upload:ip:127.0.0.1', $limits[0]->key);
        $this->assertSame(5, $limits[1]->maxAttempts);
        $this->assertSame(
            'contract-identity-upload:token:'.hash('sha256', 'upload-probe-token'),
            $limits[1]->key
        );
        $this->assertStringNotContainsString('upload-probe-token', $limits[1]->key);

        for ($attempt = 0; $attempt < 5; $attempt++) {
            $this->postJson('/api/contracts/sign/upload-probe-token/identity-document', [])->assertNotFound();
        }
        $response = $this->postJson('/api/contracts/sign/upload-probe-token/identity-document', [])
            ->assertStatus(429);
        $this->assertPrivateNoStore($response);

        // The rejected sixth request must not consume the IP bucket. Fifteen
        // other token guesses reach the remaining aggregate budget; the 21st
        // accepted-or-rejected request from this IP is refused.
        for ($attempt = 0; $attempt < 15; $attempt++) {
            $this->postJson('/api/contracts/sign/upload-spray-'.$attempt.'/identity-document', [])->assertNotFound();
        }
        $response = $this->postJson('/api/contracts/sign/upload-spray-final/identity-document', [])
            ->assertStatus(429);
        $this->assertPrivateNoStore($response);
        $this->assertFalse(Cache::has($this->atomicCacheKey(
            'contract-identity-upload',
            'contract-identity-upload:token:'.hash('sha256', 'upload-spray-final'),
        )), 'An IP-rejected upload must not allocate a per-token cache row.');
    }

    public function test_framework_throttle_errors_for_download_and_page_exit_are_no_store(): void
    {
        foreach ([
            ['GET', '/api/contracts/sign/download-throttle-probe/download', 10],
            ['POST', '/api/contracts/sign/exit-throttle-probe/page-exit', 60],
        ] as [$method, $uri, $maxAttempts]) {
            $route = $this->routeFor($method, $uri);
            $cacheKey = sha1((string) $route->getDomain().'|127.0.0.1');
            Cache::put($cacheKey, $maxAttempts, 60);
            Cache::put($cacheKey.':timer', time() + 60, 60);

            $response = $method === 'GET'
                ? $this->getJson($uri)
                : $this->postJson($uri, []);

            $response
                ->assertStatus(429)
                ->assertJsonPath('message', 'Too Many Attempts.');
            $this->assertPrivateNoStore($response);

            Cache::forget($cacheKey);
            Cache::forget($cacheKey.':timer');
        }
    }

    private function routeFor(string $method, string $uri): Route
    {
        return app('router')->getRoutes()->match(Request::create($uri, $method));
    }

    /**
     * @return list<Limit>
     */
    private function limitsFor(string $name, string $method, string $uri, ?User $actor = null): array
    {
        $request = Request::create($uri, $method);
        $route = app('router')->getRoutes()->match($request);
        $request->setRouteResolver(fn () => $route);
        $request->setUserResolver(fn (?string $guard = null): ?User => $guard === 'api' ? $actor : null);

        $limiter = app(RateLimiter::class)->limiter($name);
        $this->assertNotNull($limiter, "The [{$name}] named limiter must be registered.");

        $limits = $limiter($request);

        return is_array($limits) ? $limits : [$limits];
    }

    private function atomicCacheKey(string $limiter, string $key): string
    {
        return md5($limiter.$key);
    }
}

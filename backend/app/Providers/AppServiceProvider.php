<?php

namespace App\Providers;

use App\Auth\McpOpaqueGuard;
use App\Auth\PortalAuthGuard;
use App\Auth\SanctumApiGuard;
use App\Contracts\PricingStrategy;
use App\Enums\UserRole;
use App\Mail\Transports\GmailRestTransport;
use App\Models\Customer;
use App\Models\McpAccessToken;
use App\Models\User;
use App\Observers\CustomerObserver;
use App\Pricing\ScopeLicensingStrategy;
use App\Pricing\VolumeLicensingStrategy;
use App\Services\AuthorizationService;
use App\Services\CouponService;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpTokenException;
use App\Services\Mcp\McpToolRegistry;
use App\Services\MolliePaymentService;
use App\Services\PricingStrategyResolver;
use App\Services\VolumePresetService;
use App\Support\ActorIdentity;
use App\Support\BearerRouteCachePolicy;
use App\Support\BrandRegistry;
use App\Support\CheckoutKey;
use App\Support\UuidDatabaseFailedJobProvider;
use App\Support\UuidDatabaseQueueConnector;
use ArrayObject;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Http\Exceptions\ThrottleRequestsException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;
use Symfony\Component\HtmlSanitizer\HtmlSanitizerConfig;
use Symfony\Component\HttpFoundation\Response;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        // V001 defines jobs.id as a UUID, while Laravel's stock database
        // connector uses insertGetId() and assumes an auto-increment key. Use
        // the compatible queue writer for both normal dispatch and worker
        // releases; the UUID is only a physical queue-row key.
        $app = $this->app;
        $this->app->afterResolving('queue', function ($queue) use ($app): void {
            $queue->extend('database', fn (): UuidDatabaseQueueConnector => new UuidDatabaseQueueConnector(
                $app->make('db'),
            ));
        });

        // V001 also requires a physical UUID for failed_jobs.id, while
        // Laravel's database-uuids provider normally relies on an auto-increment
        // id. Keep the standard failed-job contract with a schema-compatible
        // provider instead of changing the deployed table shape.
        if ($app['config']->get('queue.failed.driver') === 'database-uuids') {
            $this->app->extend('queue.failer', fn ($provider, $app) => $provider instanceof UuidDatabaseFailedJobProvider
                ? $provider
                : new UuidDatabaseFailedJobProvider(
                    $app->make('db'),
                    $app['config']->get('queue.failed.database'),
                    $app['config']->get('queue.failed.table', 'failed_jobs'),
                ));
        }

        $this->app->singleton(HtmlSanitizer::class, function ($app) {
            $config = (new HtmlSanitizerConfig)
                ->allowElement('p')
                ->allowElement('h1')
                ->allowElement('h2')
                ->allowElement('h3')
                ->allowElement('h4')
                ->allowElement('strong')
                ->allowElement('em')
                ->allowElement('u')
                ->allowElement('s')
                ->allowElement('ul')
                ->allowElement('ol')
                ->allowElement('li')
                ->allowElement('br')
                ->allowElement('a', ['href', 'title', 'target', 'rel'])
                ->allowElement('table')
                ->allowElement('thead')
                ->allowElement('tbody')
                ->allowElement('tr')
                ->allowElement('th')
                ->allowElement('td');

            return new HtmlSanitizer($config);
        });

        $this->app->bind(PricingStrategy::class, function ($app) {
            // The context resolution is the resolver's own: `resolve()` without
            // an argument normalises the active brand exactly like the public
            // endpoint (`SettingsController::resolveLicensePricingContext()`).
            // Passing `BrandRegistry::currentOrDefault()->value` here would let
            // the two call sites disagree: that helper falls back to the enum's
            // B2B brand for a context whose id is outside `App\Enums\Brand`.
            $strategy = $app->make(PricingStrategyResolver::class)->resolve();

            return match ($strategy) {
                PricingStrategyResolver::VOLUME_LICENSING => new VolumeLicensingStrategy(
                    $app->make(VolumePresetService::class)
                        ->resolveDefaultForBrand(BrandRegistry::currentOrDefault()),
                    $app->make(CouponService::class)
                ),
                default => new ScopeLicensingStrategy,
            };
        });

        // Mollie: the SDK client must never be built by the container without
        // the configured server key. Bind the adapter explicitly so its lazy
        // `client()` remains the only place an SDK client is constructed.
        $this->app->bind(MolliePaymentService::class, fn (): MolliePaymentService => new MolliePaymentService);

        // One authorization service instance per request (and per queue job).
        //
        // The service itself is stateless; the request-scoped memo of the org
        // group scope lives in the store below. The shared instance is still
        // worth having: it keeps `app(AuthorizationService::class)` from
        // building a new object for every call.
        $this->app->scoped(AuthorizationService::class, fn (): AuthorizationService => new AuthorizationService);

        // The request-scoped memo of the org group scopes.
        //
        // The memo lives in the container and not in the service instance, so
        // that the invalidation reaches *every* service instance — including
        // one that was constructed directly (`new AuthorizationService`) and
        // therefore is not the container's shared instance. A service that
        // held the memo itself would keep a stale scope after a write.
        //
        // The lifetime of a scoped binding is the lifetime of the scoped
        // instances: Laravel flushes them before every queue job
        // (`QueueServiceProvider` → `forgetScopedInstances()`); for HTTP the
        // reset comes from the deployment's request model — php-fpm builds a
        // fresh application instance per request
        // (`deployment/backend-supervisor.sh` → `php-fpm -F`) and the
        // scheduler is a fresh process every minute. A long-lived worker that
        // reuses one application instance across requests (Octane or a
        // comparable SAPI) would keep the memo and would have to flush the
        // scoped instances itself.
        $this->app->scoped(
            AuthorizationService::ORG_GROUP_SCOPE_STORE,
            fn (): ArrayObject => new ArrayObject,
        );

        // A write to the `gallery_group_org` pivot or to the `gallery_groups`
        // tree revokes delegations. The memoized org group scope must not
        // survive such a write, otherwise a later read in the same request
        // would answer with a scope that was just revoked.
        //
        // The invalidation is wired centrally instead of at every mutation
        // point (`OrgController::syncGroups()`,
        // `GalleryService::storeGroup()/updateGroup()`), so a write path
        // cannot forget it.
        //
        // The guard listens on two hooks, because each one covers the failure
        // mode of the other:
        //
        // - the connection hook survives the query-counting test helpers,
        //   which remove the `QueryExecuted` listeners from the event
        //   dispatcher (`DB::getEventDispatcher()->forget(...)`),
        // - the dispatcher listener survives a `DB::purge()`, which replaces
        //   the Connection object and with it the connection's own callbacks.
        //
        // The connection hook is registered on the default connection only —
        // the scope queries run on it. The dispatcher listener sees the
        // statements of every connection, so a model on a non-default
        // connection would be covered as well. No model sets a non-default
        // connection today.
        //
        // Neither hook opens a database connection: the connection only
        // connects on its first query.
        DB::beforeExecuting(function (string $query): void {
            if (! AuthorizationService::mutatesOrgGroupScope($query)) {
                return;
            }

            app(AuthorizationService::class)->invalidateOrgGroupScope();
        });

        Event::listen(QueryExecuted::class, function (QueryExecuted $query): void {
            if (! AuthorizationService::mutatesOrgGroupScope($query->sql)) {
                return;
            }

            app(AuthorizationService::class)->invalidateOrgGroupScope();
        });
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        Gate::define('manage-catalog', fn ($user) => app(AuthorizationService::class)->isSuperAdmin($user));

        Gate::define('manage-users', function ($user) {
            $svc = app(AuthorizationService::class);

            return $svc->isAdmin($user) || $svc->isOrgAdmin($user);
        });

        Gate::define('purchase-upgrades', function ($user) {
            $svc = app(AuthorizationService::class);
            if ($svc->isReservedNullBrandActor($user) || $svc->isTransientGuest($user)) {
                return false;
            }

            return ! $svc->isClient($user) || $svc->isPrivileged($user);
        });

        Gate::define('purchase-on-invoice', function ($user) {
            $svc = app(AuthorizationService::class);
            if ($svc->isReservedNullBrandActor($user) || $svc->isTransientGuest($user)) {
                return false;
            }

            $user->loadMissing('roles');
            $roleNames = $user->roles->pluck('name')->all();
            $isClient = in_array(UserRole::CLIENT->value, $roleNames);
            $isPrivileged = in_array(UserRole::POWER_USER->value, $roleNames)
                || in_array(UserRole::ADMIN->value, $roleNames)
                || in_array(UserRole::SUPER_ADMIN->value, $roleNames);

            return $isClient || $isPrivileged;
        });

        // #486: the `api` guard resolves a bearer Sanctum token first and the
        // opaque browser session cookie second (PortalAuthGuard). The guard
        // name stays `api` (D-74).
        Auth::extend('portal_auth', function ($app, string $name, array $config) {
            $guard = new SanctumApiGuard(
                $app->make(PortalAuthGuard::class),
                $app['request'],
                $app->make('auth')->createUserProvider($config['provider'] ?? null),
            );
            $app->refresh('request', $guard, 'setRequest');

            return $guard;
        });

        // D-139: `mcp_opaque` is a dedicated credential driver. It resolves the
        // secret from the URL segment or an explicit Bearer header, re-reads
        // the owner and brand on every request and exposes the effective
        // permission IDs to the controller. The browser cookie and the `api`
        // guard are never consulted here.
        Auth::extend('mcp_opaque', function ($app, string $name, array $config) {
            $tokens = $app->make(McpAccessTokenService::class);
            $registry = $app->make(McpToolRegistry::class);
            $bruteForce = $app->make(McpBruteForceGuard::class);
            $provider = $app->make('auth')->createUserProvider($config['provider'] ?? null);

            $guard = new McpOpaqueGuard(function (Request $request) use ($tokens, $registry, $bruteForce, $provider) {
                // Trusted-proxy boundary (D-50): only REMOTE_ADDR and the
                // proxy-set X-Forwarded-For are trusted by the kernel.
                $ip = (string) $request->ip();
                $bruteForce->assertNotBlocked($ip);

                if (! $tokens->credentialAllowed($request)) {
                    return null;
                }

                $secret = $tokens->credentialFrom($request);
                $token = $secret !== null ? $tokens->resolve($secret) : null;
                $user = $token !== null ? $provider?->retrieveById((string) $token->user_id) : null;

                try {
                    if ($token !== null && $user instanceof User) {
                        $tokens->assertUsable($token, $user);
                        $tokens->assertIpAllowed($token, $ip);
                    }
                } catch (McpTokenException) {
                    $token = null;
                }

                if ($token === null || ! $user instanceof User) {
                    // Count invalid guesses only. No lookup outcome is exposed
                    // and no token is modified: guessing cannot revoke a token.
                    $bruteForce->recordFailure($ip);
                    $bruteForce->assertNotBlocked($ip);

                    return null;
                }

                $permissions = array_values(array_intersect(
                    $registry->permissionsFor($user),
                    $token->scopes ?? [],
                ));
                $tokens->recordUse($token, $request);
                $request->attributes->set('mcp_token', $token);
                $request->attributes->set('mcp_permissions', $permissions);

                return $user;
            }, $app['request'], $provider);
            $app->refresh('request', $guard, 'setRequest');

            return $guard;
        });

        // Den neuen Custom Transport in Laravel's Mail-Manager integrieren
        Mail::extend('gmail_rest', function (array $config) {
            return new GmailRestTransport(
                $config['client_id'] ?? env('OAUTH_CLIENT_ID'),
                $config['client_secret'] ?? env('OAUTH_CLIENT_SECRET'),
                $config['refresh_token'] ?? env('OAUTH_REFRESH_TOKEN')
            );
        });

        RateLimiter::for('api', function (Request $request) {
            $limit = Limit::perMinute(config('app.throttle_api', 120))->by(
                $request->user('api')
                    ? ActorIdentity::cacheIdentifier($request->user('api'))
                    : $request->ip()
            );
            $routeName = $request->route()?->getName();

            if (in_array($routeName, [
                'api.contracts.sign.sign',
                'api.contracts.sign.party-data',
            ], true)) {
                $limit->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                    $request,
                    $headers,
                ));

                return [
                    $limit,
                    Limit::perMinute(10)
                        ->by('contract-sign:token:'.hash('sha256', (string) $request->route('personalToken')))
                        ->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                            $request,
                            $headers,
                        )),
                ];
            }

            if (in_array($routeName, [
                'api.contracts.join.check',
                'api.contracts.join.join',
            ], true)) {
                $limit->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                    $request,
                    $headers,
                ));
            }

            return $limit;
        });

        // D-139: default per-token budget is 120 req/min (config/mcp.php).
        // The bucket is keyed by the token hash, never the raw secret. Without
        // a usable credential the key is an IP bucket; no browser cookie can
        // promote itself into an MCP identity here.
        RateLimiter::for('mcp', static function (Request $request): Limit {
            $tokens = app(McpAccessTokenService::class);
            $secret = $tokens->credentialAllowed($request) ? $tokens->credentialFrom($request) : null;

            return Limit::perMinute(max(1, (int) config('mcp.throttle_per_token', 120)))->by(
                $secret !== null ? McpAccessToken::hashSecret($secret) : 'mcp-anon-'.$request->ip()
            );
        });

        // Default global budget is 600 req/min (config/mcp.php). Brand-bound
        // traffic shares one bucket; with no host brand the trusted source IP
        // is used. Neither key contains a secret or a client-supplied header.
        RateLimiter::for('mcp-global', static function (Request $request): Limit {
            $key = BrandRegistry::currentIdOrNull() ?? 'ip:'.$request->ip();

            return Limit::perMinute(max(1, (int) config('mcp.throttle_global', 600)))->by('mcp-global:'.$key);
        });

        // Not a dead registration: no route carries `throttle:checkout` — the
        // checkout quota is enforced in `CheckoutRiskService::assertCheckoutQuotaAllowed()`,
        // which counts the same three buckets itself. This limiter is the
        // *declaration* of those bounds: the test
        // `tests/Feature/CheckoutRateLimitTest.php` reads
        // `RateLimiter::limiter('checkout')` and pins that the user/hour,
        // IP/hour and IP/day bounds map onto the same config keys
        // (`app.checkout_throttle_*`) and the same `CheckoutKey` key shape the
        // service uses. Removing this registration would silently drop that
        // declared contract.
        RateLimiter::for('checkout', function (Request $request): array {
            $user = $request->user('api');
            $ip = $request->ip();

            return [
                Limit::perHour(max(1, (int) config('app.checkout_throttle_user_per_hour', 5)))
                    ->by($user ? CheckoutKey::user($user, 'checkout-quota') : CheckoutKey::ip($ip, 'checkout-quota')),
                Limit::perHour(max(1, (int) config('app.checkout_throttle_ip_per_hour', 10)))
                    ->by(CheckoutKey::ip($ip, 'checkout-quota-hour')),
                Limit::perDay(max(1, (int) config('app.checkout_throttle_ip_per_day', 30)))
                    ->by(CheckoutKey::ip($ip, 'checkout-quota-day')),
            ];
        });

        RateLimiter::for('coupon-validate', fn (Request $request) => Limit::perMinute(10)->by(
            $request->user('api')
                ? ActorIdentity::cacheIdentifier($request->user('api'))
                : $request->ip()
        ));

        // The signing page polls its content endpoint every few seconds. Keep
        // the per-token budget above legitimate polling, and add an aggregate
        // per-IP bucket so random-token sprays cannot evade counting. Both
        // buckets use the count-first middleware (SEC-20261018-12); token
        // secrets enter cache keys only as SHA-256 digests.
        RateLimiter::for('contract-content', fn (Request $request) => [
            Limit::perMinute(600)
                ->by('contract-content:ip:'.$request->ip())
                ->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                    $request,
                    $headers,
                )),
            Limit::perMinute(30)
                ->by('contract-content:token:'.hash('sha256', (string) $request->route('personalToken')))
                ->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                    $request,
                    $headers,
                )),
        ]);

        // Identity uploads are public and can invoke OCR. Bound both a single
        // signer's token and aggregate traffic from one IP atomically; the
        // personal token is represented in cache keys only by its SHA-256 hash.
        RateLimiter::for('contract-identity-upload', fn (Request $request) => [
            Limit::perMinute(20)
                ->by('contract-identity-upload:ip:'.$request->ip())
                ->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                    $request,
                    $headers,
                )),
            Limit::perMinute(5)->by(
                'contract-identity-upload:token:'.hash('sha256', (string) $request->route('personalToken'))
            )->response(fn (Request $request, array $headers): Response => $this->renderNoStoreThrottleResponse(
                $request,
                $headers,
            )),
        ]);

        // Dedicated bucket for the public model-registration endpoints. A named
        // limiter gets its own cache key (md5(name.key)) instead of sharing the
        // positional `sha1(domain|ip)` key with the auth routes — otherwise a
        // burst of login/invite traffic in E2E (or behind NAT) would consume the
        // model-registration budget. Kept bounded in every environment.
        RateLimiter::for('model-registration', fn (Request $request) => Limit::perMinute(
            (int) config('app.throttle_model_registration', 10)
        )->by($request->ip()));

        // AIS-3: both AI POST endpoints bill a provider on every call and may
        // decode a ~40M-pixel image (~160 MB) through GD. The generic
        // `throttle:api` (120/min) is far too permissive for that. This limiter
        // is registered here, not in routes/api.php: `php artisan optimize` runs
        // `route:cache` in production, which skips loading the route files, so a
        // routes-file registration would leave the named limiter undefined at
        // runtime and turn the endpoint into a 500.
        RateLimiter::for('ai-generate', fn (Request $request) => Limit::perMinute(
            max(1, (int) config('app.throttle_ai_generate', 5))
        )->by(
            $request->user('api')
                ? ActorIdentity::cacheIdentifier($request->user('api'))
                : $request->ip()
        ));

        // Reset brand state before each queue job to prevent stale config carrying over
        // between jobs in long-running queue workers (php artisan queue:work).
        // Consumers like InvoiceMail::build() call BrandRegistry::set() explicitly, so they
        // remain unaffected.
        Queue::before(function () {
            BrandRegistry::reset();
            // Also drop the memoized brand-config cache so a brand-settings write
            // (DB overlay) performed in a previous job is picked up fresh by the
            // next job. clearCache() is idempotent (no-op when nothing cached).
            BrandRegistry::clearCache();
        });

        // DSGVO general safety net: any Customer deletion also queues the
        // encrypted age proof / person photo cleanup and Scout removal after
        // the database commit.
        Customer::observe(CustomerObserver::class);
    }

    /**
     * Render Laravel's normal throttle exception response, then prevent caching
     * of responses tied to a contract credential.
     *
     * @param  array<string, string>  $headers
     */
    private function renderNoStoreThrottleResponse(Request $request, array $headers): Response
    {
        $exception = new ThrottleRequestsException('Too Many Attempts.', null, $headers);
        $response = $this->app->make(ExceptionHandler::class)->render($request, $exception);

        return BearerRouteCachePolicy::apply($response, $request);
    }
}

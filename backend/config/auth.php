<?php

use App\Models\User;
use App\Services\Auth\AuthTokenService;

return [
    'defaults' => [
        // Standardmäßig nutzen wir sofort die API (Sanctum), nicht das Session-basierte 'web'
        'guard' => env('AUTH_GUARD', 'api'),
        'passwords' => env('AUTH_PASSWORD_BROKER', 'users'),
    ],

    /*
    |--------------------------------------------------------------------------
    | JWT -> Sanctum migration driver (Portal #9, Phase 3)
    |--------------------------------------------------------------------------
    |
    | The `api` guard is backed by Sanctum (D-73/D-74). The guard NAME `api`
    | never changes; the JWT package and its legacy driver are gone (D-77).
    | The browser holds one opaque httpOnly session cookie (D-75 superseded,
    | see features/auth/01-roles-and-access.md §8); `rp_jwt`/`rp_jwt_refresh`
    | are legacy names. The 240-minute window below applies to short-lived
    | bearer tokens from AuthTokenService (D-76); self-service personal access
    | tokens have their own lifetime (`api_tokens.ttl_days`).
    |
    */
    'migration' => [
        'driver' => env('AUTH_DRIVER', 'sanctum'),
        // Short-lived bearer tokens from AuthTokenService keep the
        // 240-minute window (D-76); self-service personal access tokens
        // from /api/auth/tokens are long-lived (see `api_tokens`).
        'access_ttl' => (int) env('AUTH_ACCESS_TTL', 240),
    ],

    /*
    |--------------------------------------------------------------------------
    | Self-service API tokens (#484)
    |--------------------------------------------------------------------------
    |
    | Personal access tokens for browserless clients (Lightroom plugin) are
    | created in the profile, stored in the client's OS keychain and have no
    | silent refresh. The lifetime is a deliberate product decision recorded
    | in features/auth/01-roles-and-access.md §8.
    |
    */
    'api_tokens' => [
        // Both values are product defaults owned by AuthTokenService; the
        // environment can only override the lifetime, never the name.
        'default_name' => AuthTokenService::DEFAULT_API_TOKEN_NAME,
        'ttl_days' => (int) (env('AUTH_API_TOKEN_TTL_DAYS') ?: AuthTokenService::DEFAULT_API_TOKEN_TTL_DAYS),
    ],

    /*
    |--------------------------------------------------------------------------
    | Opaque browser sessions (#486)
    |--------------------------------------------------------------------------
    |
    | The browser authenticates with one httpOnly `rp_session` cookie
    | (production `__Host-rp_session`) whose SHA-256 hash is the primary key of
    | `browser_sessions`. Idle windows slide, absolute windows are hard caps.
    | Customers get 12h idle / 7d absolute, admins 72h idle / 30d absolute;
    | every value is overridable per deployment.
    |
    */
    'browser' => [
        // Null derives the name from the environment: `__Host-rp_session`
        // outside local/testing, `rp_session` there (the prefix requires
        // Secure, which plain-HTTP dev/test cannot satisfy).
        'cookie' => env('AUTH_BROWSER_COOKIE'),
        'idle_ttl' => (int) env('AUTH_BROWSER_IDLE_TTL', 720),
        'absolute_ttl' => (int) env('AUTH_BROWSER_ABSOLUTE_TTL', 10080),
        'admin_idle_ttl' => (int) env('AUTH_BROWSER_ADMIN_IDLE_TTL', 4320),
        'admin_absolute_ttl' => (int) env('AUTH_BROWSER_ADMIN_ABSOLUTE_TTL', 43200),
        // last_seen_at / sliding idle write interval in minutes.
        'touch_interval' => (int) env('AUTH_BROWSER_TOUCH_INTERVAL', 5),
    ],

    'guards' => [
        'web' => [
            'driver' => 'session',
            'provider' => 'users',
        ],
        'api' => [
            // D-74: the guard NAME stays `api`; only its driver changed.
            // #486: `portal_auth` resolves a Bearer token through the Sanctum
            // transient trust path and otherwise an opaque browser session.
            // It is registered by AppServiceProvider.
            'driver' => 'portal_auth',
            'provider' => 'users',
        ],
        'mcp' => [
            // D-139: separate opaque credential. Never falls back to the
            // browser cookie/api guard, and never becomes the default guard.
            'driver' => 'mcp_opaque',
            'provider' => 'users',
        ],
    ],

    'providers' => [
        'users' => [
            // The legacy transient provider only existed to read JWT claims in
            // retrieveById(). Sanctum resolves guests in SanctumTransientGuard,
            // so the plain Eloquent provider also restores web-guard resolution
            // by id (D-77).
            'driver' => 'eloquent',
            'model' => env('AUTH_MODEL', User::class),
        ],
    ],

    'passwords' => [
        'users' => [
            'provider' => 'users',
            'table' => env('AUTH_PASSWORD_RESET_TOKEN_TABLE', 'password_reset_tokens'),
            'expire' => 60,
            'throttle' => 60,
        ],
    ],

    'password_timeout' => env('AUTH_PASSWORD_TIMEOUT', 10800),
];

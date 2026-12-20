<?php

namespace App\Auth;

use App\Models\BrowserSession;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use Illuminate\Http\Request;

/**
 * Credential resolution for the `api` guard (#486).
 *
 * Priority is explicit:
 * 1. An `Authorization` header is a machine/plugin credential and resolves
 *    only through the existing Sanctum trust path
 *    (`SanctumTransientGuard::resolveCredential()`). The header decides by its
 *    mere presence: a malformed or empty bearer value resolves to no user and
 *    never falls back to a cookie.
 * 2. Without an `Authorization` header the opaque `rp_session` cookie
 *    resolves to a server-side browser session.
 *
 * `rp_jwt` / `rp_jwt_refresh` are no longer read anywhere.
 */
final class PortalAuthGuard
{
    public function __construct(
        private readonly SanctumTransientGuard $sanctum,
        private readonly BrowserSessionService $sessions,
    ) {}

    public function __invoke(Request $request): ?User
    {
        if ($request->headers->has('Authorization')) {
            $bearer = $request->bearerToken();

            return is_string($bearer) && $bearer !== ''
                ? $this->sanctum->resolveCredential($bearer)
                : null;
        }

        $session = $this->sessions->resolve($request->cookie($this->sessions->cookieName()));

        return $session instanceof BrowserSession ? $this->sessions->user($session) : null;
    }
}

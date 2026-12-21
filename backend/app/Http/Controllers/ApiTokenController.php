<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Auth\SanctumTransientGuard;
use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Services\AuthorizationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Laravel\Sanctum\PersonalAccessToken;

/**
 * Self-service API tokens for the Lightroom plugin (issue #484).
 *
 * The plugin is a native client without a browser, so it cannot hold the
 * opaque browser session cookie; it authenticates as a Bearer credential
 * against the `api` guard (Sanctum transient trust path, D-73/D-74). Issued
 * tokens carry no abilities, not a `tp1:` claim payload: for a registered
 * account the guard already resolves the actor from the token's morph, and
 * abilities are transport only (D-78), so an empty list decodes to empty
 * transient claims and grants no wildcard authority to any future
 * `auth:sanctum` consumer. A token named `refresh` is a legacy credential the
 * guard refuses; it is never offered here.
 *
 * Minting requires the browser session: a Bearer credential must not be
 * able to mint an independent successor, so revoking a leaked token really
 * ends the credential graph. Listing and revoking stay available to Bearer
 * clients.
 *
 * Every route is `auth:api`, every lookup is scoped to the current user and a
 * foreign or unknown id answers 404, so token existence cannot be probed.
 * The plaintext leaves the server exactly once, in the store response; the
 * table keeps only its SHA-256 hash and nothing is logged.
 *
 * The `personal_access_tokens` writes are owned by {@see AuthTokenService}:
 * the controller validates and scopes, the service issues and revokes (and
 * audits a revocation by id/name, never by token value).
 */
final class ApiTokenController extends Controller
{
    /**
     * Own tokens, newest first. Legacy `refresh` rows are hidden: the guard
     * refuses them as credentials, so offering them for plugin use would be a
     * lie.
     */
    public function index(Request $request): JsonResponse
    {
        $user = $this->registeredActor($request);
        if (! $user instanceof User) {
            return $this->forbidGuest();
        }

        $tokens = $user->tokens()
            ->where('name', '!=', SanctumTransientGuard::LEGACY_REFRESH_NAME)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->get()
            ->map(static fn (PersonalAccessToken $token): array => self::serialize($token))
            ->values()
            ->all();

        return response()->json([
            'tokens' => $tokens,
            // The profile form shows the same default the backend applies, so
            // the name exists once (config) instead of once per stack.
            'default_name' => app(AuthTokenService::class)->apiTokenName(),
        ]);
    }

    /**
     * Issue one long-lived plugin token. The plaintext is shown exactly once;
     * only the hash is stored.
     */
    public function store(Request $request): JsonResponse
    {
        $user = $this->registeredActor($request);
        if (! $user instanceof User) {
            return $this->forbidGuest();
        }

        $bearer = $request->bearerToken();
        if (is_string($bearer) && $bearer !== '') {
            return response()->json([
                'error' => 'API-Tokens können nur in der Browser-Sitzung erstellt werden.',
            ], 403);
        }

        $data = $request->validate([
            'name' => [
                'sometimes',
                'required',
                'string',
                'max:64',
                Rule::notIn([SanctumTransientGuard::LEGACY_REFRESH_NAME]),
            ],
        ], [
            'name.not_in' => 'Der Name "refresh" ist Legacy-Credentials vorbehalten.',
            'name.max' => 'Der Name darf höchstens 64 Zeichen lang sein.',
        ]);

        $name = $data['name'] ?? null;
        $issued = app(AuthTokenService::class)->issueApiToken($user, $name);

        return response()->json([
            'token' => $issued['token'],
            'name' => $issued['name'],
            'expires_at' => $issued['expires_at']->toIso8601String(),
        ], 201)->header('Cache-Control', 'no-store');
    }

    /**
     * Revoke one own token. Legacy `refresh` rows are revocable on purpose
     * (removing an old credential is desirable) even though they are never
     * listed; a foreign id stays a 404 either way.
     */
    public function destroy(Request $request, string $token): JsonResponse
    {
        $user = $this->registeredActor($request);
        if (! $user instanceof User) {
            return $this->forbidGuest();
        }

        // Token ids are bigint. A non-numeric segment must be a 404 here and
        // never reach PostgreSQL's integer comparison (SQLSTATE 22P02).
        if (! ctype_digit($token)) {
            abort(404);
        }

        $record = $user->tokens()->whereKey((int) $token)->first();
        if (! $record instanceof PersonalAccessToken) {
            abort(404);
        }

        app(AuthTokenService::class)->revokeApiToken($user, $record);

        return response()->json(['success' => true]);
    }

    /**
     * The persisted account behind the request, or null for a DB-less guest
     * (the guard hydrates those from invite claims; they own no token store).
     */
    private function registeredActor(Request $request): ?User
    {
        $user = $request->user();
        if (! $user instanceof User) {
            abort(401);
        }

        return $user->exists && app(AuthorizationService::class)->isPersistedRegisteredUser($user)
            ? $user
            : null;
    }

    private function forbidGuest(): JsonResponse
    {
        return response()->json([
            'error' => 'API-Tokens sind nur für registrierte Konten verfügbar.',
        ], 403);
    }

    /**
     * @return array{id: string, name: string, created_at: ?string, last_used_at: ?string, expires_at: ?string}
     */
    private static function serialize(PersonalAccessToken $token): array
    {
        return [
            'id' => (string) $token->getKey(),
            'name' => (string) $token->name,
            'created_at' => $token->created_at?->toIso8601String(),
            'last_used_at' => $token->last_used_at?->toIso8601String(),
            'expires_at' => $token->expires_at?->toIso8601String(),
        ];
    }
}

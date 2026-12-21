<?php

namespace App\Http\Controllers;

use App\Enums\Brand;
use App\Exceptions\OidcException;
use App\Models\ExternalIdentity;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\Auth\OidcService;
use App\Services\AuthorizationService;
use App\Services\DeferredAutoJoin;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * SSO login through Authentik (issues #478/#479).
 *
 * The OIDC exchange is server-side; the browser only ever holds the short-lived
 * transaction cookie (state binding) and, after success, one opaque
 * `rp_session` cookie (#486). Roles and brand stay local decisions (D-78): an
 * IdP claim never grants a role.
 */
class OidcController extends Controller
{
    public function __construct(private readonly OidcService $oidc) {}

    public function redirect(Request $request): RedirectResponse
    {
        if (! $this->oidc->enabled()) {
            return $this->errorRedirect(OidcException::DISABLED);
        }

        if (! $this->oidc->configured()) {
            Log::warning('auth.oidc_not_configured');

            return $this->errorRedirect(OidcException::NOT_CONFIGURED);
        }

        try {
            $transaction = $this->oidc->beginTransaction();
            $url = $this->oidc->authorizationUrl(
                $transaction['state'],
                $transaction['nonce'],
                $transaction['code_challenge'],
            );
        } catch (OidcException $exception) {
            return $this->failureRedirect($exception);
        }

        return redirect()
            ->away($url)
            ->withCookie($this->transactionCookie($transaction['transaction_id']));
    }

    public function callback(Request $request): RedirectResponse
    {
        if (! $this->oidc->enabled()) {
            return $this->errorRedirect(OidcException::DISABLED);
        }

        // An IdP-side refusal (`error=...`) is answered with our own fixed code;
        // the IdP text is never reflected.
        if ($request->query('error') !== null) {
            Log::warning('auth.oidc_idp_error', [
                'error' => is_string($request->query('error')) ? substr($request->query('error'), 0, 64) : 'unknown',
            ]);

            return $this->errorRedirect('idp_error');
        }

        $state = $request->query('state');
        $code = $request->query('code');
        $transactionId = $request->cookie(OidcService::TRANSACTION_COOKIE);

        if (! is_string($state) || $state === '' || ! is_string($code) || $code === ''
            || ! is_string($transactionId) || $transactionId === '') {
            return $this->errorRedirect(OidcException::INVALID_STATE);
        }

        // One-time consume: a replayed callback finds no transaction.
        $transaction = $this->oidc->pullTransaction($transactionId, $state);
        if ($transaction === null) {
            return $this->errorRedirect(OidcException::INVALID_STATE);
        }

        try {
            $tokens = $this->oidc->exchangeCode($code, $transaction['verifier']);
            $claims = $this->oidc->validateIdToken($tokens['id_token'], $transaction['nonce']);
            $user = $this->resolveUser($claims);
            $this->assertLoginAllowed($user);
            // Same deferred domain auto-join as the activation link: the
            // verified IdP claim proves e-mail ownership.
            $user = app(DeferredAutoJoin::class)->apply($user);
        } catch (OidcException $exception) {
            return $this->failureRedirect($exception);
        }

        $sessions = app(BrowserSessionService::class);

        // Login replaces whatever session this browser had before (fixation
        // protection): the new session id is fresh and the old row is revoked.
        $sessions->revokeFromRequest($request);
        $session = $sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        return redirect()
            ->away(BrandRegistry::frontendUrl().'/')
            ->withCookie($sessions->sessionCookie($session['plain']))
            ->withCookie($this->forgetTransactionCookie());
    }

    /**
     * Map an IdP identity to exactly one local account.
     *
     * Order matters:
     * 1. an existing link wins (the identity is the key, never the e-mail),
     * 2. an already authenticated browser may explicitly link its account,
     * 3. an existing local account for the same e-mail is linked once the IdP
     *    reports the e-mail as verified (owner decision 2026-12-21),
     * 4. a brand-new identity with a verified e-mail gets a passwordless,
     *    pending local account (same state as a fresh registration).
     *
     * @param  array<string, mixed>  $claims
     */
    private function resolveUser(array $claims): User
    {
        $issuer = $this->oidc->issuer();
        $subject = (string) $claims['sub'];

        $identity = ExternalIdentity::query()
            ->where('issuer', $issuer)
            ->where('subject', $subject)
            ->first();

        if ($identity !== null) {
            $user = $identity->user;
            if (! $user instanceof User) {
                throw new OidcException(OidcException::INVALID_TOKEN, 'linked identity has no user');
            }

            return $user;
        }

        $sessionUser = Auth::guard('api')->user();
        if ($sessionUser instanceof User) {
            // Refuse a reserved/foreign account BEFORE persisting the link:
            // assertLoginAllowed() runs after resolveUser(), and a throw there
            // would otherwise leave the IdP identity bound to a refused
            // account with no rollback.
            $this->assertLoginAllowed($sessionUser);

            try {
                $this->link($sessionUser, $issuer, $subject);
            } catch (UniqueConstraintViolationException) {
                throw new OidcException(OidcException::ACCOUNT_EXISTS, 'identity was linked concurrently');
            }

            return $sessionUser;
        }

        $email = isset($claims['email']) && is_string($claims['email'])
            ? EmailNormalizer::normalize($claims['email'])
            : '';

        $verified = filter_var($claims['email_verified'] ?? false, FILTER_VALIDATE_BOOL);
        if ($email === '' || ! $verified) {
            throw new OidcException(OidcException::EMAIL_UNVERIFIED, 'no verified e-mail claim');
        }

        // An existing local account (e.g. one an admin created without a
        // password) is linked once the IdP vouches for the e-mail address
        // (owner decision 2026-12-21). The identity is still the key, never the
        // e-mail: this only runs when no link exists yet. Brand and reserved
        // refusals happen BEFORE the link is persisted, so a refused account
        // never gets an identity bound to it.
        $existing = User::query()->matchingEmail($email)->first();
        if ($existing instanceof User) {
            $this->assertLoginAllowed($existing);

            try {
                $this->link($existing, $issuer, $subject);
            } catch (UniqueConstraintViolationException) {
                throw new OidcException(OidcException::ACCOUNT_EXISTS, 'identity was linked concurrently');
            }

            Log::info('auth.oidc_identity_linked', [
                'user_id' => $existing->getKey(),
                'issuer' => $issuer,
            ]);

            return $existing;
        }

        $name = isset($claims['name']) && is_string($claims['name']) && trim($claims['name']) !== ''
            ? trim($claims['name'])
            : $email;

        try {
            return DB::transaction(function () use ($email, $name, $issuer, $subject): User {
                if (User::query()->matchingEmail($email)->exists()) {
                    throw new OidcException(OidcException::ACCOUNT_EXISTS, 'existing account needs explicit linking');
                }

                $user = User::create([
                    'name' => $name,
                    'email' => $email,
                    'password' => null,
                    'brand' => BrandRegistry::currentOrDefault(),
                ]);

                $this->link($user, $issuer, $subject);

                return $user;
            });
        } catch (UniqueConstraintViolationException) {
            // A concurrent callback created the same identity or account. The
            // transaction rolled back; the earlier identity is the answer.
            $identity = ExternalIdentity::query()
                ->where('issuer', $issuer)
                ->where('subject', $subject)
                ->first();

            if ($identity?->user instanceof User) {
                return $identity->user;
            }

            throw new OidcException(OidcException::ACCOUNT_EXISTS, 'concurrent account creation');
        }
    }

    private function link(User $user, string $issuer, string $subject): void
    {
        ExternalIdentity::query()->create([
            'user_id' => $user->getKey(),
            'issuer' => $issuer,
            'subject' => $subject,
            'linked_at' => now(),
        ]);
    }

    /**
     * The same post-login checks as the password login: a reserved null-brand
     * actor and a foreign-brand account are refused, a cross-brand super-admin
     * (brand null) passes.
     */
    private function assertLoginAllowed(User $user): void
    {
        $authorization = app(AuthorizationService::class);

        if ($authorization->isReservedNullBrandActor($user)) {
            throw new OidcException(OidcException::RESERVED_ACCOUNT, 'reserved null-brand actor');
        }

        $userBrandValue = $user->brand instanceof Brand ? $user->brand->value : $user->brand;
        if ($user->brand !== null && $userBrandValue !== BrandRegistry::currentId()) {
            throw new OidcException(OidcException::BRAND_MISMATCH, 'account belongs to another brand');
        }
    }

    private function failureRedirect(OidcException $exception): RedirectResponse
    {
        Log::warning('auth.oidc_failed', [
            'reason' => $exception->reason(),
            'detail' => $exception->getMessage(),
        ]);

        return $this->errorRedirect($exception->reason());
    }

    private function errorRedirect(string $reason): RedirectResponse
    {
        return redirect()
            ->away(BrandRegistry::frontendUrl().'/?sso_error='.urlencode($reason))
            ->withCookie($this->forgetTransactionCookie());
    }

    private function transactionCookie(string $transactionId): Cookie
    {
        $minutes = (int) ceil(max(60, (int) config('services.oidc.transaction_ttl', 600)) / 60);

        return cookie(
            OidcService::TRANSACTION_COOKIE,
            $transactionId,
            $minutes,
            '/',
            null,
            ! app()->environment('local'),
            true,
            false,
            'Lax',
        );
    }

    private function forgetTransactionCookie(): Cookie
    {
        return cookie()->forget(OidcService::TRANSACTION_COOKIE, '/');
    }
}

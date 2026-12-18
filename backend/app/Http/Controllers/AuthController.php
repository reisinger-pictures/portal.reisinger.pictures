<?php

namespace App\Http\Controllers;

use App\Enums\AutoJoinPolicy;
use App\Enums\Brand;
use App\Exceptions\FtpCredentialException;
use App\Mail\ActivateAccountMail;
use App\Mail\ResetPasswordMail;
use App\Models\Org;
use App\Models\OrgInvite;
use App\Models\User;
use App\Services\ActivationTokenService;
use App\Services\AIService;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\OidcService;
use App\Services\AuthorizationService;
use App\Services\FtpCredentialService;
use App\Services\OrgDefaultRolePolicy;
use App\Services\RegistrationGuardService;
use App\Support\AtomicRateCounter;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use App\Support\FtpInboxDirectory;
use App\Support\FtpSlug;
use Illuminate\Cache\RateLimiter;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;

class AuthController extends Controller
{
    /**
     * The one success payload of `register()` (AUTH-2).
     *
     * An address that already has an account and an address that just got one
     * must be indistinguishable, so every branch — existing account, created
     * account, lost insert race — answers from this constant and the body
     * cannot drift between them.
     */
    private const REGISTRATION_SUCCESS = [
        'success' => true,
        'message' => 'Registrierung erfolgreich. Bitte prüfe deine E-Mails.',
    ];

    /**
     * The one response of `forgotPassword()`, whatever the address turns out
     * to be: known, unknown, foreign-brand, reserved null-brand or system
     * admin all answer identically, so the endpoint is not an account oracle.
     */
    private const FORGOT_PASSWORD_SUCCESS = [
        'success' => true,
        'message' => 'Wenn ein Konto mit dieser Adresse existiert, haben wir dir einen Link zum Zurücksetzen geschickt.',
    ];

    public function login(Request $request)
    {
        $credentials = $request->validate([
            'email' => 'required|email',
            'password' => 'required|string',
        ]);

        // Failure lockout: counted per (normalised e-mail, IP) in the cache —
        // no schema change. The IP part of the key is load-bearing: an
        // attacker on another network can only lock out his own pair, never
        // the victim's, while a pair that exists and one that does not are
        // counted and locked identically (no existence oracle).
        $email = EmailNormalizer::normalize($credentials['email']);
        $ip = (string) ($request->ip() ?? '');
        $lockKey = 'auth:login-lockout:'.hash('sha256', $email.'|'.$ip);
        $maxAttempts = max(1, (int) config('auth.login_lockout.max_attempts', 5));
        $windowSeconds = max(1, (int) config('auth.login_lockout.window_seconds', 900));
        $limiter = app(RateLimiter::class);

        if ((int) $limiter->attempts($lockKey) >= $maxAttempts) {
            $this->logLoginAttempt($email, $ip, 'locked', $maxAttempts);
            Log::warning('auth.login_locked_out', [
                'email_hash' => hash('sha256', $email),
                'ip' => $ip,
                'reason' => 'locked',
                'attempts' => $maxAttempts,
            ]);

            return $this->loginLockoutResponse(max(1, $limiter->availableIn($lockKey)), $windowSeconds);
        }

        $user = User::query()->matchingEmail($credentials['email'])->first();
        if ($user && $user->password && Hash::check($credentials['password'], $user->password)) {
            // The credential itself verified, so this was not a failed guess:
            // clear the counter even when a brand check below still refuses
            // the login with the deliberate, distinct 403.
            $limiter->clear($lockKey);

            $authorization = app(AuthorizationService::class);
            if ($authorization->isReservedNullBrandActor($user)) {
                return response()->json([
                    'error' => 'Dieser Account ist für ein anderes Portal registriert.',
                ], 403);
            }

            // U-01: Brand-Mismatch check — cross-brand only for Super-Admin (brand=null).
            $userBrandValue = $user->brand instanceof Brand ? $user->brand->value : $user->brand;
            if ($user->brand !== null && $userBrandValue !== BrandRegistry::currentId()) {
                return response()->json([
                    'error' => 'Dieser Account ist für ein anderes Portal registriert.',
                ], 403);
            }

            // SSO enforcement (issue #479, owner decision: no break-glass
            // password): a Super-Admin who has linked an external identity
            // must log in through the IdP. The password stays usable only
            // until the first link exists — otherwise linking itself could
            // never be started from a logged-in session.
            if (app(OidcService::class)->enabled()
                && $authorization->isSuperAdmin($user)
                && $user->externalIdentities()->exists()
            ) {
                return response()->json([
                    'error' => 'Dieser Admin-Account ist mit SSO verknüpft. Bitte melde dich über SSO an.',
                ], 403);
            }

            $tokens = app(AuthTokenService::class);

            return $this->respondWithTokens(
                $tokens->issue($user),
                $tokens->issueRefresh($user),
            );
        }

        // Count first, decide second (AtomicRateCounter, D-38): the Nth
        // failure already answers 423 instead of 401. Attempts made while
        // locked return above without counting, so the window fixed by the
        // first failure is never extended by ongoing attempts.
        $attempts = app(AtomicRateCounter::class)->count($lockKey, $windowSeconds);
        $this->logLoginAttempt($email, $ip, 'invalid_credentials', max(0, $attempts));

        if ($attempts === AtomicRateCounter::UNCOUNTABLE || $attempts >= $maxAttempts) {
            Log::warning('auth.login_locked_out', [
                'email_hash' => hash('sha256', $email),
                'ip' => $ip,
                'reason' => 'max_attempts',
                'attempts' => $attempts,
            ]);

            $retryAfter = $limiter->availableIn($lockKey);

            return $this->loginLockoutResponse($retryAfter > 0 ? $retryAfter : $windowSeconds, $windowSeconds);
        }

        return response()->json(['error' => 'Ungültige Zugangsdaten.'], 401);
    }

    private function loginLockoutResponse(int $retryAfterSeconds, int $windowSeconds): JsonResponse
    {
        $retryAfterSeconds = max(1, min($retryAfterSeconds, $windowSeconds));
        $minutes = max(1, (int) ceil($retryAfterSeconds / 60));

        return response()->json([
            'error' => "Zu viele fehlgeschlagene Anmeldeversuche. Bitte in {$minutes} Minuten erneut versuchen.",
        ], 423, ['Retry-After' => (string) $retryAfterSeconds]);
    }

    private function logLoginAttempt(string $email, string $ip, string $reason, int $attempts): void
    {
        // Audit trail for brute-force visibility: hashed address, IP and
        // reason only — never the password, never the plain address.
        Log::warning('auth.login_failed', [
            'email_hash' => hash('sha256', $email),
            'ip' => $ip,
            'reason' => $reason,
            'attempts' => $attempts,
        ]);
    }

    public function register(Request $request, RegistrationGuardService $guard)
    {
        // AUTH-2: no `unique:users` rule. "422 for a taken address, 200 for a
        // free one" is an account-existence oracle, so the endpoint answers both
        // with the same success instead of telling the caller which case it is.
        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'email' => 'required|string|email|max:255',
        ]);
        $validated['email'] = EmailNormalizer::normalize($validated['email']);

        // Registration hardening (D-92): reject abusive domains, bursts and —
        // when enabled — undeliverable domains before any account lookup or
        // write. Every attempt, including one for an existing address, is
        // counted here; the generic success below stays unchanged (AUTH-2).
        $guard->guard($request, $validated['email']);

        // Resolve the account before anything else. An existing address is not
        // touched at all: no insert, no org/invite handling, no activation
        // token, no mail.
        //
        // Accepted tradeoff: someone who mistypes an address that already exists
        // is told "check your email" and receives nothing. That is deliberate —
        // naming the collision would restore the oracle this check closes — and
        // account recovery is the `reset-password` path, whose mail goes only to
        // the inbox of an address nobody can take over from here.
        if (User::query()->matchingEmail($validated['email'])->exists()) {
            return response()->json(self::REGISTRATION_SUCCESS);
        }

        try {
            return DB::transaction(function () use ($validated) {
                $user = User::create([
                    'name' => $validated['name'],
                    'email' => $validated['email'],
                    'password' => null, // Initial passwortlos!
                    'brand' => BrandRegistry::currentOrDefault(),
                ]);

                $domain = explode('@', $validated['email'])[1] ?? null;
                $org = $domain ? Org::query()->matchingDomain($domain)->first() : null;

                if ($org) {
                    // Brand check: an org without a concrete current-host brand is
                    // legacy data and cannot be used as a registration authority.
                    if (! BrandRegistry::resourceMatchesCurrent($org->brand)) {
                        // Throwing a response exception is intentional: returning a
                        // response from a transaction commits everything written so far.
                        // The user insert above must therefore be rolled back before the
                        // 403 reaches the client.
                        throw new HttpResponseException(response()->json([
                            'error' => 'Registrierung für diese Domain ist auf diesem Portal nicht möglich.',
                        ], 403));
                    }

                    // Evaluate auto_join_policy
                    if ($org->auto_join_policy === AutoJoinPolicy::REQUIRES_INVITE) {
                        // No auto-join — user must be invited manually
                        // Still attach if there's a pending invite for this email
                        $pendingInvite = OrgInvite::query()
                            ->whereRaw('LOWER(email) = ?', [$validated['email']])
                            ->where('org_id', $org->id)
                            ->where('expires_at', '>', now())
                            ->first();
                        if ($pendingInvite) {
                            $defaultRole = app(OrgDefaultRolePolicy::class)->roleForNewAssignment($org);
                            $user->org_id = $org->id;
                            $user->save();
                            $user->roles()->syncWithoutDetaching([$defaultRole->id]);
                            $pendingInvite->delete();
                        }
                    }
                    // DISABLED and IMMEDIATE: no auto-join at registration — deferred to password reset
                }

                // The token row is claimed, never overwritten (D-17): a still valid
                // token stays the one the person already holds in their inbox, and
                // no second mail goes out. `resetPassword()` resolves the account by
                // email at click time, so the earlier link activates *this* account —
                // which is why the response stays the same success in both cases.
                $token = app(ActivationTokenService::class)->issue($user->email);

                if ($token !== null) {
                    $link = BrandRegistry::frontendUrl().'/reset-password?token='.$token.'&email='.urlencode($user->email);

                    Mail::to($user->email)->send(
                        new ActivateAccountMail(
                            $user->name,
                            'Willkommen! Um deinen Account zu aktivieren und ein sicheres Passwort zu vergeben, klicke bitte auf den folgenden Button:',
                            $link,
                            'Account aktivieren',
                            'Account aktivieren'
                        )
                    );
                }

                return response()->json(self::REGISTRATION_SUCCESS);
            });
        } catch (UniqueConstraintViolationException) {
            // Two concurrent registrations can both pass the existence check;
            // `users.email` is unique, so the loser's insert lands here after the
            // transaction rolled its own writes back. Answering with the same
            // success keeps the race from becoming a 500 that discloses what the
            // check above just hid. Only the unique violation is translated —
            // every other database exception keeps propagating.
            return response()->json(self::REGISTRATION_SUCCESS);
        }
    }

    public function forgotPassword(Request $request)
    {
        $credentials = $request->validate([
            'email' => 'required|email',
        ]);

        $email = EmailNormalizer::normalize($credentials['email']);
        $ip = (string) ($request->ip() ?? '');
        $emailHash = hash('sha256', $email);
        $logContext = ['email_hash' => $emailHash, 'ip' => $ip];

        // Stricter per-address budget on top of the route throttle, counted
        // for every well-formed address before any account lookup, so the
        // endpoint cannot be used to flood a mailbox. Over-budget requests
        // answer with the same generic 200 (and no mail): the counter runs
        // identically for addresses that exist and ones that do not, and the
        // silent answer reveals nothing a 429 would not — while keeping every
        // response of this endpoint byte-identical.
        $limit = max(1, (int) config('auth.password_reset_request.max_per_window', 3));
        $windowSeconds = max(1, (int) config('auth.password_reset_request.window_seconds', 900));
        $counterKey = 'auth:password-reset-request:'.hash('sha256', $email.'|'.$ip);
        $requests = app(AtomicRateCounter::class)->count($counterKey, $windowSeconds);

        if ($requests === AtomicRateCounter::UNCOUNTABLE || $requests > $limit) {
            Log::warning('auth.password_reset_requested', [...$logContext, 'outcome' => 'rate_limited']);

            return response()->json(self::FORGOT_PASSWORD_SUCCESS);
        }

        // Eligibility mirrors resetPassword() exactly, so every mailed token
        // is redeemable and no token is mailed for an account that could not
        // use it: the system admin (config('admin.email')) stays disabled,
        // the reserved null-brand actor and a foreign-brand account get no
        // mail — and the same generic 200 as every other case.
        $user = User::query()->matchingEmail($email)->first();
        $isSystemAdmin = $email === EmailNormalizer::normalize((string) config('admin.email'));
        $eligible = $user !== null && ! $isSystemAdmin;

        if ($eligible && app(AuthorizationService::class)->isReservedNullBrandActor($user)) {
            $eligible = false;
        }

        if ($eligible) {
            $userBrandValue = $user->brand instanceof Brand ? $user->brand->value : $user->brand;
            if ($user->brand !== null && $userBrandValue !== BrandRegistry::currentId()) {
                $eligible = false;
            }
        }

        $tokenId = null;
        if ($eligible) {
            // A newer request replaces (invalidates) any earlier token; the
            // mailed token is consumed by resetPassword() on success.
            $token = app(ActivationTokenService::class)->issueReplacement($email);
            $link = BrandRegistry::frontendUrl().'/reset-password?token='.$token.'&email='.urlencode($user->email);

            Mail::to($user->email)->send(
                new ResetPasswordMail(
                    $user->name,
                    'Du hast ein neues Passwort für dein Konto angefordert. Um ein neues Passwort zu vergeben, klicke bitte auf den folgenden Button:',
                    $link,
                    'Passwort zurücksetzen',
                    'Passwort zurücksetzen'
                )
            );

            $tokenId = substr(hash('sha256', $token), 0, 16);
        }

        // Never the token itself: a truncated hash identifies the issued link.
        $outcome = $tokenId !== null ? 'mail_sent' : 'no_eligible_account';
        Log::info('auth.password_reset_requested', [
            ...$logContext,
            'outcome' => $outcome,
            'token_id' => $tokenId,
        ]);

        return response()->json(self::FORGOT_PASSWORD_SUCCESS);
    }

    public function resetPassword(Request $request)
    {
        $request->validate([
            'email' => 'required|email',
            'token' => 'required|string',
            'password' => 'required|string|min:8',
        ]);

        $email = EmailNormalizer::normalize((string) $request->input('email'));

        $record = DB::table('password_reset_tokens')
            ->whereRaw('LOWER(email) = ?', [$email])
            ->first();

        // Token expiry: password_reset_tokens.created_at is compared against the
        // configured broker lifetime (config('auth.passwords.users.expire')).
        $expireMinutes = (int) config('auth.passwords.users.expire', 60);
        $expired = $record && $record->created_at
            && Carbon::parse($record->created_at)->lt(now()->subMinutes($expireMinutes));

        // The system admin reset is disabled, but it must not be distinguishable
        // from any other invalid/expired token (no account-enumeration oracle).
        $isSystemAdmin = $email === EmailNormalizer::normalize((string) config('admin.email'));

        if ($isSystemAdmin || $expired || ! $record || ! Hash::check($request->token, $record->token)) {
            return response()->json(['error' => 'Der Setup-Link ist ungültig oder abgelaufen.'], 400);
        }

        $user = User::query()->matchingEmail($email)->first();
        if (! $user) {
            return response()->json(['error' => 'Der Link ist ungültig oder abgelaufen.'], 400);
        }

        // A legacy null-brand account is not a valid password-reset identity.
        // Reject before changing the password or consuming the reset token.
        $authorization = app(AuthorizationService::class);
        if ($authorization->isReservedNullBrandActor($user)) {
            return response()->json([
                'error' => 'Dieser Account ist für ein anderes Portal registriert.',
            ], 403);
        }

        // U-01: Brand-Mismatch check — same as in login().
        $userBrandValue = $user->brand instanceof Brand ? $user->brand->value : $user->brand;
        if ($user->brand !== null && $userBrandValue !== BrandRegistry::currentId()) {
            return response()->json([
                'error' => 'Dieser Account ist für ein anderes Portal registriert.',
            ], 403);
        }

        $user->password = Hash::make($request->password);
        $user->save();

        DB::table('password_reset_tokens')->whereRaw('LOWER(email) = ?', [$email])->delete();

        // Deferred auto-join: after successful password reset (proves email ownership),
        // re-lookup org by domain and apply immediate auto-join if configured.
        $emailParts = explode('@', $user->email);
        $domain = $emailParts[1] ?? null;
        $org = $domain ? Org::query()->matchingDomain($domain)->first() : null;
        $orgBrandMatches = $org && BrandRegistry::resourceMatchesCurrent($org->brand);
        if ($org && $orgBrandMatches && $org->auto_join_policy === AutoJoinPolicy::IMMEDIATE && ! $user->org_id) {
            $user = DB::transaction(function () use ($org, $user): User {
                // Match membership-sync lock order and re-check the user under
                // lock: another explicit join may have assigned an org after
                // this reset request first read the account.
                $lockedOrg = Org::query()->whereKey($org->getKey())->lockForUpdate()->first();
                $lockedUser = User::query()->whereKey($user->getKey())->lockForUpdate()->firstOrFail();

                if (! $lockedOrg
                    || ! BrandRegistry::resourceMatchesCurrent($lockedOrg->brand)
                    || $lockedOrg->auto_join_policy !== AutoJoinPolicy::IMMEDIATE
                    || $lockedUser->org_id !== null) {
                    return $lockedUser;
                }

                app(OrgDefaultRolePolicy::class)->assignRoleForNewAssignment($lockedUser, $lockedOrg);

                // Inherit flatrate settings from org
                if ($lockedOrg->default_flatrate_level) {
                    $lockedUser->flatrate_level = $lockedOrg->default_flatrate_level;
                }
                if ($lockedOrg->can_purchase_upgrades) {
                    $lockedUser->can_purchase_upgrades = true;
                }

                $lockedUser->org_id = $lockedOrg->id;
                $lockedUser->save();

                return $lockedUser;
            });
        }

        $tokens = app(AuthTokenService::class);

        // F3: the reset deletes only the reset-token row above, so every
        // previously issued access/refresh pair would otherwise stay live
        // (the refresh cookie lives 7 days). Revoke all of them first; the
        // pair issued below is the only fresh session that survives.
        $tokens->revokeAll($user);

        return $this->respondWithTokens(
            $tokens->issue($user),
            $tokens->issueRefresh($user),
        );
    }

    public function updateProfile(Request $request)
    {
        $user = Auth::guard('api')->user();

        // P1-M21: `ftp_slug` ist der FTP-/SFTP-Accountname, kein Anzeigename.
        // Formatiert wird deshalb nur kosmetisch (Groß-/Kleinschreibung, Umlaute,
        // Leerzeichen) — `Str::slug()` wäre hier falsch, weil es genau die Zeichen
        // verschluckt, die die Formatregel verbietet (`a/b` -> `ab`, `a@b` ->
        // `a-at-b`, `j.doe` -> `jdoe` und damit eine stille Namenskollision).
        // Punkt, `@`, Slash und ein führendes Trennzeichen überstehen die
        // Normalisierung und werden unten abgelehnt: aus einem getippten Login
        // darf nicht stillschweigend ein anderer werden. Das alte `max:255` ist
        // durch die Formatregel (max. 32 Zeichen) überflüssig.
        $requestedSlug = $request->input('ftp_slug');
        $normalizedSlug = is_string($requestedSlug) && $requestedSlug !== ''
            ? FtpSlug::normalize($requestedSlug)
            : $requestedSlug;

        // SEC-20261018-04: only a photographer has a camera account (§7.16 —
        // losing the role revokes it), so only a photographer may change the
        // account name. Checked before validation and before the transaction:
        // a rejected request must not create a directory or reach SFTPGo.
        // Submitting the already-assigned slug is not a change — that path
        // provisions nothing anyway and stays open to everyone.
        if (is_string($normalizedSlug)
            && $normalizedSlug !== ''
            && $normalizedSlug !== $user->ftp_slug
            && ! app(AuthorizationService::class)->isPhotographer($user)
        ) {
            return response()->json([
                'error' => 'Der FTP-Login kann nur von Fotografen geändert werden.',
            ], 403);
        }

        if (is_string($normalizedSlug) && $normalizedSlug !== '') {
            $request->merge(['ftp_slug' => $normalizedSlug]);
        }

        $validated = $request->validate(
            [
                'name' => 'required|string|max:255',
                'metadata_copyright' => 'nullable|string|max:255',
                'ftp_slug' => [
                    'sometimes',
                    'required',
                    'string',
                    'regex:'.FtpSlug::PATTERN,
                    'unique:users,ftp_slug,'.$user->id,
                ],
            ],
            [
                'ftp_slug.regex' => FtpSlug::message(),
            ]
        );

        // Set after the old account is deleted and read after the profile write:
        // the old folder is retained because it may still contain uploads.
        $orphanedInboxPath = null;
        $newSlug = $validated['ftp_slug'] ?? null;
        $credentialResponse = null;

        if (is_string($newSlug)) {
            $credentialSvc = app(FtpCredentialService::class);

            try {
                // Slug-bearing profile writes use the same per-account lock as
                // reset and self-change. The service calls this callback only
                // after a successful old-account delete; only the profile write
                // itself is transactional, never an SFTPGo HTTP call.
                $password = $credentialSvc->changeSlugAndShow(
                    $user,
                    $newSlug,
                    function (User $lockedUser): void {
                        if (! app(AuthorizationService::class)->isPhotographer($lockedUser)) {
                            throw new HttpResponseException(response()->json([
                                'error' => 'Der FTP-Login kann nur von Fotografen geändert werden.',
                            ], 403));
                        }
                    },
                    function (User $lockedUser) use ($validated, $newSlug, &$orphanedInboxPath): void {
                        $oldSlug = $lockedUser->ftp_slug;

                        if (is_string($oldSlug) && $oldSlug !== '' && $oldSlug !== $newSlug) {
                            $oldInboxPath = FtpInboxDirectory::pathFor($oldSlug);
                            if (is_dir($oldInboxPath)) {
                                $orphanedInboxPath = $oldInboxPath;
                            }
                        }

                        DB::transaction(function () use ($lockedUser, $validated): void {
                            if (! $lockedUser->update($validated)) {
                                throw new \RuntimeException('Could not persist the profile update.');
                            }

                            $lockedUser->photos()->searchable();
                        });
                    },
                );

                if ($password !== null) {
                    $credentialResponse = response()->json([
                        'success' => true,
                        'ftp_password' => $password,
                        'ftp_password_note' => 'Dieses Passwort wird nur einmal angezeigt. Speichere es sofort.',
                    ]);
                }
            } catch (FtpCredentialException $exception) {
                if (in_array($exception->reason, [
                    FtpCredentialException::REASON_ROTATION_IN_PROGRESS,
                    FtpCredentialException::REASON_NOT_RESETTABLE,
                ], true)) {
                    return response()->json(['error' => $exception->getMessage()], 409);
                }

                if (in_array($exception->reason, [
                    FtpCredentialException::REASON_UNCREATABLE_INBOX_DIRECTORY,
                    FtpCredentialException::REASON_UNUSABLE_INBOX_PATH,
                ], true)) {
                    return response()->json(['error' => $exception->getMessage()], 503);
                }

                throw $exception;
            } finally {
                if ($orphanedInboxPath !== null) {
                    // The folder can still hold unimported uploads, and removing
                    // it would destroy them. The operator decides what to do.
                    Log::warning('Der FTP-Ordner des vorherigen Logins bleibt erhalten.', ['path' => $orphanedInboxPath]);
                }
            }
        } else {
            DB::transaction(function () use ($user, $validated): void {
                if (! $user->update($validated)) {
                    throw new \RuntimeException('Could not persist the profile update.');
                }

                $user->photos()->searchable();
            });
        }

        return $credentialResponse ?? response()->json(['success' => true]);
    }

    public function me()
    {
        $user = Auth::guard('api')->user();
        $svc = app(AuthorizationService::class);

        if ($user && $svc->isReservedNullBrandActor($user)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        // Immer Galerien laden, da auch Admins und Fotografen spezifische Zuweisungen haben können
        $user->load(['galleries', 'roles', 'galleryGroups', 'photographerGalleries', 'photographerGalleryGroups']);

        $missingWatermark = false;
        if ($svc->isSuperAdmin($user)) {
            $disk = Storage::disk('photos');
            if (! $disk->exists('_watermarks/master_500.png') || ! $disk->exists('_watermarks/watermark.svg')) {
                $missingWatermark = true;
            }
        }

        return response()->json([
            'id' => $user->guest_id ?: $user->id,
            'guest_id' => $user->guest_id,
            'name' => $user->name,
            'email' => $user->email,
            'metadata_copyright' => $user->metadata_copyright,
            'ftp_slug' => $user->ftp_slug,
            'flatrate_level' => $user->flatrate_level,
            'billing_name' => $user->billing_name,
            'billing_company' => $user->billing_company,
            'billing_street' => $user->billing_street,
            'billing_zip' => $user->billing_zip,
            'billing_city' => $user->billing_city,
            'can_edit_metadata' => (bool) $user->can_edit_metadata,
            'can_purchase_upgrades' => (bool) $user->can_purchase_upgrades,

            'brand' => $user->brand instanceof Brand ? $user->brand->value : $user->brand,
            'is_cross_brand' => $svc->isTrustedCrossBrandActor($user),

            'is_super_admin' => $svc->isSuperAdmin($user),
            'is_admin' => $svc->isAdmin($user),
            'is_photographer' => $svc->isPhotographer($user),

            'is_org_admin' => $svc->isOrgAdmin($user),
            // #429: the actor's own organization, for display only (e.g. the
            // org-switch warning on an invite). `org_scope` below stays the
            // org-admin-only delegation boundary; these two fields never
            // widen what the session may do.
            'org_id' => $user->org_id !== null && $user->org_id !== '' ? (string) $user->org_id : null,
            'org_name' => $user->org_id ? $user->org?->name : null,
            'is_power_user' => $svc->isPowerUser($user),
            'is_pending' => $svc->isPending($user),
            'roles' => $user->roles->pluck('name'),
            // The org admin's delegation boundary, resolved exactly like the
            // reader (getAllowedGalleryIds) so the UI can only offer
            // assignments the server accepts. Null for every other actor.
            'org_scope' => $svc->isOrgAdmin($user) ? [
                'org_id' => (string) $user->org_id,
                'gallery_ids' => $svc->getOrgGalleryScope((string) $user->org_id),
                // Broad group scope: what the organisation may manage
                // (`OrgController::syncGroups`) and the set the reader derives
                // member access from.
                'gallery_group_ids' => $svc->getOrgGroupScope((string) $user->org_id),
                // Narrower set of groups an org admin may newly grant to a
                // user. `UserController::update` enforces exactly this set, so
                // the user editor must offer no more than this — otherwise it
                // presents groups the server answers with 403.
                'assignable_gallery_group_ids' => $svc->getOrgAssignableGalleryGroupIds((string) $user->org_id),
            ] : null,
            'missing_watermark' => $missingWatermark,
            'ai_is_unconfigured' => app(AIService::class)->isUnconfigured(),
            'transient_galleries' => $svc->getActiveTransientGalleryIds($user),
            'transient_meta_galleries' => $svc->getActiveTransientMetaGalleryIds($user),
            'my_galleries' => $user->galleries ?? [],
            'photographer_galleries' => $user->photographerGalleries ?? [],
            'photographer_gallery_groups' => $user->photographerGalleryGroups ?? [],
        ]);
    }

    public function refresh(Request $request)
    {
        $refreshCookieName = (string) config('auth.migration.cookie_refresh', 'rp_jwt_refresh');
        $refreshToken = $request->cookie($refreshCookieName);

        if (! is_string($refreshToken) || $refreshToken === '') {
            return response()->json(['error' => 'Token konnte nicht aktualisiert werden.'], 401);
        }

        $tokens = app(AuthTokenService::class);

        try {
            // The refresh credential is resolved through the same guard trust
            // checks as a request (blacklist, live invites, reserved null-brand
            // actor), then atomically rotated into a new pair. rotateRefresh()
            // preserves the transient claims of the consumed token — dropping
            // them would log guests out and strip invite grants.
            $accessToken = $request->cookie((string) config('auth.migration.cookie_access', 'rp_jwt'));
            $pair = $tokens->rotateRefresh(
                $refreshToken,
                is_string($accessToken) ? $accessToken : null,
            );
            if ($pair === null) {
                return response()->json(['error' => 'Token konnte nicht aktualisiert werden.'], 401);
            }

            return $this->respondWithTokens($pair['access'], $pair['refresh']);
        } catch (\Exception $e) {
            return response()->json(['error' => 'Token konnte nicht aktualisiert werden.'], 401);
        }
    }

    public function logout()
    {
        $tokens = app(AuthTokenService::class);
        // Revoke every credential actually presented (bearer or cookie) before
        // the browser forgets the cookies, mirroring the guard's bearer-first
        // extraction.
        $tokens->revokeFromRequest();

        $accessCookie = cookie()->forget((string) config('auth.migration.cookie_access', 'rp_jwt'), '/');
        $refreshCookie = cookie()->forget((string) config('auth.migration.cookie_refresh', 'rp_jwt_refresh'), '/');

        return response()->json(['message' => 'Successfully logged out'])
            ->withCookie($accessCookie)
            ->withCookie($refreshCookie);
    }
}

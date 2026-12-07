<?php

namespace App\Services;

use App\Enums\UserRole;
use App\Exceptions\FtpAuditWriteException;
use App\Exceptions\FtpCredentialException;
use App\Exceptions\SftpGoException;
use App\Models\FtpPasswordReset;
use App\Models\User;
use App\Support\FtpInboxDirectory;
use App\Support\FtpSlug;
use App\Values\FtpAccountReconciliation;
use Closure;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Throwable;

/**
 * Camera password flow (P1-M23): generate, hand over, show once, discard.
 *
 * The portal stores **no** FTP password. SFTPGo keeps it, PHP generates it and
 * shows it exactly once; a lost password is replaced via
 * `SftpGoClient::resetPassword()`, never recovered. That is the whole reason
 * for the switch away from pure-ftpd (feature doc 7.3) and it is why there is
 * no `ftp_credentials` table and no FTP-related use of
 * `FILE_ENCRYPTION_KEY`.
 *
 * Password shape `/^[a-km-zA-HJ-NP-Z2-9]{10,12}$/`: `[a-zA-Z0-9]` minus the
 * five ambiguous symbols (`0`, `O`, `1`, `l`, `I`) — 57 symbols. Three
 * decisions are folded into that one line, and all three are deliberate
 * rather than incidental:
 *
 * - **No special characters.** Unchanged from the original rule: a camera cannot
 *   type `-`, `&` or `!` into its configuration screen, so the alphabet is
 *   strictly alphanumeric.
 * - **Mixed case is allowed, which reverses the original rule** (see
 *   features/infrastructure/19-ftp-upload-pipeline.md §7.3). The original
 *   rationale — mixed case would turn a keyboard layout into a support case —
 *   was a considered trade-off, recorded here because it is being *overridden*,
 *   not because it was an oversight. It assumes a human retyping the password.
 *   The password is displayed in a monospace face, so characters are read one
 *   at a time and the case is legible; nobody has to retype it from memory.
 *   **Do not restore the lowercase-only alphabet from that sentence** — the
 *   mixed-case shape was requested, the entropy cost below is the price that
 *   was accepted for it, and the ambiguous five are excluded as the second
 *   half of the same deal.
 * - **The ambiguous five are removed, not merely made visible.** On a camera
 *   screen a misread `0`/`O` or `1`/`l` is not a mistake the photographer can
 *   notice, it is a failed authentication and a regeneration. Rendering them
 *   readably is not enough, so they do not enter the alphabet at all.
 *
 * The length range is 10–12 characters, drawn per call, so a leaked password
 * cannot be narrowed down by length. Entropy is `length × log2(57)`, and
 * `log2(57) ≈ 5.833` bits per character: **10 characters are ~58.3 bits, 12 are
 * ~70.0**. The previous shape was 36 symbols at 16–24 characters, `log2(36) ≈
 * 5.170`, i.e. **~82.7 to ~124.1 bits**.
 *
 * So the new range does *not* sit inside the old one — it sits entirely below
 * it, the floor by ~24 bits and the ceiling by ~54. Stated plainly, because a
 * docblock that hides this is worse than no docblock: **the minimum strength of
 * a camera password went down**, and that is a real reduction in brute-force
 * space, not a rounding difference. It was accepted knowingly (see
 * features/infrastructure/19-ftp-upload-pipeline.md §7.3) for two reasons. An
 * online attacker gains nothing from the alphabet: the hourly quota below
 * bounds how fast one account can rotate its **own** credential, and this class
 * never stores the password, so there is no offline target here at all — an
 * offline attack would have to target SFTPGo's own credential store, a separate
 * system with its own protection that this class neither writes nor reads.
 * What the reduction buys is the point of the change: 16–24 characters is
 * "extrem schwer auf der Kamera einzugeben", and a password that cannot be
 * entered is a camera that never uploads.
 *
 * The string is 37 % shorter at the bottom of the old range (16 → 10) and 50 %
 * at the top (24 → 12). That shortening is the *compensation* for mixed case,
 * not a side effect of the alphabet.
 *
 * The reset is the third leg of that flow and the only recovery path (P1-M33).
 * Because the old password is gone for good, an unthrottled reset endpoint lets
 * one account rotate the credential of a working camera as often as it likes —
 * so `resetAndShow()` enforces a per-account quota and writes an audit row for
 * every attempt it lets through. Neither half is optional: the quota bounds how
 * much disruption one account can cause, the audit row is what makes a reset
 * attributable afterwards.
 *
 * The fourth leg is the self-service change (D-51): a photographer who *knows*
 * their camera password can replace it, and proves that by entering the current
 * one. It shares the quota and the audit trail with the reset — it is the same
 * act on the same credential — and differs from it in exactly one thing: the
 * current password is verified against SFTPGo first. A reset recovers from the
 * absence of a password, a change needs the password it replaces.
 */
class FtpCredentialService
{
    public const PASSWORD_PATTERN = '/^[a-km-zA-HJ-NP-Z2-9]{10,12}$/';

    public const PASSWORD_MIN_LENGTH = 10;

    public const PASSWORD_MAX_LENGTH = 12;

    /**
     * The `ftp_account_status` values the revocation path has to tell apart
     * (§7.16). The column is a string with a closed set; only the two states
     * that decide whether an account exists are named here. `active` is the
     * value the invariant is built on ("an account exists iff the status is
     * active"), `revoked` the state written when it stops existing.
     */
    public const STATUS_ACTIVE = 'active';

    public const STATUS_REVOKED = 'revoked';

    /**
     * The two states that are *not* a usable account and are not a deliberate
     * revocation, named for the reset path (P1-M58). They sit here rather than
     * as literals in `resetAndShow()` because the branch that reads them decides
     * whether a photographer gets a credential at all, and a literal would let a
     * typo degrade into "always reset" without any type to catch it.
     *
     * `pending` is the column default and means "never provisioned" — which is
     * the state every photographer who never changed their slug is in. `error`
     * means the last provisioning attempt failed, so the real outcome is unknown
     * and overwriting it would be a guess.
     */
    public const STATUS_PENDING = 'pending';

    public const STATUS_ERROR = 'error';

    private const SLUG_REPLACEMENT_ERROR = 'Die FTP-Kontoänderung ist unvollständig. Der Kontostatus muss mit SFTPGo abgeglichen werden.';

    private const REVOCATION_ERROR = 'Der Widerruf des FTP-Kontos ist unvollständig. Der Kontostatus muss mit SFTPGo abgeglichen werden.';

    private const ROLE_RESTORATION_ERROR = 'Die Wiederherstellung des FTP-Kontos ist unvollständig. Der Kontostatus muss mit SFTPGo abgeglichen werden.';

    /**
     * Resets allowed per account and per hour (P1-M33).
     *
     * Ten is a deliberate number and deliberately a constant rather than an ops
     * knob: it is a security rule, not a capacity setting, and a value in
     * `config/app.php` could be shipped as 0 — which would silently turn the
     * recovery path off.
     *
     * **Raising it from three to ten weakens the guard, and that is the honest
     * headline** (see features/infrastructure/19-ftp-upload-pipeline.md §7.6a).
     * Three was measured against a photographer who already knows what they are
     * doing, and it fails the case that actually arrives: someone at a camera,
     * fumbling a dial, mistyping a password they cannot re-read. Every retry
     * re-issues the credential, so a low quota turns a transcription problem
     * into an hour-long lockout with no way out. The trade was accepted
     * deliberately, not by accident — the compensation is the audit row below,
     * and the two have to be read together: a wider quota means a longer trail,
     * not a quieter one.
     *
     * What the quota bounds is worth stating precisely, because the obvious
     * phrasing is wrong. A reset **replaces** the password, so at any moment
     * there is exactly one valid credential per account and no reset ever mints
     * a second one. The limit is therefore *not* a cap on how many credentials
     * exist. It bounds two real things:
     *
     * 1. **Disruption of a working camera.** Every rotation invalidates the
     *    password the camera is holding, so an unthrottled endpoint lets one
     *    account knock an uploader offline as often as it clicks.
     * 2. **Load on the SFTPGo API.** Each rotation is a read-modify-write
     *    (`findUser()` then the update) against a live service, so the endpoint
     *    would otherwise be an amplifier for unauthenticated-ish request volume.
     *
     * The compensating control is the audit row, and it does not scale with the
     * number: `recordResetAttempt()` writes one row for every attempt that got
     * past the quota, successful or not. Raising the limit from three to ten
     * lengthens the trail and weakens nothing about attribution — a burst of ten
     * resets is ten attributable rows, not one buried row.
     */
    public const RESET_LIMIT_PER_HOUR = 10;

    public const RESET_WINDOW_SECONDS = 3600;

    // User verification, admin-token acquisition, account read and write can
    // each take 15 seconds, plus a 60-second margin for local work.
    private const ROTATION_LOCK_TTL_SECONDS = 4 * SftpGoClient::TOTAL_TIMEOUT_SECONDS + 60;

    private const ROTATION_LOCK_WAIT_SECONDS = 10;

    /**
     * Rate-limiter key for one account's reset quota.
     *
     * Keyed by the user id, which is a globally unique UUID — the same key the
     * import lock uses (`FtpController::importLockName`), and for the same
     * reason: the account is user-level, so the user id is exactly the scope
     * the quota has to cover. A slug would be wrong: P1-M34 leaves it open
     * whether `users.ftp_slug` or the SFTPGo store is authoritative, and a slug
     * key would let a rename silently hand the account a fresh quota.
     *
     * Public so a test can address the exact bucket the service counts in,
     * rather than guessing at a key format.
     */
    public static function resetQuotaKey(string $userId): string
    {
        return 'ftp-password-reset:'.$userId;
    }

    /**
     * Lock key shared by every password operation for one account.
     *
     * Public so tests can address the exact per-account lock rather than
     * duplicating its format.
     */
    public static function rotationLockKey(string $userId): string
    {
        return 'ftp-password-rotation:'.$userId;
    }

    /**
     * Everything outside the camera alphabet is removed, whatever the random
     * string factory produces. `Str::random()` yields base64 with `/`, `+` and
     * `=` stripped, so it hands over 62 alphanumeric symbols; this class drops
     * the five a camera screen renders ambiguously (`0`, `O`, `1`, `l`, `I`) and
     * keeps 57. Its character class is the exact complement of the one in
     * PASSWORD_PATTERN, deliberately: filter and verification are two halves of
     * one contract, and a class written in two shapes has to be read twice to be
     * checked.
     *
     * The mixed case the factory produces is **kept** (see the class docblock) —
     * lowercasing here would quietly undo the mixed-case rule above, which is
     * why there is no `Str::lower()` left in the generation path.
     */
    private const NON_CAMERA_CHARACTERS = '/[^a-km-zA-HJ-NP-Z2-9]/';

    private const GENERATION_ATTEMPTS = 8;

    public function __construct(
        private readonly SftpGoClient $sftpGo,
    ) {}

    /**
     * Deletes the SFTPGo account for the given slug (P1-M34, slug-change-as-reset).
     *
     * Called while the account rotation lock is held, before the profile slug is
     * updated, so a failed delete cannot persist the new name. The external call
     * is never enclosed by the profile's database transaction.
     */
    public function deleteUser(string $slug): void
    {
        $this->sftpGo->deleteUser($slug);
    }

    /**
     * Replace a photographer's account name while excluding every other
     * password operation for that account.
     *
     * The profile callback owns a short database transaction and runs only
     * after the old remote account has been deleted. No database transaction
     * spans either SFTPGo call. Before deletion, the account is marked `error`
     * so a failed or interrupted distributed operation is recoverable through
     * the existing reconciliation path rather than being reported as active.
     *
     * @param  Closure(User): void  $assertMayChangeSlug  Recheck slug-change authorization under the lock.
     * @param  Closure(User): void  $persistProfile  Persist the validated profile fields.
     */
    public function changeSlugAndShow(
        User $user,
        string $newSlug,
        Closure $assertMayChangeSlug,
        Closure $persistProfile,
    ): ?string {
        return $this->withRotationLock(
            $user,
            function () use ($user, $newSlug, $assertMayChangeSlug, $persistProfile): ?string {
                $user->refresh();

                if ($user->ftp_slug === $newSlug) {
                    $persistProfile($user);

                    return null;
                }

                $assertMayChangeSlug($user);

                // A deliberate revocation can only be reversed through the
                // administrator role-restoration path. A photographer must not
                // turn a profile slug change into a new SFTPGo account.
                if ($user->ftp_account_status === self::STATUS_REVOKED) {
                    throw FtpCredentialException::notResettable(self::STATUS_REVOKED);
                }

                // Keep the filesystem-before-delete guarantee: a failed mkdir
                // must leave the old remote account and profile untouched.
                FtpInboxDirectory::ensure($newSlug);

                // A known local configuration failure has no distributed
                // ambiguity, so refuse it before changing status or profile.
                if (! $this->sftpGo->isConfigured()) {
                    throw SftpGoException::notConfigured();
                }

                $oldSlug = $user->ftp_slug;
                $deleteOldAccount = is_string($oldSlug)
                    && $oldSlug !== ''
                    && in_array($user->ftp_account_status, [self::STATUS_ACTIVE, self::STATUS_ERROR], true);

                // This durable marker precedes the external delete. If the
                // process stops after either remote operation, reconciliation
                // can determine whether the account exists instead of trusting
                // a stale `active` status.
                if (! $user->forceFill([
                    'ftp_account_status' => self::STATUS_ERROR,
                    'ftp_account_error' => self::SLUG_REPLACEMENT_ERROR,
                ])->save()) {
                    throw new \RuntimeException('Could not persist the FTP account replacement state.');
                }

                if ($deleteOldAccount) {
                    $this->deleteUser($oldSlug);
                }

                // The profile update is committed before provisioning, but
                // after a successful delete. If provisioning has an ambiguous
                // outcome, the new slug plus `error` lets reconciliation inspect
                // that exact account name.
                $persistProfile($user);

                return $this->provisionAndShow($user);
            },
        );
    }

    /**
     * Ends the camera account when the photographer role goes away (§7.16).
     *
     * The invariant this restores: an SFTPGo account exists **iff**
     * `users.ftp_account_status` is `active`. Losing the role therefore means
     * the account has to go and the status has to stop claiming it is there.
     * `ftp_provisioned_at` deliberately stays — it records that provisioning
     * happened; `ftp_revoked_at` records when it ended.
     *
     * Revocation shares the per-user rotation lock with reset, self-change, and
     * slug replacement. An active account is first marked `error`, then deleted
     * from SFTPGo, then marked `revoked`. The error marker survives an ambiguous
     * delete failure, so the user row remains available to `ftp:reconcile`.
     * No database transaction spans the SFTPGo call.
     *
     * Idempotent by construction:
     * - an already-revoked account returns without touching the service or the
     *   timestamp, so a repeated call cannot move `ftp_revoked_at`;
     * - an `error` account retries deletion of its known slug because the prior
     *   response may have been ambiguous; a verified 404 is an absent account;
     * - a never-provisioned `pending` account moves to revoked without a call;
     * The account's original `ftp_provisioned_at` is preserved throughout.
     */
    public function revoke(User $user): void
    {
        $this->revokeAndThen($user, static function (User $lockedUser): void {});
    }

    /**
     * Revoke an account, then perform a short database-only operation while
     * retaining the account lock.
     *
     * Its callers are the `revoke()` wrapper and user deletion, so another
     * account write cannot slip between revocation and the corresponding local
     * change. It must not make SFTPGo calls.
     *
     * @param  Closure(User): mixed  $afterRevoke  Local persistence after revocation.
     */
    public function revokeAndThen(User $user, Closure $afterRevoke): mixed
    {
        return $this->withRotationLock(
            $user,
            function () use ($user, $afterRevoke): mixed {
                $user->refresh();
                $this->revokeWhileLocked($user);

                return $afterRevoke($user);
            },
        );
    }

    /**
     * Serialize a user-role edit with every other write to this FTP account.
     *
     * The update callback receives the fresh user and a transition callback.
     * It must finish authorization checks before invoking that transition; its
     * persistence callback must be database-only. This keeps SFTPGo calls
     * outside database transactions while the shared account lock covers both
     * the remote transition and the following local role write.
     *
     * @param  Closure(User, Closure(bool, Closure(User): mixed): mixed): mixed  $update
     */
    public function withRoleUpdateLock(User $user, Closure $update): mixed
    {
        $userId = $user->getKey();

        return $this->withRotationLock(
            $user,
            function () use ($userId, $update): mixed {
                $freshUser = User::query()->findOrFail($userId);
                $applyPhotographerRoleChange = function (bool $keepsPhotographerRole, Closure $persistUpdate) use ($freshUser): mixed {
                    $hadPhotographerRole = $freshUser->roles()
                        ->where('name', UserRole::PHOTOGRAPHER->value)
                        ->exists();

                    if ($hadPhotographerRole && ! $keepsPhotographerRole) {
                        $this->revokeWhileLocked($freshUser);
                    } elseif (! $hadPhotographerRole && $keepsPhotographerRole) {
                        $this->restorePhotographerRoleWhileLocked($freshUser);
                    }

                    return $persistUpdate($freshUser);
                };

                return $update($freshUser, $applyPhotographerRoleChange);
            },
        );
    }

    /** Execute revocation after the caller has acquired the per-account lock. */
    private function revokeWhileLocked(User $user): void
    {
        if ($user->ftp_account_status === self::STATUS_REVOKED) {
            return;
        }

        if (in_array($user->ftp_account_status, [self::STATUS_ACTIVE, self::STATUS_ERROR], true)) {
            $username = $this->accountNameFor($user);

            if (! $user->forceFill([
                'ftp_account_status' => self::STATUS_ERROR,
                'ftp_account_error' => self::REVOCATION_ERROR,
            ])->save()) {
                throw new \RuntimeException('Could not persist the FTP account revocation state.');
            }

            $this->deleteUser($username);
        }

        if (! $user->forceFill([
            'ftp_account_status' => self::STATUS_REVOKED,
            'ftp_revoked_at' => now(),
            'ftp_account_error' => null,
        ])->save()) {
            throw new \RuntimeException('Could not persist the revoked FTP account state.');
        }
    }

    /**
     * Persist an administrator's photographer-role grant under the account
     * lock. A deliberate revoke is provisioned again only when an administrator
     * explicitly restores the role; a never-provisioned pending account keeps
     * its existing first-time provisioning flow. No database transaction spans
     * the SFTPGo request.
     *
     * Called only by `withRoleUpdateLock()`, which has already acquired the
     * shared account lock and re-read the target. There is deliberately no
     * public "restore and persist" entry point: it would let a caller bypass
     * the role-snapshot precondition that the validated update path enforces.
     */
    private function restorePhotographerRoleWhileLocked(User $user): void
    {
        if ($user->ftp_account_status === self::STATUS_REVOKED) {
            $username = $this->accountNameFor($user);
            FtpInboxDirectory::ensure($username);

            if (! $this->sftpGo->isConfigured()) {
                throw SftpGoException::notConfigured();
            }

            if (! $user->forceFill([
                'ftp_account_status' => self::STATUS_ERROR,
                'ftp_account_error' => self::ROLE_RESTORATION_ERROR,
            ])->save()) {
                throw new \RuntimeException('Could not persist the FTP account restoration state.');
            }

            $password = $this->generateCameraPassword();
            $this->sftpGo->provisionUser($username, $password, $this->homeDirectoryFor($username));

            if (! $user->forceFill([
                'ftp_account_status' => self::STATUS_ACTIVE,
                'ftp_provisioned_at' => now(),
                'ftp_account_error' => null,
            ])->save()) {
                throw new \RuntimeException('Could not persist the restored FTP account state.');
            }
        } elseif (! in_array($user->ftp_account_status, [self::STATUS_ACTIVE, self::STATUS_PENDING], true)) {
            throw FtpCredentialException::notResettable((string) $user->ftp_account_status);
        }
    }

    /**
     * Reconciles the cached account state with SFTPGo (P1-M30).
     *
     * The columns of V041 are a **cache**, not the truth: an account that was
     * deleted or disabled by hand in SFTPGo leaves them stale, and the read
     * path (feature doc 7.4/7.5) is not allowed to repair that — a live query
     * there would make the inbox UI depend on a service that may be down and
     * would need a credential for a read. So the repair is an **explicit**
     * operation, called by `php artisan ftp:reconcile` and by nothing else.
     *
     * The question it answers is one: "does an SFTPGo account exist under this
     * user's slug, and is it enabled?". The answer is written to
     * `users.ftp_account_status` — plus `ftp_provisioned_at` and
     * `ftp_revoked_at`, which are the audit trail of that answer.
     *
     * | SFTPGo | portal before | portal after |
     * |---|---|---|
     * | account, enabled | `pending` / `error` / `active` | `active` |
     * | account, enabled | `revoked` | `revoked` (divergence, see below) |
     * | account, disabled | `active` | `revoked` + `ftp_revoked_at` |
     * | account, disabled | `error` | `pending` |
     * | account, disabled | `pending` / `revoked` | unchanged |
     * | unknown (404) | `active` | `revoked` + `ftp_revoked_at` |
     * | unknown (404) | `error` | `pending` |
     * | unknown (404) | `pending` / `revoked` | unchanged |
     * | unreachable / not configured / error | any | **unchanged**, `ftp_account_error` set, exception thrown |
     *
     * Five decisions in that table are load-bearing:
     *
     * 1. **`pending` never becomes `revoked`.** `pending` means "never
     *    provisioned", and it is the state in which a photographer may ask for
     *    credentials (P1-M58). A reconciliation that turned `pending` into
     *    `revoked` would take that door away — a photographer who never had
     *    an account would be told their access had been withdrawn. The same
     *    reason keeps `revoked` from becoming `pending`: the revocation was a
     *    deliberate decision (role loss, §7.16) and its audit trail
     *    (`ftp_revoked_at`) must not be overwritten by a cache correction.
     * 2. **A disabled account counts as withdrawn.** SFTPGo's `status` is the
     *    service's own answer to "may this account be used?". An account that
     *    exists but is disabled is an access that was withdrawn — by hand, in
     *    the service — and the portal has to say so, because the camera will
     *    not authenticate with it.
     * 3. **A revoked account is not resurrected.** If the service has an
     *    account again that the portal revoked, that is a manual intervention.
     *    The reconciliation reports it as a divergence and leaves the status
     *    alone: undoing a deliberate revocation is a decision for an operator,
     *    not a side effect of a cache repair.
     * 4. **An unknown outcome changes nothing.** If SFTPGo cannot be reached
     *    or is not configured, the state of the account is *unknown*, not
     *    "gone". Writing `revoked` there would take a working camera away on
     *    the strength of an outage. So the status stays, the reason is written
     *    to `ftp_account_error`, and the exception is thrown — fail-closed, and
     *    never a silent `active`.
     * 5. **An `error` state is resolved, not carried over.** `error` means "the
     *    last provisioning attempt failed, the outcome is unknown". The
     *    reconciliation knows the outcome: there is no account. That is not a
     *    revocation — the portal never had one to withdraw — it is `pending`,
     *    the state in which a credential may be requested again.
     *
     * The exception is the `SftpGoException` the client already raises: the
     * failure is the service's, its `reason` says which one it is
     * (`unreachable`, `not_configured`, `unauthorized`, …), and it carries no
     * secret — the camera password never reaches this path, because the
     * reconciliation only ever reads.
     *
     * @throws FtpCredentialException When the account has no
     *                                usable name.
     * @throws SftpGoException When the state could
     *                         not be determined.
     */
    public function reconcileAccount(User $user, array $orphanAccountNames = []): FtpAccountReconciliation
    {
        $userId = $user->getKey();

        try {
            return $this->withRotationLock(
                $user,
                function () use ($userId, $orphanAccountNames): FtpAccountReconciliation {
                    // The caller may have waited behind a slug replacement,
                    // reset, or revocation. Never use its pre-lock slug/status
                    // to choose an SFTPGo account or apply a resulting state.
                    $freshUser = User::query()->find($userId);

                    if ($freshUser === null) {
                        return FtpAccountReconciliation::skippedDeletedUser();
                    }

                    $username = $this->accountNameFor($freshUser);

                    try {
                        $account = $this->sftpGo->findUser($username);
                    } catch (SftpGoException $exception) {
                        // A 404 is a verdict, not a failure: the service
                        // answered, and its answer is "there is no such account".
                        if ($exception->reason === SftpGoException::REASON_NOT_FOUND) {
                            if ($orphanAccountNames !== []
                                && in_array($freshUser->ftp_account_status, [self::STATUS_ACTIVE, self::STATUS_ERROR], true)) {
                                return FtpAccountReconciliation::divergent(
                                    (string) $freshUser->ftp_account_status,
                                    FtpAccountReconciliation::REASON_ACCOUNT_NAME_DRIFT,
                                );
                            }

                            return $this->applyWithdrawnAccount(
                                $freshUser,
                                FtpAccountReconciliation::REASON_ACCOUNT_MISSING,
                            );
                        }

                        // Fail-closed: the outcome is unknown, so nothing about
                        // the status may change. Record the reason for the
                        // operator, then preserve the service exception.
                        $this->recordUnverifiableState($freshUser, $exception);

                        throw $exception;
                    }

                    if (! $this->isAccountEnabled($account)) {
                        return $this->applyWithdrawnAccount(
                            $freshUser,
                            FtpAccountReconciliation::REASON_ACCOUNT_DISABLED,
                        );
                    }

                    return $this->applyUsableAccount($freshUser);
                },
            );
        } catch (FtpCredentialException $exception) {
            if ($exception->reason !== FtpCredentialException::REASON_ROTATION_IN_PROGRESS) {
                throw $exception;
            }

            // This is only a read for the outcome message, not a reconciliation
            // decision. The account lock was not acquired, so leave the row
            // alone and make the current stored status visible to the caller.
            $currentUser = User::query()->find($userId);

            if ($currentUser === null) {
                return FtpAccountReconciliation::skippedDeletedUser();
            }

            return FtpAccountReconciliation::retryable(
                (string) $currentUser->ftp_account_status,
                FtpAccountReconciliation::REASON_ROTATION_IN_PROGRESS,
            );
        }
    }

    /**
     * The account exists and is enabled: the portal state is `active`.
     *
     * `ftp_provisioned_at` is filled only when it is still empty — it records
     * *that* the account was provisioned, and a reconciliation that overwrote
     * it with "now" would destroy the history of the original provisioning
     * (the same reason `revoke()` leaves the column alone).
     */
    private function applyUsableAccount(User $user): FtpAccountReconciliation
    {
        $previous = (string) $user->ftp_account_status;

        if ($previous === self::STATUS_REVOKED) {
            // The account was withdrawn deliberately and exists again — a
            // manual intervention in SFTPGo. Reported, not undone.
            return FtpAccountReconciliation::divergent(
                self::STATUS_REVOKED,
                FtpAccountReconciliation::REASON_REVOKED_ACCOUNT_FOUND,
            );
        }

        $changed = $previous !== self::STATUS_ACTIVE || $user->ftp_account_error !== null;

        $attributes = [
            'ftp_account_status' => self::STATUS_ACTIVE,
            'ftp_account_error' => null,
        ];

        if ($user->ftp_provisioned_at === null) {
            $attributes['ftp_provisioned_at'] = now();
            $changed = true;
        }

        if ($changed) {
            $user->forceFill($attributes)->save();
        }

        return FtpAccountReconciliation::active(
            FtpAccountReconciliation::REASON_ACCOUNT_FOUND,
            $changed,
        );
    }

    /**
     * The account does not exist (404) or is disabled: the access was
     * withdrawn.
     *
     * The state that is written depends on what the portal claimed before,
     * because "there is no account" and "the account was taken away" are two
     * different facts (§7.16): only the second one may write `revoked` with
     * an `ftp_revoked_at`.
     */
    private function applyWithdrawnAccount(User $user, string $reason): FtpAccountReconciliation
    {
        $previous = (string) $user->ftp_account_status;

        if ($previous === self::STATUS_ACTIVE) {
            $user->forceFill([
                'ftp_account_status' => self::STATUS_REVOKED,
                'ftp_revoked_at' => now(),
                'ftp_account_error' => null,
            ])->save();

            return FtpAccountReconciliation::withdrawn(self::STATUS_REVOKED, $reason, true);
        }

        if ($previous === self::STATUS_ERROR) {
            // The unknown is resolved: there is no account. That is not a
            // revocation (the portal never had one to withdraw), it is the
            // state in which a credential may be requested again.
            $user->forceFill([
                'ftp_account_status' => self::STATUS_PENDING,
                'ftp_account_error' => null,
            ])->save();

            return FtpAccountReconciliation::withdrawn(self::STATUS_PENDING, $reason, true);
        }

        // `pending` (never provisioned) and `revoked` (already withdrawn) are
        // both already the truth; nothing is written and `ftp_revoked_at`
        // keeps its original instant.
        return FtpAccountReconciliation::unchanged($previous, $reason);
    }

    /**
     * Whether SFTPGo's user object describes an account that may be used.
     *
     * `status` is SFTPGo's own switch (`SftpGoClient::USER_STATUS_ENABLED` is
     * the enabled value). A response without the field is treated as enabled:
     * the field is part of the documented user object, and the question the
     * reconciliation is really about is the account's *existence* — a missing
     * field must not turn a working camera into a `revoked` one.
     */
    private function isAccountEnabled(array $account): bool
    {
        $status = $account['status'] ?? null;

        if ($status === null) {
            return true;
        }

        return (int) $status === SftpGoClient::USER_STATUS_ENABLED;
    }

    /**
     * Records why the state could not be determined, without touching the
     * status.
     *
     * The text is written for the inbox UI, which shows it next to the status.
     * It therefore names the *category* of the failure and not the internals:
     * a photographer learns that the state could not be checked, the operator
     * gets the detail from the command output and the exception.
     */
    private function recordUnverifiableState(User $user, SftpGoException $exception): void
    {
        $reason = match ($exception->reason) {
            SftpGoException::REASON_UNREACHABLE => 'SFTPGo ist nicht erreichbar. Der Zustand des FTP-Kontos konnte nicht geprüft werden.',
            SftpGoException::REASON_NOT_CONFIGURED => 'SFTPGo ist nicht konfiguriert. Der Zustand des FTP-Kontos konnte nicht geprüft werden.',
            SftpGoException::REASON_UNAUTHORIZED => 'SFTPGo hat die Anfrage abgelehnt. Der Zustand des FTP-Kontos konnte nicht geprüft werden.',
            default => 'SFTPGo hat die Anfrage nicht beantwortet. Der Zustand des FTP-Kontos konnte nicht geprüft werden.',
        };

        if ($user->ftp_account_error === $reason) {
            return;
        }

        $user->forceFill([
            'ftp_account_error' => $reason,
        ])->save();
    }

    /**
     * A camera-usable password. Verified by construction, not by hope: the
     * result is returned only after it matched the pattern.
     */
    public function generateCameraPassword(): string
    {
        $length = random_int(self::PASSWORD_MIN_LENGTH, self::PASSWORD_MAX_LENGTH);

        for ($attempt = 0; $attempt < self::GENERATION_ATTEMPTS; $attempt++) {
            // 64 raw characters leave ample margin after filtering (57 of the
            // 62 alphanumeric symbols `Str::random()` produces survive), so the
            // length check below practically never needs a second attempt.
            $candidate = (string) preg_replace(
                self::NON_CAMERA_CHARACTERS,
                '',
                Str::random(64),
            );
            $candidate = substr($candidate, 0, $length);

            if (strlen($candidate) === $length && preg_match(self::PASSWORD_PATTERN, $candidate) === 1) {
                return $candidate;
            }
        }

        throw FtpCredentialException::generationFailed();
    }

    /**
     * Provisions the account, records that it exists, and returns the password
     * **once**.
     *
     * Nothing *secret* is written: no password column, no cache entry, no file.
     * The two columns that are written are the opposite of a secret — they are
     * what makes `ftp_account_status` true. A SFTPGo account exists exactly when
     * the column says `active` (19-ftp 7.16), so provisioning that left the
     * column alone would let the portal report `pending` or `revoked` while the
     * service holds a live credential, and the inbox would offer the wrong next
     * step. V041 created the column; this is the write that keeps it honest.
     *
     * Re-entry is the same transition, not a special case: a photographer who
     * was revoked and gets the role back provisions again, the column returns to
     * `active`, and `ftp_revoked_at` stays as the record of the past revocation.
     *
     * **The inbox directory exists before the account does (D-2).** SFTPGo does
     * not create `ftp/<slug>` ("you have to create the folder on disk
     * yourself"), so `ensure()` runs *before* `provisionUser()`. The order is
     * the guarantee, not a detail: the SFTPGo Admin API has no rollback for a
     * created user, so an account created first and then failed on `mkdir()`
     * would be exactly the state D-2 exists to make unrepresentable — a live
     * account pointing at a folder that is not there, which from the portal
     * looks like an empty inbox rather than an error. The reverse residue is
     * harmless: a directory without an account is an empty folder that the next
     * call reuses.
     *
     * `forceFill()` because neither column is mass-assignable — they are set by
     * this service and by `revoke()`, never from request input.
     */
    public function provisionAndShow(User $user): string
    {
        if ($user->ftp_account_status === self::STATUS_REVOKED) {
            throw FtpCredentialException::notResettable(self::STATUS_REVOKED);
        }

        $username = $this->accountNameFor($user);
        $password = $this->generateCameraPassword();

        // Fails closed: on a filesystem error this throws before any request
        // leaves the process, so the status stays `pending` and no account is
        // created (D-2). The same guarantee the slug write path gives.
        FtpInboxDirectory::ensure($username);

        $this->sftpGo->provisionUser($username, $password, $this->homeDirectoryFor($username));

        if (! $user->forceFill([
            'ftp_account_status' => self::STATUS_ACTIVE,
            'ftp_provisioned_at' => now(),
            'ftp_account_error' => null,
        ])->save()) {
            throw new \RuntimeException('Could not persist the provisioned FTP account state.');
        }

        return $password;
    }

    /**
     * Issues the calling photographer a camera password, **once** (P1-M33,
     * extended for first-time provisioning in P1-M58).
     *
     * The one action the inbox offers is "Neues Kamera-Passwort", and it has to
     * work for all three account states the photographer can be in. Which one it
     * is decides what this method does, and the table is closed — a state that
     * is not named here cannot get a credential:
     *
     * | `ftp_account_status` | what happens |
     * |---|---|
     * | `pending` | **provision** (`provisionAndShow()`), password shown once |
     * | `active`  | **rotate** the password of the existing account |
     * | `revoked` | refuse, nothing reaches SFTPGo |
     * | `error`   | refuse, nothing reaches SFTPGo |
     *
     * `pending` has to provision, not rotate: `SftpGoClient::resetPassword()` is
     * a read-modify-write that starts with `findUser()`, so it answers 404 for an
     * account that was never created. Before this branch existed, a photographer
     * who never changed their slug had no way to get an account *at all* — the
     * status said `pending`, the UI said "request your credentials first", and
     * the only endpoint 404'd.
     *
     * `revoked` must not be revocable again by a click, and that is the reason
     * the reset is not simply "provision whatever is not active". The revocation
     * was a deliberate decision (a lost role, §7.16); re-creating the account
     * would hand a withdrawn photographer a working SFTPGo access again with one
     * click, and the whole guard would be worthless. `error` is refused for the
     * same reason in the other direction: the last provisioning attempt failed, so
     * the real state is unknown, and a reset must not overwrite it with a guess.
     *
     * Same show-once contract as `provisionAndShow()` for both successful paths:
     * the password goes to SFTPGo, comes back to the caller, and is nowhere else
     * — not in a column, not in a cache entry, not in the log, not in the audit
     * row.
     *
     * Three guards, in this order:
     *
     * 1. **Quota, before anything happens.** The check runs first so a rejected
     *    call generates no password, contacts no service and writes no audit
     *    row: it is not a reset attempt, it is the refusal of one. Note that a
     *    rejected call still increments the counter, so hammering the button
     *    cannot push the window forward indefinitely — the same deliberate
     *    choice `CheckoutRiskService` makes. It also covers the `pending` branch,
     *    which is why first-time provisioning cannot be used to mint credentials
     *    around the quota.
     * 2. **State, inside the `try` and before anything is sent.** Placement is
     *    the point, not a detail: the `catch` below audits every refusal that
     *    comes from there as a *failed attempt*, and a click on "new password" for
     *    a `revoked` account is exactly such an attempt. Checking before the
     *    `try` would refuse the same states and leave the interesting click
     *    unaudited — the hole this trail exists to close.
     * 3. **Audit row, for every attempt that got past the quota** — successful or
     *    not. A failed reset is the more interesting row: it is what a repeated
     *    failure against a live service looks like from the outside. The row is
     *    written from a method that never receives the password, so there is no
     *    path by which the secret could reach the table.
     *
     * The `pending` branch is the one path that writes no audit row, and that is
     * deliberate rather than an oversight: an account *creation* is not a reset,
     * and this table is the reset trail. `provisionAndShow()` is also
     * fail-closed on its own — the inbox directory is ensured *before* the
     * account is requested (D-2), and it writes `active` + `ftp_provisioned_at`
     * only after SFTPGo has accepted the account, so neither a filesystem
     * failure nor an unreachable service can leave the status claiming an
     * account that is not usable.
     *
     * A failure of the audit write itself is *not* swallowed. On the rotation
     * path that means a broken database can answer 500 after the password was
     * already rotated, so the photographer never sees the new password and has
     * to reset again — deliberately. The alternative, logging and carrying on,
     * turns the audit trail into something that can be skipped exactly when the
     * system is unhealthy, which is when it is worth having.
     *
     * @param  string|null  $ip  Request address for the audit row, or null when
     *                           the caller has no trustworthy one (console, job).
     */
    public function resetAndShow(User $user, ?string $ip = null): string
    {
        return $this->withRotationLock(
            $user,
            fn (): string => $this->resetWhileLocked($user, $ip),
        );
    }

    /**
     * Perform a reset or first-time provisioning while holding the account lock.
     */
    private function resetWhileLocked(User $user, ?string $ip): string
    {
        $user->refresh();
        $this->assertResetQuotaAvailable($user);

        if ($user->ftp_account_status === self::STATUS_PENDING) {
            return $this->provisionAndShow($user);
        }

        try {
            $this->assertPasswordMayBeReissued($user);
            $username = $this->accountNameFor($user);
            $password = $this->generateCameraPassword();
            $this->sftpGo->resetPassword($username, $password);
        } catch (Throwable $exception) {
            // Every refusal from here on is a failed reset, including the
            // portal-side preconditions (an account state that may not be
            // re-issued, no account name, a name that cannot be an account).
            // Those never reach SFTPGo, but the attempt is exactly what an audit
            // trail has to show.
            $this->recordResetAttempt($user, $ip, false);

            throw $exception;
        }

        $this->recordResetAttempt($user, $ip, true);

        return $password;
    }

    /**
     * Changes the camera password of an account, confirmed by the current one
     * (D-51).
     *
     * The reset above is the recovery path for a *lost* password; this is the
     * path for a password the photographer knows and wants replaced. The
     * difference is the confirmation: because the portal stores no camera
     * password (P1-M23), the current one can only be verified against SFTPGo,
     * and that check is what separates this operation from the reset — a reset
     * needs no proof of ownership, a change needs the very credential it
     * replaces.
     *
     * The order of the four steps is the contract, and every position in it is
     * load-bearing:
     *
     * 1. **Quota, before anything else.** The change is the same act on the
     *    same credential as the reset — it replaces the password of a working
     *    camera — so it shares the hourly per-account quota
     *    (`assertResetQuotaAvailable()`). A rejected call therefore contacts no
     *    service, generates no password and writes no audit row: it is the
     *    refusal of an attempt, not an attempt. The counter is incremented
     *    before the check, so hammering cannot push the window forward.
     * 2. **State, before the service is contacted.** Only an `active` account
     *    has a current password that could be confirmed. A `pending` account
     *    was never provisioned — it has no password to confirm, and its
     *    credential comes from the access-data request instead; a `revoked` or
     *    `error` account may not be re-issued at all (§7.16). The check is the
     *    existing `assertPasswordMayBeReissued()`, so a state that a later
     *    migration adds is refused by default.
     * 3. **The current password is verified against SFTPGo.** The verdict comes
     *    from the service, because the portal has no copy of the password to
     *    compare with. A wrong password is a failed attempt: it is audited as
     *    one and **nothing is written to SFTPGo** — a rejected confirmation may
     *    not invalidate the credential the camera is holding right now. No new
     *    password is generated either; a value that is thrown away again would
     *    only widen the window in which a secret exists.
     * 4. **Only then is a new password generated and written.** The same
     *    `generateCameraPassword()` as the reset, so the camera alphabet
     *    (`^[a-km-zA-HJ-NP-Z2-9]{10,12}$`) is guaranteed — a camera cannot
     *    type special characters — and the same `resetPassword()` write, which
     *    keeps the rest of the account configuration intact.
     *
     * The audit trail is the same one the reset writes to
     * (`ftp_password_resets`): a change is a rotation, and the table is the
     * complete record of the rotations of an account. Every attempt that got
     * past the quota produces a row, successful or not — the refusal of a
     * state and a wrong current password are exactly the rows that explain a
     * photographer's complaint later.
     *
     * The new password is returned **once** and is nowhere else: no column, no
     * cache entry, no log line, no audit row. Neither is the current password —
     * it is passed to SFTPGo and forgotten.
     *
     * A failure of the audit write itself is not swallowed (the same
     * `FtpAuditWriteException` behaviour as the reset): on the success path it
     * means the camera runs on a password that nobody wrote down, which is the
     * harder failure and the deliberate one.
     *
     * @param  string|null  $ip  Request address for the audit row, or null when
     *                           the caller has no trustworthy one (console, job).
     */
    public function changeAndShow(
        User $user,
        #[\SensitiveParameter] string $currentPassword,
        ?string $ip = null,
    ): string {
        return $this->withRotationLock(
            $user,
            fn (): string => $this->changeWhileLocked($user, $currentPassword, $ip),
        );
    }

    /**
     * Serialize reset, provisioning and self-service changes for this account.
     *
     * The lock covers quota accounting, portal-side state checks, all SFTPGo
     * calls, and the audit insert; no database transaction spans those calls.
     */
    private function withRotationLock(User $user, Closure $rotation): mixed
    {
        try {
            return Cache::lock(
                self::rotationLockKey((string) $user->getKey()),
                self::ROTATION_LOCK_TTL_SECONDS,
            )->block(
                self::ROTATION_LOCK_WAIT_SECONDS,
                $rotation,
            );
        } catch (LockTimeoutException) {
            throw FtpCredentialException::rotationInProgress();
        }
    }

    /**
     * Execute every part of a self-service change while holding the account lock.
     */
    private function changeWhileLocked(
        User $user,
        #[\SensitiveParameter] string $currentPassword,
        ?string $ip,
    ): string {
        $user->refresh();
        $this->assertResetQuotaAvailable($user);

        try {
            $this->assertPasswordMayBeReissued($user);
            $username = $this->accountNameFor($user);

            // The confirmation, before anything is written: a wrong current
            // password must not invalidate the credential the camera holds.
            if (! $this->sftpGo->verifyPassword($username, $currentPassword)) {
                throw FtpCredentialException::invalidCurrentPassword();
            }

            $password = $this->generateCameraPassword();
            $this->sftpGo->resetPassword($username, $password);
        } catch (Throwable $exception) {
            // Every refusal and every failure from here on is a failed attempt,
            // including the portal-side preconditions (a state that may not be
            // re-issued, no account name, a name that cannot be an account) and
            // the rejected current password. The row is what makes the attempt
            // attributable afterwards.
            $this->recordResetAttempt($user, $ip, false);

            throw $exception;
        }

        $this->recordResetAttempt($user, $ip, true);

        return $password;
    }

    /**
     * Only an `active` account has a password that may be replaced.
     *
     * Written as a positive allow rather than as a list of refusals on purpose:
     * a state that is added to the enum by a later migration is then refused by
     * default instead of silently inheriting the rotation. The column is
     * `NOT NULL` with default `pending` since V041, so there is no "unknown"
     * value to accommodate — and if there ever were, refusing is the right answer
     * anyway.
     */
    private function assertPasswordMayBeReissued(User $user): void
    {
        if ($user->ftp_account_status === self::STATUS_ACTIVE) {
            return;
        }

        throw FtpCredentialException::notResettable((string) $user->ftp_account_status);
    }

    /**
     * Throws `FtpCredentialException::rate_limited` once the account has used up
     * its hourly quota. `hit()` returns the count *including* this call, so
     * `> RESET_LIMIT_PER_HOUR` is what makes calls 1..RESET_LIMIT_PER_HOUR pass
     * and the next one fail.
     */
    private function assertResetQuotaAvailable(User $user): void
    {
        $key = self::resetQuotaKey((string) $user->getKey());
        $attempts = (int) RateLimiter::hit($key, self::RESET_WINDOW_SECONDS);

        if ($attempts > self::RESET_LIMIT_PER_HOUR) {
            throw FtpCredentialException::rateLimited(
                self::RESET_LIMIT_PER_HOUR,
                RateLimiter::availableIn($key),
            );
        }
    }

    /**
     * Appends one row to the P1-M33 audit trail. Called for every attempt that
     * passed the quota, so the table is a complete record of the attempts and
     * not a sample.
     *
     * The trail is shared by the reset and the self-service change (D-51): both
     * replace the password of an account, and an account has exactly one
     * credential — so a row that could not tell the two apart would be a row
     * that could not answer the question it exists for.
     */
    private function recordResetAttempt(User $user, ?string $ip, bool $success): void
    {
        $row = FtpPasswordReset::query()->create([
            'user_id' => $user->getKey(),
            'reset_at' => now(),
            'ip' => $ip,
            'success' => $success,
        ]);

        // `create()` returns an unsaved model when a `creating` listener vetoes
        // the insert instead of throwing, so a vetoed write would otherwise be
        // indistinguishable from a successful one — an unaudited rotation, which
        // is the exact hole this trail exists to close. The password has already
        // changed at this point, so the failure has to be loud rather than
        // silently tolerated.
        if (! $row->exists) {
            throw FtpAuditWriteException::forPasswordReset();
        }
    }

    /**
     * The SFTPGo account name for a user. There is no fallback to the primary
     * key: `FtpController` tolerates a missing slug for the inbox path, but an
     * account named after a UUID would be a name nobody can type on a camera.
     *
     * The format rule is `App\Support\FtpSlug::isValid()` (P1-M21) — one
     * definition, shared with the profile form and with SftpGoClient.
     */
    private function accountNameFor(User $user): string
    {
        $slug = $user->ftp_slug;

        if (! is_string($slug) || $slug === '') {
            throw FtpCredentialException::missingAccountName();
        }

        if (! FtpSlug::isValid($slug)) {
            throw FtpCredentialException::unusableAccountName($slug);
        }

        return $slug;
    }

    /**
     * The home directory as the service must see it.
     *
     * It is derived from the `ftp_inbox` disk root, not from a second constant:
     * both containers mount the same host directory at the same in-container
     * path (`/home/webadmin/websites/ftp` -> `/var/www/ftp`, see
     * `deployment/docker-compose.yml`), so the portal and SFTPGo agree on one
     * string. The disk stays local on purpose — no `sftp` Flysystem driver
     * (feature doc 7.8, P1-M25).
     */
    private function homeDirectoryFor(string $username): string
    {
        $root = config('filesystems.disks.ftp_inbox.root');

        if (! is_string($root) || $root === '' || ! str_starts_with($root, '/')) {
            throw FtpCredentialException::unusableInboxPath();
        }

        return rtrim($root, '/').'/'.$username;
    }
}

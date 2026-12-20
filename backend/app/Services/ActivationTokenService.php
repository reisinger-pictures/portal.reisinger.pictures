<?php

namespace App\Services;

use App\Support\EmailNormalizer;

/**
 * Issues the one-time activation token of `magic_links` (V111) — the link
 * that opens a session without a password (admin-created account, portal
 * account from a model registration).
 *
 * ## Why this is a claim and not an upsert (D-17)
 *
 * Every issuance used to be an upsert keyed by e-mail, which made the **last**
 * issuance win and silently invalidated the link an earlier one had already
 * handed out. The rule implemented instead: **a still valid token is never
 * replaced.** {@see MagicLinkService::issue()} returns `null` when one is
 * already live for `(email, activation)`, and the caller must then not send a
 * mail — the honest answer is that the act is already done, which is also why
 * the response stays a success.
 *
 * The claim is atomic: `magic_links.claim_key` is UNIQUE while the token is
 * live, so at most one concurrent caller inserts. An existing row is only
 * taken over by a conditional UPDATE restricted to expired rows; a
 * concurrent takeover matches no row and gets `null`.
 *
 * The claim and the consume compare the same stored `expires_at`, so there is
 * no boundary second in which one side treats a token as live and the other
 * as expired.
 */
class ActivationTokenService
{
    public function __construct(private readonly MagicLinkService $magicLinks) {}

    /**
     * Claims the activation token slot for one email address.
     *
     * @return string|null the plaintext token when this call won the claim and
     *                     the caller must mail it, or `null` when a still valid
     *                     token already exists
     */
    public function issue(string $email): ?string
    {
        return $this->magicLinks->issue(
            EmailNormalizer::normalize($email),
            MagicLinkService::PURPOSE_ACTIVATION,
        );
    }

    /**
     * The lifetime of an activation link, shared with the consume check
     * (`auth.passwords.users.expire`, default 60 minutes).
     */
    public function lifetimeMinutes(): int
    {
        return $this->magicLinks->lifetimeMinutes();
    }
}

<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A failed OIDC/SSO login (issues #478/#479).
 *
 * `reason()` is a fixed, non-secret code that the controller maps to a German
 * message on the frontend. The exception message may carry a technical detail
 * for the log, never for the response: IdP-provided text is untrusted and is
 * deliberately not reflected.
 */
class OidcException extends RuntimeException
{
    public const DISABLED = 'sso_disabled';

    public const NOT_CONFIGURED = 'sso_not_configured';

    public const DISCOVERY_FAILED = 'discovery_failed';

    public const TOKEN_EXCHANGE_FAILED = 'token_exchange_failed';

    public const INVALID_TOKEN = 'invalid_token';

    public const INVALID_STATE = 'invalid_state';

    public const EMAIL_UNVERIFIED = 'email_unverified';

    public const ACCOUNT_EXISTS = 'account_exists';

    public const BRAND_MISMATCH = 'brand_mismatch';

    public const RESERVED_ACCOUNT = 'reserved_account';

    public function __construct(private readonly string $reason, ?string $detail = null)
    {
        parent::__construct($detail ?? $reason);
    }

    public function reason(): string
    {
        return $this->reason;
    }
}

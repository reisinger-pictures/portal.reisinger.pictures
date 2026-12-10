<?php

namespace App\Support;

/**
 * Shared identity-document upload limits (#399/R8).
 *
 * The customer identity upload, the model registration/profile age proof
 * and the contract-signer identity upload historically repeated the same
 * mime/size set in four controllers. This class is now the single copy;
 * the storage and encryption envelopes behind each flow deliberately stay
 * separate. The rule strings composed from these constants must stay
 * byte-identical to the literals they replaced —
 * `IdentityDocumentRulesTest` pins them.
 */
final class IdentityDocumentRules
{
    /** Mime extensions accepted for identity documents, in rule order. */
    public const MIMES = 'jpg,jpeg,png,webp,pdf';

    /** Mime extensions accepted for model photos (no PDF). */
    public const PHOTO_MIMES = 'jpg,jpeg,png,webp';

    public const MAX_KILOBYTES = 10240;

    public const MAX_BYTES = self::MAX_KILOBYTES * 1024;

    /**
     * Detected mime => stored extension for identity documents;
     * `image/jpeg` normalises to `jpg`.
     *
     * @var array<string, string>
     */
    public const MIME_TO_EXTENSION = [
        'image/png' => 'png',
        'image/jpeg' => 'jpg',
        'image/webp' => 'webp',
        'application/pdf' => 'pdf',
    ];
}

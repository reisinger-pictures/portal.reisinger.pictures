<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Legal classification of a contract under the Austrian FAGG.
 *
 * The five values are persisted verbatim in `contracts.legal_classification`.
 * `unclear` deliberately behaves like a consumer contract: an unresolved case
 * carries the consumer's withdrawal right rather than silently taking it away.
 */
final class ContractLegalClassification
{
    public const CONSUMER_DISTANCE = 'consumer_distance';

    public const CONSUMER_OFF_PREMISES = 'consumer_off_premises';

    public const CONSUMER_NO_WITHDRAWAL = 'consumer_no_withdrawal';

    public const BUSINESS = 'business';

    public const UNCLEAR = 'unclear';

    /** § 18 Abs. 1 Z 10 FAGG — leisure activity at a fixed date. */
    public const EXCLUSION_LEISURE_FIXED_DATE = 'sec18_1_10_leisure_fixed_date';

    /** § 18 Abs. 1 Z 11 FAGG — digital content not on a tangible medium. */
    public const EXCLUSION_DIGITAL_CONTENT = 'sec18_1_11_digital_content';

    /** @var list<string> */
    public const ALL = [
        self::CONSUMER_DISTANCE,
        self::CONSUMER_OFF_PREMISES,
        self::CONSUMER_NO_WITHDRAWAL,
        self::BUSINESS,
        self::UNCLEAR,
    ];

    /** @var list<string> */
    public const EXCLUSION_BASES = [
        self::EXCLUSION_LEISURE_FIXED_DATE,
        self::EXCLUSION_DIGITAL_CONTENT,
    ];

    /** @var list<string> */
    public const WITHDRAWAL_RIGHT = [
        self::CONSUMER_DISTANCE,
        self::CONSUMER_OFF_PREMISES,
        self::UNCLEAR,
    ];

    public static function isConsumer(string $classification): bool
    {
        return in_array($classification, self::WITHDRAWAL_RIGHT, true)
            || $classification === self::CONSUMER_NO_WITHDRAWAL;
    }

    public static function hasWithdrawalRight(?string $classification): bool
    {
        return $classification !== null && in_array($classification, self::WITHDRAWAL_RIGHT, true);
    }

    /**
     * Read-time fallback for rows created before V108: a stored value wins,
     * otherwise the legacy boolean flag maps to a consumer classification.
     * New rows never rely on this fallback for a decision the client controls.
     */
    public static function resolve(?string $stored, bool $legacyConsumerFlag): string
    {
        if ($stored !== null && $stored !== '') {
            // An unknown persisted value must fail safe like `unclear`
            // (consumer with withdrawal right), never silently drop the right.
            return in_array($stored, self::ALL, true) ? $stored : self::UNCLEAR;
        }

        return $legacyConsumerFlag ? self::CONSUMER_DISTANCE : self::BUSINESS;
    }

    /**
     * Cross-field rule shared by both request classes: only
     * `consumer_no_withdrawal` carries an exclusion basis, and it must carry
     * one of the two statutory bases.
     */
    public static function exclusionBasisError(?string $classification, ?string $basis): ?string
    {
        if ($basis === null) {
            return $classification === self::CONSUMER_NO_WITHDRAWAL
                ? 'Für ein Verbraucherverhältnis ohne Rücktrittsrecht ist eine gesetzliche Ausnahme anzugeben.'
                : null;
        }

        if ($classification !== self::CONSUMER_NO_WITHDRAWAL) {
            return 'Eine Ausnahme vom Rücktrittsrecht ist nur bei einem Verbraucherverhältnis ohne Rücktrittsrecht zulässig.';
        }

        if (! in_array($basis, self::EXCLUSION_BASES, true)) {
            return 'Die gewählte gesetzliche Ausnahme ist ungültig.';
        }

        return null;
    }
}

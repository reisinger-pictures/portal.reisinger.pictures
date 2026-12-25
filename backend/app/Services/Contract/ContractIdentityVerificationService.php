<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Services\Ea\EaReceiptOcrService;
use Carbon\Carbon;
use Carbon\CarbonInterface;
use Normalizer;

/**
 * Local OCR-based identity-document check for public contract signers (Issue #344).
 *
 * The check is advisory only: it extracts a name and a plausible birthdate from
 * the uploaded image/PDF and reports typed flags. The birthdate never leaves
 * this call — it is not returned, logged or persisted. A human must still
 * inspect the document; OCR is not a legally binding age verification.
 */
final class ContractIdentityVerificationService
{
    /** A verified document satisfies the signing gate for this many hours. */
    public const VALID_FOR_HOURS = 24;

    private const MIME_PNG = 'image/png';

    private const MIME_JPEG = 'image/jpeg';

    private const MIME_WEBP = 'image/webp';

    private const MIME_PDF = 'application/pdf';

    private const REASON_MIME = 'mime';

    private const REASON_RASTER = 'raster';

    private const REASON_TOO_LARGE = 'too_large';

    private const REASON_ENVIRONMENT = 'environment';

    /** German labels for the stored invalidation reasons (#345/#346). */
    public const INVALIDATION_REASON_LABELS = [
        'document_incorrect' => 'Ausweisdokument unrichtig',
        'age_proof_incorrect' => 'Altersnachweis unrichtig',
    ];

    private const REASON_NO_TEXT = 'no_text';

    private const REASON_NAME_MISMATCH = 'name_mismatch';

    private const REASON_BIRTHDATE_INVALID = 'birthdate_invalid';

    private const REASON_UNDERAGE = 'underage';

    private const MIN_AGE = 18;

    private const MAX_AGE = 120;

    /**
     * Common German/English document field labels after {@see normalizeName()}.
     * Both umlaut-spelled and normalized ASCII variants are listed; labels are
     * never a source for signer-name matches.
     *
     * @var array<string, true>
     */
    private const LABEL_TOKENS = [
        'name' => true,
        'namen' => true,
        'vorname' => true,
        'vornamen' => true,
        'nachname' => true,
        'surname' => true,
        'given' => true,
        'names' => true,
        'geburtsdatum' => true,
        'geburtsort' => true,
        'staatsangehorigkeit' => true,
        'staatsangehoerigkeit' => true,
        'nationalitat' => true,
        'nationalitaet' => true,
        'nationality' => true,
        'gultig' => true,
        'gueltig' => true,
        'bis' => true,
        'expiry' => true,
        'expires' => true,
        'date' => true,
        'of' => true,
        'birth' => true,
        'ausstellungsdatum' => true,
        'issue' => true,
        'issued' => true,
        'geschlecht' => true,
        'sex' => true,
        'grosse' => true,
        'groesse' => true,
        'height' => true,
        'augenfarbe' => true,
        'eye' => true,
        'color' => true,
        'unterschrift' => true,
        'signature' => true,
        'ausweis' => true,
        'personalausweis' => true,
        'passport' => true,
        'pass' => true,
        'identity' => true,
        'card' => true,
        'document' => true,
        'dokument' => true,
        'foto' => true,
        'photo' => true,
        'specimen' => true,
        'musterausweis' => true,
        'nummer' => true,
        'number' => true,
        'ort' => true,
        'place' => true,
        'land' => true,
        'country' => true,
        'behorde' => true,
        'authority' => true,
        'valid' => true,
    ];

    /** Common German and English month names/abbreviations for named birthdates and expiries. */
    private const MONTH_NAMES = [
        'jan' => 1, 'januar' => 1, 'janner' => 1, 'jänner' => 1, 'january' => 1,
        'feb' => 2, 'februar' => 2, 'february' => 2,
        'mar' => 3, 'marz' => 3, 'märz' => 3, 'maerz' => 3, 'mrz' => 3, 'march' => 3,
        'apr' => 4, 'april' => 4,
        'mai' => 5, 'may' => 5,
        'jun' => 6, 'juni' => 6, 'june' => 6,
        'jul' => 7, 'juli' => 7, 'july' => 7,
        'aug' => 8, 'august' => 8,
        'sep' => 9, 'sept' => 9, 'september' => 9,
        'okt' => 10, 'oktober' => 10, 'oct' => 10, 'october' => 10,
        'nov' => 11, 'november' => 11,
        'dez' => 12, 'dezember' => 12, 'dec' => 12, 'december' => 12,
    ];

    /**
     * @return array{status: 'verified'|'rejected', reason: string|null, name_matches: bool, birthdate_valid: bool, age_ok: bool}
     */
    public function verify(
        EaReceiptOcrService $ocr,
        string $bytes,
        string $mime,
        string $signerName,
        CarbonInterface $at,
    ): array {
        if (! in_array($mime, [self::MIME_PNG, self::MIME_JPEG, self::MIME_WEBP, self::MIME_PDF], true)) {
            return $this->rejected(self::REASON_MIME);
        }

        $inspection = $mime === self::MIME_PDF
            ? $ocr->inspectPdf($bytes)
            : $ocr->inspectImage($bytes);

        $failure = $inspection['failure'] ?? null;
        if (is_string($failure) && in_array($failure, [
            self::REASON_RASTER,
            self::REASON_TOO_LARGE,
            self::REASON_ENVIRONMENT,
            self::REASON_NO_TEXT,
        ], true)) {
            return $this->rejected($failure);
        }

        $text = $inspection['text'] ?? null;
        if (! is_string($text) || trim($text) === '') {
            return $this->rejected(self::REASON_NO_TEXT);
        }

        $normalizedName = $this->normalizeName($signerName);
        $normalizedText = $this->normalizeName($text);
        $nameMatches = $this->namesMatch($normalizedName, $normalizedText);

        $found = $this->findBirthdate($text, $at);
        $birthdate = $found['date'];
        $age = $birthdate === null ? null : $birthdate->diffInYears($at);
        $birthdateValid = $found['underage'] || $birthdate !== null;
        $ageOk = $age !== null && $age >= self::MIN_AGE && $age <= self::MAX_AGE;

        if (! $nameMatches) {
            return [
                'status' => 'rejected',
                'reason' => self::REASON_NAME_MISMATCH,
                'name_matches' => false,
                'birthdate_valid' => $birthdateValid,
                'age_ok' => $ageOk,
            ];
        }

        if ($birthdate === null) {
            return [
                'status' => 'rejected',
                'reason' => $found['underage'] ? self::REASON_UNDERAGE : self::REASON_BIRTHDATE_INVALID,
                'name_matches' => true,
                'birthdate_valid' => $found['underage'],
                'age_ok' => false,
            ];
        }

        if (! $ageOk) {
            return [
                'status' => 'rejected',
                'reason' => self::REASON_BIRTHDATE_INVALID,
                'name_matches' => true,
                'birthdate_valid' => true,
                'age_ok' => false,
            ];
        }

        return [
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
        ];
    }

    /** The single authority for the signing gate; controller and tests share it. */
    public function hasValidDocument(ContractSigner $signer, ?CarbonInterface $now = null): bool
    {
        // Database clock like every deadline decision, and brand-scoped even
        // though the signer is already bound to its contract: defence in depth.
        $cutoff = ($now ?? Contract::databaseNow())->copy()->subHours(self::VALID_FOR_HOURS);
        $brand = $signer->contract?->brand?->value;

        if ($signer->relationLoaded('identityDocuments')) {
            return $signer->getRelation('identityDocuments')->contains(
                static function (ContractIdentityDocument $document) use ($brand, $cutoff): bool {
                    if ($document->status !== 'verified'
                        || $document->invalidated_at !== null
                        || $document->checked_at === null
                        || $document->checked_at->lessThan($cutoff)) {
                        return false;
                    }

                    return ! is_string($brand) || $brand === '' || $document->brand === $brand;
                },
            );
        }

        $query = $signer->identityDocuments()
            ->where('status', 'verified')
            ->whereNull('invalidated_at')
            ->whereNotNull('checked_at')
            ->where('checked_at', '>=', $cutoff);

        if (is_string($brand) && $brand !== '') {
            $query->where('brand', $brand);
        }

        return $query->exists();
    }

    /**
     * Whether this signer was ever invalidated. The 48-hour re-sign window
     * gates exactly the signers whose document was invalidated, not every
     * still-joined signer of the same contract (#345), and it must survive the
     * required re-upload: after uploading a new document the signer still has
     * to sign inside the window.
     */
    public function hasInvalidatedDocument(ContractSigner $signer): bool
    {
        $brand = $signer->contract?->brand?->value;

        $query = $signer->identityDocuments()->whereNotNull('invalidated_at');
        if (is_string($brand) && $brand !== '') {
            $query->where('brand', $brand);
        }

        return $query->exists();
    }

    /**
     * Whether the signer's current document is the invalidated one. A newer
     * upload supersedes it; this is the hint text decision, not the window.
     */
    public function hasCurrentInvalidatedDocument(ContractSigner $signer): bool
    {
        $brand = $signer->contract?->brand?->value;

        $query = $signer->identityDocuments();
        if (is_string($brand) && $brand !== '') {
            $query->where('brand', $brand);
        }

        return $query->latest('created_at')->first()?->invalidated_at !== null;
    }

    /**
     * PDF audit block for one signer (#346). Human-readable presentation of
     * the verification metadata and the optional invalidation; like
     * `identitySummary()` it never carries `storage_path`, image data, OCR
     * text or a birthdate.
     *
     * @return array{
     *     name: string,
     *     email: string,
     *     roles: string,
     *     result_label: string,
     *     checked_at: ?Carbon,
     *     name_label: string,
     *     age_label: string,
     *     invalidated_at: ?Carbon,
     *     invalidation_reason: ?string,
     *     invalidated_by: ?string
     * }|null
     */
    public function identityAudit(ContractSigner $signer): ?array
    {
        $brand = $signer->contract?->brand?->value;

        $query = $signer->identityDocuments()->with('invalidatedBy');
        if (is_string($brand) && $brand !== '') {
            $query->where('brand', $brand);
        }

        $documents = $query->get();
        if ($documents->isEmpty()) {
            return null;
        }

        $latest = $documents
            ->sortByDesc(static fn (ContractIdentityDocument $document): int => $document->checked_at?->getTimestamp() ?? 0)
            ->first();
        $invalidated = $documents
            ->filter(static fn (ContractIdentityDocument $document): bool => $document->invalidated_at !== null)
            ->sortByDesc(static fn (ContractIdentityDocument $document): int => $document->invalidated_at?->getTimestamp() ?? 0)
            ->first();

        $actor = $invalidated?->invalidatedBy;
        $actorLabel = $actor?->name;
        if ($actorLabel === null || $actorLabel === '') {
            $actorLabel = $actor?->email;
        }

        return [
            'name' => (string) $signer->name,
            'email' => $signer->email,
            'roles' => is_array($signer->roles) ? implode(', ', $signer->roles) : (string) ($signer->roles ?? ''),
            'result_label' => $invalidated !== null ? 'Für ungültig erklärt' : 'Gültig',
            'checked_at' => $latest?->checked_at,
            'name_label' => $latest?->name_matches === true ? 'Ja' : 'Nein',
            'age_label' => $latest?->age_ok === true
                ? 'Plausibles Alter nachgewiesen'
                : ($latest?->birthdate_valid === true ? 'Alter nicht bestätigt' : 'Geburtsdatum nicht erkannt'),
            'invalidated_at' => $invalidated?->invalidated_at,
            'invalidation_reason' => $invalidated?->invalidated_reason !== null
                ? (self::INVALIDATION_REASON_LABELS[$invalidated->invalidated_reason] ?? $invalidated->invalidated_reason)
                : null,
            'invalidated_by' => $invalidated !== null ? $actorLabel : null,
        ];
    }

    /**
     * Management read model for one signer. Deliberately exposes only
     * verification metadata; `storage_path`, OCR text and birthdate never
     * leave the service and are absent from every API response (#344/#345).
     *
     * @return array{
     *     identity_document_status: string,
     *     identity_document_checked_at: ?string,
     *     identity_document_valid: bool,
     *     identity_document_invalidated_at: ?string
     * }
     */
    public function identitySummary(ContractSigner $signer, ?CarbonInterface $now = null): array
    {
        $brand = $signer->contract?->brand?->value;
        if ($signer->relationLoaded('identityDocuments')) {
            $documents = $signer->getRelation('identityDocuments');
            if (is_string($brand) && $brand !== '') {
                $documents = $documents->where('brand', $brand);
            }
        } else {
            $query = $signer->identityDocuments();
            if (is_string($brand) && $brand !== '') {
                $query->where('brand', $brand);
            }
            $documents = $query->get();
        }
        $latest = $documents->sortByDesc(static fn ($document) => $document->checked_at?->getTimestamp() ?? 0)->first();
        $invalidated = $documents
            ->filter(static fn ($document): bool => $document->invalidated_at !== null)
            ->sortByDesc(static fn ($document) => $document->invalidated_at?->getTimestamp() ?? 0)
            ->first();

        return [
            'identity_document_status' => $latest?->status ?? 'none',
            'identity_document_checked_at' => $latest?->checked_at?->toIso8601String(),
            'identity_document_valid' => $this->hasValidDocument($signer, $now),
            'identity_document_invalidated_at' => $invalidated?->invalidated_at?->toIso8601String(),
        ];
    }

    /** Diacritics, case and punctuation are ignored; letter sequence is not. */
    public function normalizeName(string $value): string
    {
        $decomposed = Normalizer::normalize($value, Normalizer::FORM_D);
        $folded = mb_strtolower(is_string($decomposed) ? $decomposed : $value);
        $unmarked = (string) preg_replace('/\p{M}+/u', '', $folded);
        $letters = preg_replace('/[^\p{L}]+/u', ' ', $unmarked) ?? '';

        return trim((string) preg_replace('/\s+/u', ' ', $letters));
    }

    /**
     * Token-based name comparison independent of field order. Common German and
     * English field-label tokens are excluded from the OCR tokens and are never
     * a match source. Every signer token must match a *different* OCR token:
     * used OCR token indexes are not reused for a later signer token, so a
     * repeated signer token (`Max Max`) needs two occurrences in the OCR text.
     * A token matches on exact equality, or — for signer tokens of at least 4
     * characters — when it occurs inside an OCR token with at most 5 leading
     * and 1 trailing extra characters. This tolerates MRZ prefixes
     * (`ppautmustermann`) and single `<`→`C` OCR artifacts (`cmaximilian`),
     * while short tokens never match longer names (`max` vs. `maximilian`,
     * `anna` vs. `annabella`).
     */
    private function namesMatch(string $normalizedName, string $normalizedText): bool
    {
        $signerTokens = array_filter(explode(' ', $normalizedName), static fn (string $token): bool => $token !== '');
        if ($signerTokens === []) {
            return false;
        }

        $ocrTokens = array_values(array_filter(
            explode(' ', $normalizedText),
            static fn (string $token): bool => $token !== '' && ! isset(self::LABEL_TOKENS[$token]),
        ));
        $usedOcrTokens = [];

        foreach ($signerTokens as $signerToken) {
            $length = mb_strlen($signerToken, 'UTF-8');
            $matched = false;

            foreach ($ocrTokens as $index => $ocrToken) {
                if (isset($usedOcrTokens[$index])) {
                    continue;
                }

                if ($ocrToken === $signerToken) {
                    $matched = true;
                } elseif ($length >= 4) {
                    $position = mb_strpos($ocrToken, $signerToken, 0, 'UTF-8');
                    $matched = $position !== false
                        && $position <= 5
                        && mb_strlen($ocrToken, 'UTF-8') - $position - $length <= 1;
                }

                if ($matched) {
                    $usedOcrTokens[$index] = true;
                    break;
                }
            }

            if (! $matched) {
                return false;
            }
        }

        return true;
    }

    /**
     * @return array{status: 'rejected', reason: string, name_matches: false, birthdate_valid: false, age_ok: false}
     */
    private function rejected(string $reason): array
    {
        return [
            'status' => 'rejected',
            'reason' => $reason,
            'name_matches' => false,
            'birthdate_valid' => false,
            'age_ok' => false,
        ];
    }

    /**
     * Pick the earliest plausible birthdate. A labeled/MRZ expiry date, when
     * present, rules out any candidate on or after it. Nothing is returned to
     * the caller except the derived booleans in {@see verify()}.
     */
    /**
     * @return array{date: ?CarbonInterface, underage: bool}
     */
    private function findBirthdate(string $text, CarbonInterface $at): array
    {
        $expiry = $this->findExpiry($text, $at);
        $candidates = $this->dateCandidates($text, $at);
        $plausible = [];
        $underage = false;

        foreach ($candidates as $candidate) {
            if ($expiry !== null && ! $candidate->lessThan($expiry)) {
                continue;
            }

            if ($candidate->greaterThan($at)) {
                continue;
            }

            $age = $candidate->diffInYears($at);
            if ($age >= self::MIN_AGE && $age <= self::MAX_AGE) {
                $plausible[] = $candidate;
            } elseif ($age < self::MIN_AGE) {
                $underage = true;
            }
        }

        if ($plausible === []) {
            return ['date' => null, 'underage' => $underage];
        }

        usort($plausible, static fn (CarbonInterface $a, CarbonInterface $b): int => $a->getTimestamp() <=> $b->getTimestamp());

        return ['date' => $plausible[0], 'underage' => false];
    }

    /**
     * Numeric dates use `.`, `-` or `/` with optional whitespace around each
     * separator; ISO year-first dates and German/English month names are scanned
     * as well. Every candidate goes through checkdate and the existing
     * expiry/age logic in {@see findBirthdate()}.
     *
     * @return list<CarbonInterface>
     */
    private function dateCandidates(string $text, CarbonInterface $at): array
    {
        $mrz = $this->mrzDates($text, $at);
        $scanText = $mrz['scan_text'] ?? $text;
        $dates = $mrz['birthdates'] ?? [];

        // Year-first ISO dates first so their digits cannot be re-read as DD.MM.YY.
        $isoPattern = '/(?<!\d)(\d{4})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})(?!\d)/u';
        if (preg_match_all($isoPattern, $scanText, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $date = $this->makeDate((int) $matches[3][$index], (int) $matches[2][$index], (int) $matches[1][$index], $at);
                if ($date !== null) {
                    $dates[] = $date;
                }
            }
        }
        $scanText = (string) preg_replace($isoPattern, ' ', $scanText);

        // DD.MM.YYYY / DD-MM-YYYY / DD/MM/YYYY (with optional spaces around
        // separators), then the two-digit variant without matching a prefix of
        // a four-digit year.
        $longYearPattern = '/(?<!\d)(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{4})(?!\d)/u';
        if (preg_match_all($longYearPattern, $scanText, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $date = $this->makeDate((int) $matches[1][$index], (int) $matches[2][$index], (int) $matches[3][$index], $at);
                if ($date !== null) {
                    $dates[] = $date;
                }
            }
        }

        $withoutLongYears = (string) preg_replace($longYearPattern, ' ', $scanText);
        $shortYearPattern = '/(?<!\d)(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{2})(?!\d)/u';
        if (preg_match_all($shortYearPattern, $withoutLongYears, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $year = $this->expandTwoDigitYear((int) $matches[3][$index], $at->year);
                $date = $this->makeDate((int) $matches[1][$index], (int) $matches[2][$index], $year, $at);
                if ($date !== null) {
                    $dates[] = $date;
                }
            }
        }

        $monthNamePattern = '/(?<!\d)(\d{1,2})\.?\s+('.$this->monthNamePattern().')\.?\s+(\d{4})(?!\d)/iu';
        if (preg_match_all($monthNamePattern, $scanText, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $date = $this->dateFromMonthName($matches[2][$index], $matches[1][$index], $matches[3][$index], $at);
                if ($date !== null) {
                    $dates[] = $date;
                }
            }
        }

        return $this->uniqueDates($dates);
    }

    private function dateFromMonthName(string $monthName, string $day, string $year, CarbonInterface $at): ?CarbonInterface
    {
        $month = self::MONTH_NAMES[mb_strtolower($monthName, 'UTF-8')] ?? null;

        return $month === null ? null : $this->makeDate((int) $day, $month, (int) $year, $at);
    }

    /** Longest-first regex alternation of the supported month names/abbreviations. */
    private function monthNamePattern(): string
    {
        static $pattern = null;
        if (is_string($pattern)) {
            return $pattern;
        }

        $names = array_keys(self::MONTH_NAMES);
        usort($names, static fn (string $a, string $b): int => mb_strlen($b, 'UTF-8') <=> mb_strlen($a, 'UTF-8'));

        $pattern = implode('|', array_map(static fn (string $name): string => preg_quote($name, '/'), $names));

        return $pattern;
    }

    /**
     * MRZ date fields are DDMMYY followed by an optional ISO 7064 check digit.
     * A wrong check digit rejects that field; no digit is also accepted.
     *
     * @return array{scan_text: string, birthdates: list<CarbonInterface>, expiries: list<CarbonInterface>}
     */
    private function mrzDates(string $text, CarbonInterface $at): array
    {
        $birthdates = [];
        $expiries = [];
        $scanText = $text;

        $pattern = '/(?<!\d)(\d{6})(\d)?(?![0-9])([A-Z<]*)(\d{6})(\d)?(?!\d)/u';
        if (preg_match_all($pattern, $text, $matches, PREG_OFFSET_CAPTURE) > 0) {
            foreach ($matches[0] as $index => [$token, $offset]) {
                if (! $this->mrzCheckDigitOk($matches[1][$index][0], $matches[2][$index][0] ?? null)
                    || ! $this->mrzCheckDigitOk($matches[4][$index][0], $matches[5][$index][0] ?? null)) {
                    continue;
                }

                $birth = $this->makeMrzDate($matches[1][$index][0], $at, false);
                $expiry = $this->makeMrzDate($matches[4][$index][0], $at, true);
                if ($birth !== null) {
                    $birthdates[] = $birth;
                }
                if ($expiry !== null) {
                    $expiries[] = $expiry;
                }
                $scanText = substr_replace($scanText, str_repeat(' ', strlen((string) $token)), (int) $offset, strlen((string) $token));
            }
        }

        return [
            'scan_text' => $scanText,
            'birthdates' => $this->uniqueDates($birthdates),
            'expiries' => $this->uniqueDates($expiries),
        ];
    }

    private function findExpiry(string $text, CarbonInterface $at): ?CarbonInterface
    {
        $mrz = $this->mrzDates($text, $at);
        $expiries = $mrz['expiries'] ?? [];
        if ($expiries !== []) {
            usort($expiries, static fn (CarbonInterface $a, CarbonInterface $b): int => $a->getTimestamp() <=> $b->getTimestamp());

            return $expiries[0];
        }

        $labeled = [];
        $label = '(?:Ablaufdatum|G[uü]ltig bis|Valid until|Expires?)\s*:?\s*';

        // Year-first ISO expiry, e.g. „Gültig bis: 2034-12-31“.
        if (preg_match_all('/'.$label.'(\d{4})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})(?!\d)/iu', $text, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $date = $this->makeDate((int) $matches[3][$index], (int) $matches[2][$index], (int) $matches[1][$index], $at);
                if ($date !== null) {
                    $labeled[] = $date;
                }
            }
        }

        // Day-first with `.`, `-` or `/` and optional whitespace, two- or four-digit year.
        if (preg_match_all('/'.$label.'(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{2,4})(?!\d)/iu', $text, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $year = strlen($matches[3][$index]) === 2
                    ? $this->expandTwoDigitYear((int) $matches[3][$index], $at->year, true)
                    : (int) $matches[3][$index];
                $date = $this->makeDate((int) $matches[1][$index], (int) $matches[2][$index], $year, $at);
                if ($date !== null) {
                    $labeled[] = $date;
                }
            }
        }

        // Named month expiry, e.g. „Gültig bis: 31. Dezember 2034“.
        if (preg_match_all('/'.$label.'(\d{1,2})\.?\s+('.$this->monthNamePattern().')\.?\s+(\d{4})(?!\d)/iu', $text, $matches) > 0) {
            foreach ($matches[0] as $index => $token) {
                $date = $this->dateFromMonthName($matches[2][$index], $matches[1][$index], $matches[3][$index], $at);
                if ($date !== null) {
                    $labeled[] = $date;
                }
            }
        }

        // Mixed notations must resolve to the earliest labeled expiry, not the
        // earliest matching pattern branch (ISO before day-first/month-name).
        $labeled = $this->uniqueDates($labeled);
        if ($labeled === []) {
            return null;
        }

        usort($labeled, static fn (CarbonInterface $a, CarbonInterface $b): int => $a->getTimestamp() <=> $b->getTimestamp());

        return $labeled[0];
    }

    private function makeMrzDate(string $YYMMDD, CarbonInterface $at, bool $future): ?CarbonInterface
    {
        if (preg_match('/^(\d{2})(\d{2})(\d{2})$/D', $YYMMDD, $match) !== 1) {
            return null;
        }

        return $this->makeDate(
            (int) $match[3],
            (int) $match[2],
            $this->expandTwoDigitYear((int) $match[1], $at->year, $future),
            $at,
        );
    }

    private function makeDate(int $day, int $month, int $year, CarbonInterface $at): ?CarbonInterface
    {
        if (! checkdate($month, $day, $year)) {
            return null;
        }

        return $at->copy()->setDate($year, $month, $day)->startOfDay();
    }

    /** Two-digit years are resolved relative to the reference year. */
    private function expandTwoDigitYear(int $shortYear, int $referenceYear, bool $future = false): int
    {
        $year = 2000 + $shortYear;

        if (! $future && $year > $referenceYear + 1) {
            return 1900 + $shortYear;
        }

        if ($future && $year < $referenceYear) {
            return 2100 + $shortYear;
        }

        return $year;
    }

    private function mrzCheckDigitOk(string $sixDigits, ?string $checkDigit): bool
    {
        if ($checkDigit === null || $checkDigit === '' || ! ctype_digit($sixDigits)) {
            return $checkDigit === null || $checkDigit === '';
        }

        if (! ctype_digit($checkDigit)) {
            return false;
        }

        $weights = [7, 3, 1];
        $sum = 0;
        for ($index = 0; $index < 6; $index++) {
            $sum += ((int) $sixDigits[$index]) * $weights[$index % 3];
        }

        return $sum % 10 === (int) $checkDigit;
    }

    /**
     * @param  list<CarbonInterface>  $dates
     * @return list<CarbonInterface>
     */
    private function uniqueDates(array $dates): array
    {
        $seen = [];
        $unique = [];

        foreach ($dates as $date) {
            $key = $date->toDateString();
            if (isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $unique[] = $date;
        }

        return $unique;
    }
}

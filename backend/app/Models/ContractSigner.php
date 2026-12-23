<?php

namespace App\Models;

use App\Exceptions\ContractIdentityException;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;
use Throwable;

class ContractSigner extends Model
{
    use HasFactory, HasUuids;

    public const IDENTITY_UNIQUE_INDEX = 'contract_signers_scope_normalized_email_unique';

    public const DUPLICATE_JOIN_ERROR = 'Für diese E-Mail besteht bereits ein Vertrag.';

    /** The invitation is delivered by e-mail to the stored address. */
    public const DELIVERY_EMAIL = 'email';

    /** Only the personal link is shown/shared; no mail is sent. */
    public const DELIVERY_LINK = 'link';

    /**
     * Canonical role names for the studio/photographer party. Contract roles
     * are free text, so matching is case-insensitive.
     *
     * @var list<string>
     */
    public const SELF_ROLE_SYNONYMS = ['fotograf', 'fotografin', 'photographer', 'studio'];

    public const SELF_ROLE_FALLBACK = 'Fotograf';

    /**
     * Resolve the signing role for the authenticated studio user.
     *
     * An existing studio role keeps its spelling; otherwise the canonical
     * fallback is appended so the role list stays consistent with the signer.
     *
     * @param  list<string>  $availableRoles
     * @return array{0: string, 1: list<string>}
     */
    public static function resolveSelfRole(array $availableRoles): array
    {
        $available = array_values($availableRoles);

        foreach ($available as $role) {
            if (in_array(mb_strtolower(trim((string) $role)), self::SELF_ROLE_SYNONYMS, true)) {
                return [(string) $role, $available];
            }
        }

        $available[] = self::SELF_ROLE_FALLBACK;

        return [self::SELF_ROLE_FALLBACK, array_values(array_unique($available))];
    }

    protected $fillable = [
        'contract_id', 'name', 'email', 'normalized_email', 'delivery', 'join_scope_key', 'roles',
        'personal_token', 'status', 'signed_at', 'withdrawal_instruction_delivered_at',
    ];

    protected $casts = [
        'roles' => 'array',
        'signed_at' => 'datetime',
        'withdrawal_instruction_delivered_at' => 'datetime',
    ];

    /**
     * The personal token is the credential for the unauthenticated
     * `POST /api/contracts/sign/{token}` endpoint. Management list/detail
     * serialization must never leak a foreign signer's credential; the join
     * response returns the freshly created signer's token explicitly instead.
     *
     * @var list<string>
     */
    protected $hidden = [
        'personal_token',
    ];

    protected static function booted(): void
    {
        static::creating(function (self $signer): void {
            $signer->prepareIdentityForWrite();
        });

        static::updating(function (self $signer): void {
            $signer->assertIdentityIsImmutable();
        });
    }

    public function contract()
    {
        return $this->belongsTo(Contract::class);
    }

    public function auditLogs()
    {
        return $this->hasMany(ContractAuditLog::class);
    }

    public function identityDocuments()
    {
        return $this->hasMany(ContractIdentityDocument::class, 'contract_signer_id');
    }

    /**
     * Return true only for the identity index owned by V039. Other unique
     * constraints (for example a random personal-token collision) must not be
     * hidden behind a duplicate-email response.
     */
    public static function isIdentityUniqueViolation(Throwable $exception): bool
    {
        $message = strtolower($exception->getMessage());
        $index = strtolower(self::IDENTITY_UNIQUE_INDEX);

        if (str_contains($message, $index)) {
            return true;
        }

        return str_contains($message, 'unique constraint failed')
            && str_contains($message, 'contract_signers.join_scope_key')
            && str_contains($message, 'normalized_email');
    }

    /**
     * The stored delivery channel, or the documented derivation for rows from
     * before V112: an address exists → e-mail, otherwise link only.
     */
    public function effectiveDelivery(): string
    {
        $stored = $this->getAttribute('delivery');

        if ($stored === self::DELIVERY_EMAIL || $stored === self::DELIVERY_LINK) {
            return $stored;
        }

        $email = $this->getAttribute('email');

        return is_string($email) && trim($email) !== '' ? self::DELIVERY_EMAIL : self::DELIVERY_LINK;
    }

    /**
     * True when this party has an address the portal could deliver to.
     */
    public function hasEmailAddress(): bool
    {
        $email = $this->getAttribute('email');

        return is_string($email) && trim($email) !== '';
    }

    /**
     * True when a contract edit discarded this party's signature and the
     * current version still awaits their re-signature. The audit trail is the
     * durable marker: no schema column is needed, and a later `signed` row
     * clears the state.
     */
    public function hasPendingContentResign(): bool
    {
        if ($this->status === 'signed') {
            return false;
        }

        $logs = $this->relationLoaded('auditLogs')
            ? $this->getRelation('auditLogs')
            : $this->auditLogs()
                ->whereIn('action', ['signed', 'resign_deadline_restarted'])
                ->get();

        $lastContentRestart = $logs
            ->where('action', 'resign_deadline_restarted')
            ->filter(static fn (ContractAuditLog $log): bool => ($log->details['reason_code'] ?? null) === 'content_changed')
            ->max('created_at');

        if ($lastContentRestart === null) {
            return false;
        }

        $lastSigned = $logs->where('action', 'signed')->max('created_at');

        return $lastSigned === null
            || Carbon::parse($lastContentRestart)->greaterThanOrEqualTo(Carbon::parse($lastSigned));
    }

    private function prepareIdentityForWrite(): void
    {
        $contractId = $this->getAttribute('contract_id');
        if (! is_string($contractId) || $contractId === '') {
            throw new ContractIdentityException('Der Vertragsscope fehlt.');
        }

        $contract = Contract::query()->find($contractId);
        if (! $contract instanceof Contract) {
            throw new ContractIdentityException('Der Vertragsscope ist ungültig.');
        }

        $email = $this->getAttribute('email');
        $normalizedEmail = is_string($email) && trim($email) !== ''
            ? Contract::normalizeSignerEmail($email)
            : null;
        $scopeKey = Contract::signerJoinScopeKey($contract);

        $providedEmail = $this->getAttribute('normalized_email');
        if ($providedEmail !== null
            && (! is_string($providedEmail)
                || $normalizedEmail === null
                || Contract::normalizeSignerEmail($providedEmail) !== $providedEmail
                || $providedEmail !== $normalizedEmail)) {
            throw new ContractIdentityException('Die normalisierte E-Mail ist ungültig.');
        }

        $providedScope = $this->getAttribute('join_scope_key');
        if ($providedScope !== null
            && (! is_string($providedScope)
                || Contract::validateJoinScopeKey($providedScope) !== $providedScope
                || $providedScope !== $scopeKey)) {
            throw new ContractIdentityException('Der Vertragsscope ist ungültig.');
        }

        $this->setAttribute('normalized_email', $normalizedEmail);
        $this->setAttribute('join_scope_key', $scopeKey);
    }

    private function assertIdentityIsImmutable(): void
    {
        $originalEmail = $this->getRawOriginal('normalized_email');

        if ($this->isDirty('contract_id')) {
            throw new ContractIdentityException('Der Vertragsscope ist unveränderlich.');
        }

        if ($this->isDirty('join_scope_key')) {
            throw new ContractIdentityException('Der Vertragsscope ist unveränderlich.');
        }

        if ($this->isDirty('normalized_email')) {
            throw new ContractIdentityException('Die E-Mail-Identität ist unveränderlich.');
        }

        if ($this->isDirty('email')) {
            $newEmail = $this->getAttribute('email');
            if (! is_string($newEmail)
                || $originalEmail === null
                || Contract::normalizeSignerEmail($newEmail) !== $originalEmail) {
                throw new ContractIdentityException('Die E-Mail-Identität ist unveränderlich.');
            }
        }
    }
}

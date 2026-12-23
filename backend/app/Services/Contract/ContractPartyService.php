<?php

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Staff-side creation of contract parties (signers).
 *
 * Shared by the management endpoints, the contract create path and the
 * one-off backfill command so the role resolution, availability checks and
 * duplicate handling cannot drift apart. No mail is sent from here.
 */
class ContractPartyService
{
    public function __construct(private readonly ContractSignerLinkService $links) {}

    public function link(Contract $contract, ContractSigner $signer): string
    {
        return $this->links->link($contract, $signer);
    }

    /**
     * Add the studio/photographer party for a user. The role is resolved
     * automatically: an existing studio role keeps its spelling, otherwise
     * the canonical "Fotograf" role is appended to the contract.
     *
     * @return array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract}
     */
    public function addStudioSigner(Contract $contract, User $user, bool $lock = true): array
    {
        return $this->addSigner(
            $contract,
            (string) $user->name,
            (string) $user->email,
            null,
            $lock,
            ContractSigner::DELIVERY_LINK,
        );
    }

    /**
     * Create one signer for a contract instance.
     *
     * @param  list<string>|null  $roles  null resolves the studio role
     * @param  string|null  $delivery  stored channel (`email`/`link`); null derives on read
     * @return array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract}
     */
    public function addSigner(
        Contract $contract,
        string $name,
        string $email,
        ?array $roles = null,
        bool $lock = true,
        ?string $delivery = null,
    ): array {
        $name = trim($name);
        $email = trim($email);

        try {
            return DB::transaction(function () use ($contract, $name, $email, $roles, $lock, $delivery): array {
                // Without an explicit lock the caller's instance is reused: it
                // was just created (or is already the locked row), and the
                // caller serializes it afterwards, so a second instance would
                // return stale attributes.
                $locked = $lock
                    ? Contract::query()->whereKey($contract->getKey())->lockForUpdate()->firstOrFail()
                    : $contract;

                $rejection = $this->signerAddRejection($locked);
                if ($rejection !== null) {
                    return $rejection;
                }

                if ($roles === null) {
                    $roles = $this->syncStudioRole($locked);
                }

                if (array_diff($roles, $locked->available_roles ?? []) !== []) {
                    return [
                        'status' => 422,
                        'error' => 'Mindestens eine Rolle ist für diesen Vertrag nicht verfügbar.',
                    ];
                }

                if (count($roles) > 1 && ! $locked->allow_multiple_roles_per_signer) {
                    return [
                        'status' => 422,
                        'error' => 'Mehrere Rollen pro Unterzeichner sind nicht erlaubt',
                    ];
                }

                if ($name === '') {
                    return [
                        'status' => 422,
                        'error' => 'Der Kunde braucht einen Namen, bevor er Unterzeichner werden kann.',
                    ];
                }

                // Narrow pre-check while there is no customer_id on the party
                // (issue #508): a second address-less party with the same name
                // would bypass the identity unique index, whose NULLs never
                // collide. The locked contract serializes concurrent adds.
                if ($email === '' && ContractSigner::query()
                    ->where('contract_id', $locked->getKey())
                    ->whereNull('normalized_email')
                    ->where('name', $name)
                    ->exists()) {
                    return [
                        'status' => 409,
                        'error' => 'Für diesen Namen besteht bereits eine Vertragspartei ohne E-Mail-Adresse.',
                    ];
                }

                $signer = ContractSigner::create([
                    'contract_id' => $locked->getKey(),
                    'name' => $name,
                    'email' => $email === '' ? null : $email,
                    'delivery' => $delivery,
                    'roles' => $roles,
                    'personal_token' => Str::random(64),
                    'status' => 'invited',
                ]);

                return [
                    'status' => 201,
                    'error' => null,
                    'signer' => $signer,
                    'contract' => $locked,
                ];
            }, 3);
        } catch (UniqueConstraintViolationException $exception) {
            if (! ContractSigner::isIdentityUniqueViolation($exception)) {
                throw $exception;
            }

            return ['status' => 409, 'error' => ContractSigner::DUPLICATE_JOIN_ERROR];
        }
    }

    /**
     * Plan the studio role without writing: used by the backfill dry-run.
     *
     * @return array{role: string, available_roles: list<string>, changes_roles: bool}
     */
    public function studioRolePlan(Contract $contract): array
    {
        $current = array_values($contract->available_roles ?? []);
        [$role, $available] = ContractSigner::resolveSelfRole($current);

        return [
            'role' => $role,
            'available_roles' => $available,
            'changes_roles' => $available !== $current,
        ];
    }

    /**
     * An existing party of this contract with the same normalized e-mail.
     */
    public function findExistingSigner(Contract $contract, string $email): ?ContractSigner
    {
        return ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->where('normalized_email', Contract::normalizeSignerEmail($email))
            ->first();
    }

    /**
     * Why a party cannot be added to this contract right now, or null.
     *
     * Shared by the endpoints and the backfill command, so `--dry-run` never
     * predicts a write that the real run would reject.
     *
     * @return array{status: int, error: string}|null
     */
    public function signerAddRejection(Contract $contract): ?array
    {
        if ($contract->type === 'template') {
            return [
                'status' => 422,
                'error' => 'Unterzeichner können nur an Vertragsinstanzen angelegt werden.',
            ];
        }

        if (! in_array($contract->status, ['draft', 'active'], true)) {
            return [
                'status' => 403,
                'error' => 'Unterzeichner können nur an Entwürfen oder aktiven Verträgen angelegt werden.',
            ];
        }

        if ($contract->status === 'active') {
            $availabilityError = $contract->publicAvailabilityError();
            if ($availabilityError !== null || ! $contract->isPubliclyAvailableAtDatabaseTime()) {
                return [
                    'status' => 410,
                    'error' => $availabilityError ?? 'Dieser Vertrag nimmt keine Unterschriften mehr an',
                ];
            }

            $signerCount = $contract->signers()->count();
            $signedCount = $contract->signers()->where('status', 'signed')->count();
            if ($signerCount > 0 && $signedCount === $signerCount) {
                return [
                    'status' => 403,
                    'error' => 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr geändert werden.',
                ];
            }
        }

        // A template instance closes after its first signature, so a second
        // party could never sign; refuse it instead of handing out a dead link.
        if ($contract->template_id !== null && $contract->signers()->exists()) {
            return [
                'status' => 422,
                'error' => 'Für Vorlagen-Instanzen wird nach der ersten Unterschrift geschlossen; weitere Unterzeichner sind nicht möglich.',
            ];
        }

        return null;
    }

    /**
     * @return list<string>
     */
    private function syncStudioRole(Contract $contract): array
    {
        $plan = $this->studioRolePlan($contract);

        if ($plan['changes_roles']) {
            $contract->available_roles = $plan['available_roles'];

            // The role list is party metadata, not signed contract content:
            // roles are validated when a party joins, and appending one is
            // monotonic, so an existing choice stays valid. It therefore does
            // not move `content_version` and does not discard signatures.
            $contract->save();
        }

        return [$plan['role']];
    }
}

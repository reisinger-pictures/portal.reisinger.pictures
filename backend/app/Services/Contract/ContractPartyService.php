<?php

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Staff-side creation of contract parties (signers).
 *
 * Shared by the management endpoints, the contract create path and the
 * one-off backfill command so the fixed party roles, availability checks and
 * duplicate handling cannot drift apart. No mail is sent from here.
 */
class ContractPartyService
{
    public function __construct(
        private readonly ContractSignerLinkService $links,
        private readonly ContractCustomerLinkResolver $customerLinks,
    ) {}

    public function link(Contract $contract, ContractSigner $signer): string
    {
        return $this->links->link($contract, $signer);
    }

    /**
     * Add the studio/photographer party for a user. Since #508 the role is
     * fixed: the creator always signs as "Fotograf" and the party kind marks
     * them as the studio party. Legacy role lists on the contract are untouched.
     *
     * @return array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract}
     */
    public function addStudioSigner(
        Contract $contract,
        User $user,
        bool $lock = true,
        string $delivery = ContractSigner::DELIVERY_EMAIL,
    ): array {
        return $this->addSigner(
            $contract,
            (string) $user->name,
            (string) $user->email,
            $lock,
            $delivery,
            null,
            ContractSigner::PARTY_PHOTOGRAPHER,
        );
    }

    /**
     * Find the photographer party belonging to this user's stored e-mail
     * identity. Signer rows do not store a user foreign key.
     */
    public function findExistingStudioSigner(Contract $contract, User $user): ?ContractSigner
    {
        $signer = ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->where('normalized_email', Contract::normalizeSignerEmail((string) $user->email))
            ->first();

        return $signer?->partyKind() === ContractSigner::PARTY_PHOTOGRAPHER ? $signer : null;
    }

    /**
     * Create one signer for a contract instance.
     *
     * The party roles are fixed (#508): the portal assigns them; callers cannot
     * pass a role list.
     *
     * @param  string|null  $delivery  stored channel (`email`/`link`); null derives on read
     * @param  string|null  $customerId  CRM customer behind this party, when it was created from one
     * @param  string  $partyKind  `photographer` for the studio party, otherwise `customer`
     * @return array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract}
     */
    public function addSigner(
        Contract $contract,
        string $name,
        string $email,
        bool $lock = true,
        ?string $delivery = null,
        ?string $customerId = null,
        string $partyKind = ContractSigner::PARTY_CUSTOMER,
    ): array {
        $name = trim($name);
        $email = trim($email);

        try {
            return DB::transaction(function () use ($contract, $name, $email, $lock, $delivery, $customerId, $partyKind): array {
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

                if ($name === '') {
                    return [
                        'status' => 422,
                        'error' => 'Der Kunde braucht einen Namen, bevor er Unterzeichner werden kann.',
                    ];
                }

                // Narrow pre-check for address-less parties: the identity
                // unique index never collides on NULL e-mails, so a second
                // party with the same name would otherwise bypass it. The
                // locked contract serializes concurrent adds.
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

                $customer = $customerId === null
                    ? null
                    : Customer::query()->find($customerId);
                $sameBrandCustomer = $this->customerLinks->customerForContract($locked, $customer);
                $partyFields = $sameBrandCustomer === null
                    ? []
                    : $this->customerLinks->signerFieldsFromCustomer($sameBrandCustomer);

                $signer = ContractSigner::create([
                    'contract_id' => $locked->getKey(),
                    'name' => $name,
                    'email' => $email === '' ? null : $email,
                    'delivery' => $delivery,
                    // Fixed party roles (#508): the portal assigns them, the
                    // legacy `$roles` input is never persisted.
                    'roles' => [$partyKind === ContractSigner::PARTY_PHOTOGRAPHER
                        ? ContractSigner::SELF_ROLE_FALLBACK
                        : ContractSigner::CUSTOMER_ROLE],
                    'party_kind' => $partyKind,
                    'customer_id' => $customerId,
                    'personal_token' => Str::random(64),
                    'status' => 'invited',
                    ...$partyFields,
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

            // Finality needs a customer party: the creator's publish signature
            // alone must not block inviting the customer (#509).
            if ($contract->isFullySigned()) {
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
}

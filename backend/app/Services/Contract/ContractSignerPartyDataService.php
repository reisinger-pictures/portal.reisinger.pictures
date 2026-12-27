<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;

/**
 * Captures/adopts customer party details through the personal signing token.
 */
final class ContractSignerPartyDataService
{
    /** @var list<string> */
    public const FIELDS = ['company', 'street', 'zip', 'city', 'country', 'uid'];

    public function __construct(private readonly ContractCustomerLinkResolver $customerLinks) {}

    /**
     * @return array{party_data: array{company: ?string, street: ?string, zip: ?string, city: ?string, country: ?string, uid: ?string}, existing_customer_match: bool}
     */
    public function payload(Contract $contract, ContractSigner $signer): array
    {
        return [
            'party_data' => $this->partyData($signer),
            'existing_customer_match' => $this->matchingCustomer($contract, $signer) !== null,
        ];
    }

    /**
     * @return array{company: ?string, street: ?string, zip: ?string, city: ?string, country: ?string, uid: ?string}
     */
    public function partyData(ContractSigner $signer): array
    {
        $data = [];
        foreach (self::FIELDS as $field) {
            $value = $signer->getAttribute($field);
            $data[$field] = is_string($value) && trim($value) !== '' ? $value : null;
        }

        return $data;
    }

    public function matchingCustomer(Contract $contract, ContractSigner $signer): ?Customer
    {
        if (! $signer->isCustomerParty()
            || $signer->customer_id !== null
            || $signer->email === null
            || trim($signer->email) === ''
            || $this->hasStoredAddress($signer)) {
            return null;
        }

        $brand = BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentIdOrNull();
        $email = EmailNormalizer::normalize($signer->email);
        if ($brand === null || $email === '') {
            return null;
        }

        $customer = Customer::query()
            ->where('brand', $brand)
            ->where('email', $email)
            ->orderBy('id')
            ->first();

        return $this->customerLinks->customerForContract($contract, $customer);
    }

    /**
     * @param  array<string, mixed>  $data
     */
    public function store(Contract $contract, ContractSigner $signer, array $data, bool $adoptExisting): bool
    {
        if ($adoptExisting) {
            $customer = $this->matchingCustomer($contract, $signer);
            if ($customer === null) {
                return false;
            }

            $values = $this->customerLinks->signerFieldsFromCustomer($customer);
            if ($signer->customer_id === null) {
                $values['customer_id'] = $customer->getKey();
            }
        } else {
            $values = [];
            foreach (self::FIELDS as $field) {
                // Preserve fields omitted from the manual payload; only a
                // field present in $data (even as null/empty) overwrites it.
                if (! array_key_exists($field, $data)) {
                    continue;
                }
                $value = $data[$field];
                $values[$field] = is_string($value) && trim($value) !== '' ? trim($value) : null;
            }
        }

        $signer->forceFill($values)->save();

        return true;
    }

    private function hasStoredAddress(ContractSigner $signer): bool
    {
        foreach (self::FIELDS as $field) {
            $value = $signer->getAttribute($field);
            if (is_string($value) && trim($value) !== '') {
                return true;
            }
        }

        return false;
    }
}

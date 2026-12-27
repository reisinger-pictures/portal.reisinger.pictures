<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Support\BrandRegistry;

/**
 * Resolves a contract party's CRM link with a same-brand defence-in-depth
 * check. Callers must not use a stale or cross-brand customer link.
 */
final class ContractCustomerLinkResolver
{
    public function customerForContract(Contract $contract, ?Customer $customer): ?Customer
    {
        if (! $customer instanceof Customer) {
            return null;
        }

        $contractBrand = BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentIdOrNull();

        return $contractBrand !== null && BrandRegistry::normalizeId($customer->brand) === $contractBrand
            ? $customer
            : null;
    }

    public function linkedCustomerOfBrand(Contract $contract, ContractSigner $signer): ?Customer
    {
        return $this->customerForContract($contract, $signer->customer);
    }

    /**
     * @return array{company: ?string, street: ?string, zip: ?string, city: ?string, country: ?string, uid: ?string}
     */
    public function signerFieldsFromCustomer(Customer $customer): array
    {
        return [
            'company' => $customer->company,
            'street' => $customer->street,
            'zip' => $customer->zip,
            'city' => $customer->city,
            'country' => $customer->country,
            'uid' => $customer->uid,
        ];
    }
}

<?php

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Support\BrandRegistry;

/**
 * Builds the personal signing link for one contract signer.
 *
 * The personal token is a bearer credential. Callers may return the link to an
 * authorized human, but it must never be written to logs, audit rows or list
 * payloads.
 */
class ContractSignerLinkService
{
    public function link(Contract $contract, ContractSigner $signer): string
    {
        $frontendUrl = BrandRegistry::frontendUrl(BrandRegistry::resolveFromContract($contract));

        return rtrim($frontendUrl, '/').'/contracts/sign/'.rawurlencode((string) $signer->personal_token);
    }
}

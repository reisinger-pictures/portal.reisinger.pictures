<?php

namespace Tests\Unit\Models;

use App\Models\ContractSigner;
use PHPUnit\Framework\TestCase;

/**
 * Party kind of a contract signer (#508).
 *
 * New rows store `party_kind` explicitly. Rows from before V113 have none, so
 * the accessor derives the kind from their unchanged legacy role list.
 */
class ContractSignerPartyKindTest extends TestCase
{
    public function test_a_stored_party_kind_wins_over_legacy_roles(): void
    {
        $signer = new ContractSigner([
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => ['Fotografin'],
        ]);

        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->partyKind());
        $this->assertTrue($signer->isCustomerParty());
        $this->assertFalse($signer->isCreatorParty());
    }

    public function test_legacy_studio_role_is_derived_as_the_creator_party(): void
    {
        foreach (['Fotograf', 'fotografin', 'Photographer', ' Studio '] as $role) {
            $signer = new ContractSigner(['roles' => [$role, 'Model']]);

            $this->assertTrue($signer->isCreatorParty(), "role: {$role}");
            $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->partyKind());
        }
    }

    public function test_legacy_non_studio_roles_are_derived_as_a_customer_party(): void
    {
        foreach ([['Model'], ['Kunde'], [], null] as $roles) {
            $signer = new ContractSigner(['roles' => $roles]);

            $this->assertTrue($signer->isCustomerParty());
            $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->partyKind());
        }
    }

    public function test_the_studio_party_role_is_fixed(): void
    {
        $this->assertSame('Fotograf', ContractSigner::resolveSelfRole());
    }
}

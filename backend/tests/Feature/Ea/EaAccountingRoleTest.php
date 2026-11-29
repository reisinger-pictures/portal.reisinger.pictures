<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;

/** Issue #11: the `accounting` role grants EAR access; `super_admin` has it implicitly. */
class EaAccountingRoleTest extends EaBookkeepingTestCase
{
    public function test_accounting_role_can_use_the_bookkeeping_api(): void
    {
        $token = $this->tokenFor(UserRole::ACCOUNTING->value);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference')
            ->assertOk();
    }

    public function test_accounting_role_cannot_use_other_management_areas(): void
    {
        $token = $this->tokenFor(UserRole::ACCOUNTING->value);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/roles')
            ->assertForbidden();
    }

    public function test_accounting_role_cannot_change_ear_settings(): void
    {
        // Settings updates stay super_admin-only; accounting is read/write on
        // bookkeeping data, not on the configuration.
        $token = $this->tokenFor(UserRole::ACCOUNTING->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings', [])
            ->assertForbidden();
    }

    /**
     * #168: `PUT /ea/kinds` ist wie die Einstellungen super_admin-exklusiv. Die
     * UI sperrt das Formular; der Endpunkt bleibt die Durchsetzung.
     */
    public function test_accounting_role_cannot_change_the_ear_kinds(): void
    {
        $token = $this->tokenFor(UserRole::ACCOUNTING->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [])
            ->assertForbidden();
    }

    public function test_super_admin_has_accounting_capability_implicitly(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference')
            ->assertOk();
    }
}

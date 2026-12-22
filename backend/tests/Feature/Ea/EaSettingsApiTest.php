<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;

/**
 * EAR · GET/PUT /settings — Brand-scoped Einstellungen und der SV-Modus
 * (EUE-004 … EUE-009, EUE-108).
 */
class EaSettingsApiTest extends EaBookkeepingTestCase
{
    public function test_settings_require_authentication(): void
    {
        $this->getJson('/api/management/ea/settings')->assertUnauthorized();
    }

    public function test_jungunternehmer_mode_is_reachable_and_marks_the_kv_rate_as_hidden(): void
    {
        // EUE-108: die Konstante war toter Code, weil die Validierung den Modus
        // nicht akzeptierte. Jungunternehmer zahlen den Mindest-KV weiter.
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings', [
                'default_business_share' => 100,
                'sv_mode' => 'jungunternehmer',
                'kleinunternehmer' => false,
            ])
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/settings')
            ->assertOk()
            ->assertJsonPath('sv_mode', 'jungunternehmer')
            ->assertJsonPath('kv_rate_hidden', true);
    }

    /**
     * Every validated field of PUT /settings has a rejection case, and a
     * rejected request writes nothing: validation runs before the resolver.
     */
    public function test_update_rejects_every_invalid_field_with_422_and_writes_nothing(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);
        $valid = [
            'default_business_share' => 50,
            'sv_mode' => 'gsvg',
            'kleinunternehmer' => false,
        ];

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings', $valid)
            ->assertOk();

        $cases = [
            'share missing' => [[], 'default_business_share'],
            'share not an integer' => [['default_business_share' => 'abc'], 'default_business_share'],
            'share below zero' => [['default_business_share' => -5], 'default_business_share'],
            'share above hundred' => [['default_business_share' => 105], 'default_business_share'],
            'share not a multiple of five' => [['default_business_share' => 7], 'default_business_share'],
            'sv mode missing' => [['sv_mode' => null], 'sv_mode'],
            'sv mode outside the enum' => [['sv_mode' => 'unknown-mode'], 'sv_mode'],
            'kleinunternehmer missing' => [[], 'kleinunternehmer'],
            'kleinunternehmer not a boolean' => [['kleinunternehmer' => 'ja'], 'kleinunternehmer'],
        ];

        foreach ($cases as $label => [$override, $field]) {
            $payload = array_merge($valid, $override);
            if ($override === []) {
                // "missing" is only meaningful for the field the case names.
                unset($payload[$field]);
            }

            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/settings', $payload)
                ->assertUnprocessable()
                ->assertJsonValidationErrors($field);
        }

        // None of the rejected payloads may have overwritten the stored state.
        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/settings')
            ->assertOk()
            ->assertJsonPath('default_business_share', 50)
            ->assertJsonPath('sv_mode', 'gsvg')
            ->assertJsonPath('kleinunternehmer', false);
    }

    public function test_update_accepts_the_share_boundaries_and_every_sv_mode(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        foreach ([0, 100] as $share) {
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/settings', [
                    'default_business_share' => $share,
                    'sv_mode' => 'gsvg',
                    'kleinunternehmer' => false,
                ])
                ->assertOk();
        }

        foreach (['gsvg', 'ns_gsvg', 'fsvg', 'uv_only', 'jungunternehmer'] as $mode) {
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/settings', [
                    'default_business_share' => 100,
                    'sv_mode' => $mode,
                    'kleinunternehmer' => true,
                ])
                ->assertOk();

            $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/settings')
                ->assertJsonPath('sv_mode', $mode)
                ->assertJsonPath('kleinunternehmer', true);
        }
    }
}

<?php

declare(strict_types=1);

namespace Tests\Unit\Auth;

use App\Enums\Brand;
use App\Exceptions\OidcException;
use App\Services\Auth\OidcService;
use App\Support\BrandRegistry;
use Tests\TestCase;

/**
 * Direct unit coverage for the OIDC client's local logic (issues #478/#479):
 * the transaction half of the login (single use, state and brand binding,
 * PKCE challenge), configuration gating, and the token checks that run
 * before any IdP request. The full signed flow stays in OidcAuthTest.
 */
final class OidcServiceTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        config()->set([
            'services.oidc.enabled' => true,
            'services.oidc.issuer' => 'https://idp.test/application/o/portal/',
            'services.oidc.client_id' => 'portal-client',
            'services.oidc.client_secret' => 'test-client-secret',
            'services.oidc.redirect_uri' => 'https://portal.test/api/auth/oidc/callback',
            'brands.rp.features.sso_oidc' => true,
        ]);
        BrandRegistry::set(null);
        BrandRegistry::clearCache();
    }

    private function service(): OidcService
    {
        return new OidcService;
    }

    private function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    public function test_a_transaction_carries_state_nonce_and_the_pkce_challenge_of_the_stored_verifier(): void
    {
        $flow = $this->service()->beginTransaction();

        $this->assertNotEmpty($flow['transaction_id']);
        $this->assertNotEmpty($flow['state']);
        $this->assertNotEmpty($flow['nonce']);
        $this->assertNotSame($flow['state'], $flow['nonce']);

        $entry = $this->service()->pullTransaction($flow['transaction_id'], $flow['state']);

        $this->assertNotNull($entry);
        $this->assertSame($flow['state'], $entry['state']);
        $this->assertSame($flow['nonce'], $entry['nonce']);
        $this->assertSame(
            $this->base64UrlEncode(hash('sha256', $entry['verifier'], true)),
            $flow['code_challenge'],
            'the challenge must be S256 of the stored verifier',
        );
    }

    public function test_a_transaction_is_consumed_exactly_once(): void
    {
        $flow = $this->service()->beginTransaction();

        $this->assertNotNull($this->service()->pullTransaction($flow['transaction_id'], $flow['state']));
        $this->assertNull($this->service()->pullTransaction($flow['transaction_id'], $flow['state']));
    }

    public function test_a_wrong_state_is_rejected(): void
    {
        $flow = $this->service()->beginTransaction();

        $this->assertNull($this->service()->pullTransaction($flow['transaction_id'], 'not-the-state'));
    }

    public function test_a_transaction_is_bound_to_the_brand_it_was_started_in(): void
    {
        $flow = $this->service()->beginTransaction();

        BrandRegistry::set(Brand::B2B);

        $this->assertNull($this->service()->pullTransaction($flow['transaction_id'], $flow['state']));
    }

    public function test_missing_transaction_inputs_are_rejected(): void
    {
        $this->assertNull($this->service()->pullTransaction('', 'state'));
        $this->assertNull($this->service()->pullTransaction('transaction', ''));
        $this->assertNull($this->service()->pullTransaction('unknown', 'state'));
    }

    public function test_the_issuer_is_normalized_and_configuration_requires_all_four_values(): void
    {
        $service = $this->service();

        $this->assertSame('https://idp.test/application/o/portal', $service->issuer());
        $this->assertSame('portal-client', $service->clientId());
        $this->assertSame('https://portal.test/api/auth/oidc/callback', $service->redirectUri());
        $this->assertTrue($service->configured());

        foreach (['issuer', 'client_id', 'client_secret', 'redirect_uri'] as $key) {
            $saved = config('services.oidc.'.$key);
            config()->set('services.oidc.'.$key, '');
            $this->assertFalse($service->configured(), "configured() must be false without oidc.{$key}");
            config()->set('services.oidc.'.$key, $saved);
        }
    }

    public function test_enabled_requires_the_master_switch_and_the_brand_feature(): void
    {
        $this->assertTrue($this->service()->enabled());

        config()->set('services.oidc.enabled', false);
        $this->assertFalse($this->service()->enabled());

        config()->set('services.oidc.enabled', true);
        config()->set('brands.rp.features.sso_oidc', false);
        BrandRegistry::clearCache();
        $this->assertFalse($this->service()->enabled());
    }

    public function test_validate_id_token_rejects_a_value_that_is_not_a_compact_jws(): void
    {
        try {
            $this->service()->validateIdToken('opaque-token', 'nonce');
            $this->fail('a non-JWS id_token must be rejected');
        } catch (OidcException $exception) {
            $this->assertSame(OidcException::INVALID_TOKEN, $exception->reason());
        }
    }

    public function test_validate_id_token_rejects_an_unsigned_algorithm_before_any_request(): void
    {
        // alg "none" must never be negotiated down to; the check runs before
        // the JWKS lookup, so no IdP is needed here.
        $token = $this->base64UrlEncode('{"alg":"none","typ":"JWT"}')
            .'.'.$this->base64UrlEncode('{"sub":"u1"}')
            .'.';

        try {
            $this->service()->validateIdToken($token, 'nonce');
            $this->fail('alg none must be rejected');
        } catch (OidcException $exception) {
            $this->assertSame(OidcException::INVALID_TOKEN, $exception->reason());
        }
    }

    public function test_validate_id_token_rejects_a_non_json_payload(): void
    {
        $token = $this->base64UrlEncode('{"alg":"RS256"}')
            .'.'.$this->base64UrlEncode('not-json')
            .'.signature';

        try {
            $this->service()->validateIdToken($token, 'nonce');
            $this->fail('a non-JSON payload must be rejected');
        } catch (OidcException $exception) {
            $this->assertSame(OidcException::INVALID_TOKEN, $exception->reason());
        }
    }
}

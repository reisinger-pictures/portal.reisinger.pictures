<?php

namespace Tests\Feature;

use App\Models\FtpPasswordReset;
use App\Services\FtpCredentialService;
use Illuminate\Support\Facades\Http;

/**
 * `POST /api/management/ftp/reset-password` (P1-M33).
 *
 * Die service-level Garantien (Quote, Audit-Zeile, Show-once) deckt
 * `FtpPasswordResetTest` ab; das gemeinsame HTTP-Gerüst mit
 * `change-password` liegt in {@see FtpCredentialEndpointTestCase}. Hier bleibt,
 * was nur den Reset betrifft: die Caller-IP im Trail und die Tatsache, dass ein
 * widerrufenes Konto sich nicht über den Reset neu provisioniert.
 */
class FtpPasswordResetEndpointTest extends FtpCredentialEndpointTestCase
{
    protected function endpointPath(): string
    {
        return '/api/management/ftp/reset-password';
    }

    protected function requestPayload(array $overrides = []): array
    {
        return $overrides;
    }

    public function test_the_endpoint_records_the_caller_ip_in_the_audit_trail(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $this->callAs($user)->assertOk();

        $row = FtpPasswordReset::query()->sole();

        $this->assertSame($user->id, $row->user_id);
        $this->assertTrue($row->success);
        $this->assertNotNull($row->ip, 'An HTTP-triggered reset always has a request address.');
    }

    public function test_a_revoked_photographer_cannot_reprovision_through_password_reset(): void
    {
        Http::fake();
        $user = $this->photographer();
        $user->forceFill([
            'ftp_account_status' => FtpCredentialService::STATUS_REVOKED,
            'ftp_revoked_at' => now(),
        ])->save();

        $response = $this->callAs($user);

        $response->assertStatus(409)
            ->assertJsonMissingPath('password')
            ->assertJsonMissingPath('password_notice');
        Http::assertNothingSent();
        $this->assertDatabaseHas('users', [
            'id' => $user->id,
            'ftp_account_status' => FtpCredentialService::STATUS_REVOKED,
        ]);
        $this->assertFalse(FtpPasswordReset::query()->sole()->success);
    }
}

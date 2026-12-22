<?php

declare(strict_types=1);

namespace Tests\Feature\Privacy;

use App\Models\ContractAuditLog;
use App\Models\McpTokenReveal;
use App\Models\McpToolCall;
use App\Models\Order;
use App\Models\User;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Contract coverage for `privacy:anonymize-ips` (owner decision for #472):
 * contract/MCP/FTP password-reset audit IPs and a token's `last_used_ip` are nulled after
 * 90 days, order IPs after 365 days. Rows inside the window keep their IP,
 * and a second run anonymises nothing (idempotent).
 */
final class AnonymizeExpiredIpAddressesTest extends TestCase
{
    use RefreshDatabase;

    private function agedOrder(int $daysAgo, string $ip = '198.51.100.10'): Order
    {
        $order = Order::factory()->create(['ip_address' => $ip]);
        DB::table('orders')->where('id', $order->id)->update(['created_at' => now()->subDays($daysAgo)]);

        return $order;
    }

    private function agedContractAuditLog(int $daysAgo, string $ip = '198.51.100.20'): ContractAuditLog
    {
        $log = ContractAuditLog::factory()->create(['ip_address' => $ip]);
        DB::table('contract_audit_logs')->where('id', $log->id)->update(['created_at' => now()->subDays($daysAgo)]);

        return $log;
    }

    private function agedMcpToolCall(User $user, int $daysAgo, string $ip = '198.51.100.30'): McpToolCall
    {
        return McpToolCall::query()->create([
            'token_id' => null,
            'user_id' => $user->id,
            'brand' => null,
            'tool' => 'contract.get',
            'permission' => 'contract.read',
            'status' => McpToolCall::STATUS_OK,
            'ip_address' => $ip,
            'user_agent' => 'privacy-test',
            'created_at' => now()->subDays($daysAgo),
        ]);
    }

    private function agedMcpTokenReveal(User $user, int $daysAgo, string $ip = '198.51.100.40'): McpTokenReveal
    {
        return McpTokenReveal::query()->create([
            'token_id' => null,
            'user_id' => $user->id,
            'ip_address' => $ip,
            'created_at' => now()->subDays($daysAgo),
        ]);
    }

    private function agedFtpPasswordReset(User $user, int $daysAgo, string $ip = '198.51.100.70'): int
    {
        return (int) DB::table('ftp_password_resets')->insertGetId([
            'user_id' => $user->id,
            'ip' => $ip,
            'success' => true,
            'reset_at' => now()->subDays($daysAgo),
        ]);
    }

    private function agedMcpToken(User $user, ?int $daysAgo, string $ip = '198.51.100.50'): string
    {
        $id = (string) Str::uuid();

        DB::table('mcp_access_tokens')->insert([
            'id' => $id,
            'user_id' => $user->id,
            'brand' => null,
            'name' => 'privacy-test-token',
            'token_hash' => hash('sha256', $id),
            'secret_encrypted' => null,
            'scopes' => json_encode(['search.read'], JSON_THROW_ON_ERROR),
            'expires_at' => null,
            'last_used_at' => $daysAgo === null ? null : now()->subDays($daysAgo),
            'revoked_at' => null,
            'usage_count' => 1,
            'last_tool' => 'contract.get',
            'last_used_ip' => $ip,
            'allowed_ip_ranges' => null,
            'created_at' => now()->subDays($daysAgo ?? 1),
            'updated_at' => now()->subDays($daysAgo ?? 1),
        ]);

        return $id;
    }

    public function test_audit_ips_older_than_90_days_and_order_ips_older_than_365_days_are_nulled(): void
    {
        $user = User::factory()->create();

        $oldContractLog = $this->agedContractAuditLog(91);
        $freshContractLog = $this->agedContractAuditLog(89, '198.51.100.21');
        $oldCall = $this->agedMcpToolCall($user, 91);
        $freshCall = $this->agedMcpToolCall($user, 89, '198.51.100.31');
        $oldReveal = $this->agedMcpTokenReveal($user, 91);
        $freshReveal = $this->agedMcpTokenReveal($user, 89, '198.51.100.41');
        $oldTokenId = $this->agedMcpToken($user, 91);
        $freshTokenId = $this->agedMcpToken($user, 89, '198.51.100.51');
        $oldFtpResetId = $this->agedFtpPasswordReset($user, 91);
        $freshFtpResetId = $this->agedFtpPasswordReset($user, 89, '198.51.100.71');
        $oldOrder = $this->agedOrder(366);
        $freshOrder = $this->agedOrder(364, '198.51.100.11');

        $this->artisan('privacy:anonymize-ips')
            ->expectsOutputToContain('contract_audit_logs.ip_address: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('mcp_tool_calls.ip_address: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('mcp_token_reveals.ip_address: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('mcp_access_tokens.last_used_ip: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('ftp_password_resets.ip: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('orders.ip_address: 1 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('IP-Anonymisierung abgeschlossen. 6 IP-Adresse(n) anonymisiert.')
            ->assertSuccessful();

        // Past the cutoff: nulled, but the audited rows/orders themselves stay.
        $this->assertNull($oldContractLog->fresh()->ip_address);
        $this->assertNull($oldCall->fresh()->ip_address);
        $this->assertNull($oldReveal->fresh()->ip_address);
        $this->assertNull(DB::table('mcp_access_tokens')->where('id', $oldTokenId)->value('last_used_ip'));
        $this->assertNull(DB::table('ftp_password_resets')->where('id', $oldFtpResetId)->value('ip'));
        $this->assertNull($oldOrder->fresh()->ip_address);

        // Inside the window: untouched.
        $this->assertSame('198.51.100.21', $freshContractLog->fresh()->ip_address);
        $this->assertSame('198.51.100.31', $freshCall->fresh()->ip_address);
        $this->assertSame('198.51.100.41', $freshReveal->fresh()->ip_address);
        $this->assertSame('198.51.100.51', DB::table('mcp_access_tokens')->where('id', $freshTokenId)->value('last_used_ip'));
        $this->assertSame('198.51.100.71', DB::table('ftp_password_resets')->where('id', $freshFtpResetId)->value('ip'));
        $this->assertSame('198.51.100.11', $freshOrder->fresh()->ip_address);
    }

    /**
     * The cutoff is exclusive: a row exactly N days old is not yet "older
     * than N days" and stays, one second past it is anonymised. 89/91 alone
     * cannot tell `<` from `<=` or a cutoff of 89.
     */
    public function test_the_exact_retention_boundary_day_is_kept_and_one_second_older_is_anonymised(): void
    {
        $this->travelTo(Carbon::parse('2026-06-15 12:00:00'));

        $exactly90 = $this->agedContractAuditLog(90, '198.51.100.81');
        $justPast90 = $this->agedContractAuditLog(90, '198.51.100.82');
        DB::table('contract_audit_logs')->where('id', $justPast90->id)
            ->update(['created_at' => now()->subDays(90)->subSecond()]);

        $exactly365 = $this->agedOrder(365, '198.51.100.83');
        $justPast365 = $this->agedOrder(365, '198.51.100.84');
        DB::table('orders')->where('id', $justPast365->id)
            ->update(['created_at' => now()->subDays(365)->subSecond()]);

        $this->artisan('privacy:anonymize-ips')->assertSuccessful();

        $this->assertSame('198.51.100.81', $exactly90->fresh()->ip_address,
            'exactly 90 days is not yet past the 90-day audit retention');
        $this->assertNull($justPast90->fresh()->ip_address);
        $this->assertSame('198.51.100.83', $exactly365->fresh()->ip_address,
            'exactly 365 days is not yet past the 365-day order retention');
        $this->assertNull($justPast365->fresh()->ip_address);
    }

    public function test_second_run_anonymises_nothing(): void
    {
        $user = User::factory()->create();
        $oldCall = $this->agedMcpToolCall($user, 91);
        $oldOrder = $this->agedOrder(366);

        $this->artisan('privacy:anonymize-ips')->assertSuccessful();
        $this->assertNull($oldCall->fresh()->ip_address);
        $this->assertNull($oldOrder->fresh()->ip_address);

        $this->artisan('privacy:anonymize-ips')
            ->expectsOutputToContain('mcp_tool_calls.ip_address: 0 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('orders.ip_address: 0 IP-Adresse(n) anonymisiert')
            ->expectsOutputToContain('IP-Anonymisierung abgeschlossen. 0 IP-Adresse(n) anonymisiert.')
            ->assertSuccessful();

        $this->assertNull($oldCall->fresh()->ip_address);
        $this->assertNull($oldOrder->fresh()->ip_address);
    }

    public function test_a_token_without_last_used_at_is_left_untouched(): void
    {
        // `last_used_ip` is only ever written together with `last_used_at`
        // (McpAccessTokenService::recordUse); a row without that timestamp
        // has no age to judge by the 90-day rule, so it stays as it is.
        $user = User::factory()->create();
        $tokenId = $this->agedMcpToken($user, null, '198.51.100.60');

        $this->artisan('privacy:anonymize-ips')->assertSuccessful();

        $this->assertSame('198.51.100.60', DB::table('mcp_access_tokens')->where('id', $tokenId)->value('last_used_ip'));
    }

    public function test_the_command_is_scheduled_daily_with_single_server_guards(): void
    {
        $events = collect(app(Schedule::class)->events())
            ->filter(fn ($event): bool => str_contains((string) $event->command, 'privacy:anonymize-ips'));

        $this->assertCount(1, $events);
        $event = $events->first();
        $this->assertSame('15 3 * * *', $event->expression);
        $this->assertTrue($event->withoutOverlapping);
        $this->assertTrue($event->onOneServer);
    }
}

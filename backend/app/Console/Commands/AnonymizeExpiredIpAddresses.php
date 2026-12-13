<?php

declare(strict_types=1);

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Throwable;

/**
 * Anonymises stored IP addresses once their retention period has elapsed
 * (owner decision for #472): after 90 days in the contract, MCP and FTP
 * password-reset audit logs, after 365 days on orders. Anonymisation
 * means nulling the column; the audited row itself is kept.
 *
 * `mcp_access_tokens.last_used_ip` is operational "last used" data, not an
 * audit row: `recordUse()` always writes it together with `last_used_at`,
 * so it follows the same 90-day rule keyed on `last_used_at`. A token whose
 * `last_used_at` is null carries no age to judge by and is left untouched.
 *
 * Idempotent by construction: only non-null IP columns older than the
 * cutoff are updated, so a second run in a row anonymises nothing. The
 * update goes through the query builder on purpose — model events must not
 * fire for a bulk privacy purge (no observers, no `updated_at` bump).
 */
class AnonymizeExpiredIpAddresses extends Command
{
    protected $signature = 'privacy:anonymize-ips';

    protected $description = 'Anonymisiert abgelaufene IP-Adressen in Auftrags- und Prüfprotokollen (90 Tage Audit/MCP/FTP, 365 Tage Bestellungen).';

    public const AUDIT_RETENTION_DAYS = 90;

    public const ORDER_RETENTION_DAYS = 365;

    private const CHUNK_SIZE = 500;

    private const MAX_FAILURE_DETAILS = 20;

    private int $failedCount = 0;

    /** @var array<int, array{table: string, reason: string, exception?: string, message?: string}> */
    private array $failureDetails = [];

    public function handle(): int
    {
        $this->failedCount = 0;
        $this->failureDetails = [];

        $auditCutoff = now()->subDays(self::AUDIT_RETENTION_DAYS);
        $orderCutoff = now()->subDays(self::ORDER_RETENTION_DAYS);

        /** @var array<int, array{table: string, column: string, date_column: string, cutoff: Carbon, days: int}> $targets */
        $targets = [
            ['table' => 'contract_audit_logs', 'column' => 'ip_address', 'date_column' => 'created_at', 'cutoff' => $auditCutoff, 'days' => self::AUDIT_RETENTION_DAYS],
            ['table' => 'mcp_tool_calls', 'column' => 'ip_address', 'date_column' => 'created_at', 'cutoff' => $auditCutoff, 'days' => self::AUDIT_RETENTION_DAYS],
            ['table' => 'mcp_token_reveals', 'column' => 'ip_address', 'date_column' => 'created_at', 'cutoff' => $auditCutoff, 'days' => self::AUDIT_RETENTION_DAYS],
            ['table' => 'mcp_access_tokens', 'column' => 'last_used_ip', 'date_column' => 'last_used_at', 'cutoff' => $auditCutoff, 'days' => self::AUDIT_RETENTION_DAYS],
            ['table' => 'ftp_password_resets', 'column' => 'ip', 'date_column' => 'reset_at', 'cutoff' => $auditCutoff, 'days' => self::AUDIT_RETENTION_DAYS],
            ['table' => 'orders', 'column' => 'ip_address', 'date_column' => 'created_at', 'cutoff' => $orderCutoff, 'days' => self::ORDER_RETENTION_DAYS],
        ];

        $counts = [];
        $total = 0;

        foreach ($targets as $target) {
            $count = $this->anonymizeTarget($target);
            $counts[$target['table']] = $count;
            $total += $count;

            $this->info(sprintf(
                '%s.%s: %d IP-Adresse(n) anonymisiert (älter als %d Tage, Stichtag %s).',
                $target['table'],
                $target['column'],
                $count,
                $target['days'],
                $target['cutoff']->toDateTimeString(),
            ));
        }

        if ($this->failedCount > 0) {
            $failureDetails = array_slice($this->failureDetails, 0, self::MAX_FAILURE_DETAILS);
            Log::error('privacy.anonymize_ips.failures', [
                'anonymized_counts' => $counts,
                'failed_count' => $this->failedCount,
                'failures' => $failureDetails,
                'failures_omitted' => $this->failedCount - count($failureDetails),
            ]);

            foreach ($failureDetails as $detail) {
                $this->error(sprintf(
                    '  %s: %s%s',
                    $detail['table'],
                    $detail['reason'],
                    isset($detail['exception']) ? sprintf(' (%s: %s)', $detail['exception'], $detail['message'] ?? '') : '',
                ));
            }

            $this->error(sprintf(
                'FAILURE: %d Tabelle(n) konnten nicht anonymisiert werden; Retry beim nächsten Lauf.',
                $this->failedCount,
            ));

            return self::FAILURE;
        }

        $this->info(sprintf('IP-Anonymisierung abgeschlossen. %d IP-Adresse(n) anonymisiert.', $total));
        Log::info('privacy.anonymize_ips.completed', [
            'anonymized_counts' => $counts,
            'anonymized_total' => $total,
            'audit_cutoff' => $auditCutoff->toDateTimeString(),
            'order_cutoff' => $orderCutoff->toDateTimeString(),
        ]);

        return self::SUCCESS;
    }

    /**
     * Nulls one IP column in chunks. Each chunk selects the ids of the rows
     * still carrying an IP past the cutoff and nulls exactly those rows, so
     * the loop always makes progress and never revisits anonymised rows.
     *
     * @param  array{table: string, column: string, date_column: string, cutoff: Carbon, days: int}  $target
     */
    private function anonymizeTarget(array $target): int
    {
        $table = $target['table'];
        $column = $target['column'];
        $dateColumn = $target['date_column'];

        if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column) || ! Schema::hasColumn($table, $dateColumn)) {
            $this->recordFailure($table, 'schema_missing');

            return 0;
        }

        $anonymized = 0;

        try {
            while (true) {
                $ids = DB::table($table)
                    ->whereNotNull($column)
                    ->where($dateColumn, '<', $target['cutoff'])
                    ->limit(self::CHUNK_SIZE)
                    ->pluck('id');

                if ($ids->isEmpty()) {
                    break;
                }

                $updated = DB::table($table)
                    ->whereIn('id', $ids)
                    ->whereNotNull($column)
                    ->update([$column => null]);

                if ($updated === 0) {
                    // No progress is possible; fail this target instead of
                    // looping forever. The next scheduled run retries.
                    $this->recordFailure($table, 'update_returned_zero');

                    break;
                }

                $anonymized += $updated;
            }
        } catch (Throwable $exception) {
            $this->recordFailure($table, 'update_threw', $exception);
        }

        return $anonymized;
    }

    private function recordFailure(string $table, string $reason, ?Throwable $exception = null): void
    {
        $this->failedCount++;

        if (count($this->failureDetails) >= self::MAX_FAILURE_DETAILS) {
            return;
        }

        $detail = ['table' => $table, 'reason' => $reason];

        if ($exception !== null) {
            $detail['exception'] = $exception::class;
            $detail['message'] = mb_substr($exception->getMessage(), 0, 300);
        }

        $this->failureDetails[] = $detail;
    }
}

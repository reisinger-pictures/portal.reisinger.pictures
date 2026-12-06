<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Support\BrandRegistry;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * V093 (D-135): der einmalige Backfill schließt nur Monate mit einer
 * brand- und monatsgebundenen signierten Monats-PDF. Andere Brands, andere
 * Monate, die gesonderte Berichtigung und unsignierte Fassungen schließen
 * nichts; bereits geschlossene Monate behalten Zeitpunkt und Note.
 */
class EaMonthCloseMigrationTest extends EaBookkeepingTestCase
{
    public function test_v093_closes_only_months_with_a_qualifying_signed_pdf(): void
    {
        $migration = require database_path('migrations/V093__close_months_with_signed_pdf.php');

        $brand = BrandRegistry::currentId();
        $march = $this->report($brand, 2026, 3, ['note' => 'Notiz März']);
        $april = $this->report($brand, 2026, 4);
        $legacyDecember = $this->report($brand, 2025, 12);
        $alreadyClosed = $this->report($brand, 2026, 2, [
            'status' => 'closed',
            'closed_at' => '2026-02-09 10:11:12',
            'note' => 'Bestehender Abschluss',
        ]);

        // Zwei qualifizierte Fassungen für März: die neueste bestimmt closed_at.
        $this->document($brand, 2026, 3, 'Monatsbericht-2026-03.pdf', '2026-03-05 07:08:09');
        $this->document($brand, 2026, 3, 'Monatsbericht-2026-03.pdf', '2026-03-06 07:08:09');
        // Altname mit fehlendem signed_at: der Migrationszeitpunkt gilt.
        $this->document($brand, 2025, 12, 'Berichtigung-monthly-2025-12.pdf', null);

        // Keine Abschlussnachweise für April: unsigniert, fremder Brand,
        // Dateiname eines anderen Monats, gesonderte Berichtigung.
        $this->document($brand, 2026, 4, 'Monatsbericht-2026-04.pdf', '2026-04-05 07:08:09', false);
        $this->document(self::OTHER_BRAND, 2026, 4, 'Monatsbericht-2026-04.pdf', '2026-04-05 07:08:09');
        $this->document($brand, 2026, 3, 'Monatsbericht-2026-04.pdf', '2026-04-05 07:08:09');
        $this->document($brand, 2026, 4, 'Berichtigung-2026-04.pdf', '2026-04-05 07:08:09');

        // Ein schon geschlossener Monat behält seinen eigenen Abschlusszeitpunkt.
        $this->document($brand, 2026, 2, 'Monatsbericht-2026-02.pdf', '2026-02-10 00:00:00');

        $before = now()->subSecond();
        $migration->up();
        $after = now()->addSecond();

        $this->assertSame('closed', $this->reportRow($march)->status);
        $this->assertSame(
            '2026-03-06 07:08:09',
            Carbon::parse($this->reportRow($march)->closed_at)->toDateTimeString(),
        );
        $this->assertSame('Notiz März', $this->reportRow($march)->note);

        $this->assertSame('closed', $this->reportRow($legacyDecember)->status);
        $this->assertTrue(
            Carbon::parse($this->reportRow($legacyDecember)->closed_at)->between($before, $after),
            'A signed PDF without signed_at must fall back to the migration time.',
        );

        $this->assertSame('open', $this->reportRow($april)->status);
        $this->assertNull($this->reportRow($april)->closed_at);

        $this->assertSame('2026-02-09 10:11:12', Carbon::parse($this->reportRow($alreadyClosed)->closed_at)->toDateTimeString());
        $this->assertSame('Bestehender Abschluss', $this->reportRow($alreadyClosed)->note);

        $this->assertSame(3, (int) DB::table('ea_monthly_reports')->where('status', 'closed')->count());
    }

    public function test_v093_replay_is_a_no_op(): void
    {
        $migration = require database_path('migrations/V093__close_months_with_signed_pdf.php');

        $brand = BrandRegistry::currentId();
        $reportId = $this->report($brand, 2026, 7);
        $this->document($brand, 2026, 7, 'Monatsbericht-2026-07.pdf', '2026-07-08 09:10:11');

        $migration->up();
        $first = $this->reportRow($reportId);

        $migration->up();
        $second = $this->reportRow($reportId);

        $this->assertSame($first->status, $second->status);
        $this->assertSame((string) $first->closed_at, (string) $second->closed_at);
        $this->assertSame('closed', $second->status);
        $this->assertSame('2026-07-08 09:10:11', Carbon::parse($second->closed_at)->toDateTimeString());
        $this->assertSame(1, (int) DB::table('ea_monthly_reports')->count());
    }

    /**
     * @param  array<string, mixed>  $attributes
     */
    private function report(string $brand, int $year, int $month, array $attributes = []): int
    {
        return (int) DB::table('ea_monthly_reports')->insertGetId(array_merge([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'status' => 'open',
            'note' => null,
            'closed_at' => null,
            'created_at' => '2026-01-01 00:00:00',
            'updated_at' => '2026-01-01 00:00:00',
        ], $attributes));
    }

    private function document(string $brand, int $year, int $month, string $name, ?string $signedAt, bool $signed = true): int
    {
        return (int) DB::table('ea_documents')->insertGetId([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'receipt_no' => null,
            'original_name' => $name,
            'storage_path' => 'ea/'.$name,
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', $brand.$year.$month.$name),
            'status' => 'uploaded',
            'signed_storage_path' => $signed ? 'ea/signed/'.$name : null,
            'signed_at' => $signedAt,
            'created_at' => '2026-01-01 00:00:00',
            'updated_at' => '2026-01-01 00:00:00',
        ]);
    }

    private function reportRow(int $id): object
    {
        $row = DB::table('ea_monthly_reports')->where('id', $id)->first();
        $this->assertNotNull($row, 'The report row is missing.');

        return $row;
    }
}

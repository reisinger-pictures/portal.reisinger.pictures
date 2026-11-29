<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;

/**
 * V079 (#119/D-116): der Backfill bildet den alten Tag auf den Monatstag ab,
 * klemmt ungültige Tage auf die Monatslänge und lässt bereits gesetzte
 * Zeitstempel unberührt. Ein zweiter Lauf ist ein No-op.
 */
class EaHourMigrationTest extends EaBookkeepingTestCase
{
    public function test_the_backfill_clamps_to_the_month_length_and_is_idempotent(): void
    {
        $migration = require database_path('migrations/V079__add_started_at_to_ea_hours.php');

        $february = $this->insertLegacyHour(month: 2, day: 31);
        $may = $this->insertLegacyHour(month: 5, day: 5);
        $explicit = $this->insertLegacyHour(month: 3, day: 9, startedAt: '2026-03-09 09:15:00');

        $migration->up();

        $this->assertSame(
            '2026-02-28 00:00:00',
            (string) DB::table('ea_hours')->where('id', $february)->value('started_at'),
        );
        $this->assertSame(
            '2026-05-05 00:00:00',
            (string) DB::table('ea_hours')->where('id', $may)->value('started_at'),
        );
        $this->assertSame(
            '2026-03-09 09:15:00',
            (string) DB::table('ea_hours')->where('id', $explicit)->value('started_at'),
        );

        // Idempotent: a second run does not move a timestamp again.
        $migration->up();

        $this->assertSame(
            '2026-02-28 00:00:00',
            (string) DB::table('ea_hours')->where('id', $february)->value('started_at'),
        );
        $this->assertSame(
            '2026-05-05 00:00:00',
            (string) DB::table('ea_hours')->where('id', $may)->value('started_at'),
        );
        $this->assertSame(
            '2026-03-09 09:15:00',
            (string) DB::table('ea_hours')->where('id', $explicit)->value('started_at'),
        );
    }

    private function insertLegacyHour(int $month, int $day, ?string $startedAt = null): int
    {
        return (int) DB::table('ea_hours')->insertGetId([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => $day,
            'started_at' => $startedAt,
            'minutes' => 60,
            'project' => null,
            'description' => null,
            'created_at' => '2026-11-29 00:00:00',
            'updated_at' => '2026-11-29 00:00:00',
        ]);
    }
}

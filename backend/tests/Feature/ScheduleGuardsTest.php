<?php

namespace Tests\Feature;

use Illuminate\Console\Scheduling\Schedule;
use Tests\TestCase;

/**
 * Regression: scheduled commands had neither withoutOverlapping() nor
 * onOneServer(), so multiple container instances could run the same
 * destructive cleanup/billing task concurrently.
 */
class ScheduleGuardsTest extends TestCase
{
    public function test_all_scheduled_commands_use_overlap_and_multi_server_guards(): void
    {
        $events = app(Schedule::class)->events();

        $this->assertNotEmpty($events);

        foreach ($events as $event) {
            $label = $event->command ?? $event->description ?? 'unknown';

            $this->assertTrue(
                $event->withoutOverlapping,
                "Scheduled event is missing withoutOverlapping(): {$label}"
            );

            $this->assertTrue(
                $event->onOneServer,
                "Scheduled event is missing onOneServer(): {$label}"
            );
        }
    }

    public function test_sanctum_prune_expired_is_scheduled_daily_with_guards(): void
    {
        $event = collect(app(Schedule::class)->events())
            ->first(fn ($candidate): bool => str_contains((string) $candidate->command, 'sanctum:prune-expired'));

        $this->assertNotNull($event, 'sanctum:prune-expired must be scheduled');
        $this->assertSame('45 3 * * *', $event->expression);
        $this->assertTrue($event->withoutOverlapping);
        $this->assertTrue($event->onOneServer);
    }

    public function test_expired_database_cache_rows_are_pruned_every_minute_with_guards(): void
    {
        $event = collect(app(Schedule::class)->events())
            ->first(fn ($candidate): bool => str_contains((string) $candidate->command, 'app:prune-expired-cache-rows'));

        $this->assertNotNull($event, 'Expired database cache rows must be pruned.');
        $this->assertSame('* * * * *', $event->expression);
        $this->assertTrue($event->withoutOverlapping);
        $this->assertSame(2, $event->expiresAt);
        $this->assertTrue($event->onOneServer);
    }
}

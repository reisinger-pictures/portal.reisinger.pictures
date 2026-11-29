<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaHour;
use App\Models\EaProject;
use App\Support\BrandRegistry;

/**
 * D-116 (#119): Stunden erfassen Datum und Uhrzeit. `year`, `month`, `day`
 * und die Sortierung leitet der Server aus dem Zeitstempel ab; der Client
 * sendet weder Tag noch Monat.
 */
class EaHourApiTest extends EaBookkeepingTestCase
{
    public function test_hours_require_authentication(): void
    {
        $this->getJson('/api/management/ea/hours')->assertUnauthorized();
        $this->postJson('/api/management/ea/hours', [])->assertUnauthorized();
    }

    public function test_hours_accept_date_time_and_total_minutes(): void
    {
        $token = $this->tokenFor();
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Shooting']);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-05', 'time' => '09:15', 'minutes' => 90, 'project' => 'Shooting',
        ])->assertCreated()
            ->assertJsonPath('hour.minutes', 90)
            ->assertJsonPath('hour.project', 'Shooting')
            ->assertJsonPath('hour.date', '2026-05-05')
            ->assertJsonPath('hour.time', '09:15')
            ->assertJsonPath('hour.year', 2026)
            ->assertJsonPath('hour.month', 5)
            ->assertJsonPath('hour.day', 5);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-06', 'time' => '18:00', 'minutes' => 30,
        ])->assertCreated();

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/hours?year=2026&month=5');

        $response->assertOk();
        $response->assertJsonCount(2, 'hours');
        $response->assertJsonPath('total_minutes', 120);
    }

    public function test_hours_derive_year_month_day_and_sort_by_timestamp(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-20', 'time' => '17:30', 'minutes' => 30,
        ])->assertCreated();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-05', 'time' => '08:00', 'minutes' => 60,
        ])->assertCreated();

        $hours = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/hours?year=2026&month=5')
            ->assertOk()
            ->json('hours');

        // Der Zeitstempel, nicht die Einfügereihenfolge oder ein Tag, sortiert.
        $this->assertSame(['2026-05-05', '2026-05-20'], array_column($hours, 'date'));
        $this->assertSame(['08:00', '17:30'], array_column($hours, 'time'));

        $stored = EaHour::forCurrentBrand()->orderBy('started_at')->firstOrFail();
        $this->assertSame('2026-05-05 08:00:00', $stored->started_at?->toDateTimeString());
        $this->assertSame(2026, (int) $stored->year);
        $this->assertSame(5, (int) $stored->month);
        $this->assertSame(5, (int) $stored->day);
    }

    public function test_hours_require_date_and_time(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['minutes' => 30])
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['date', 'time'])
            ->assertJsonPath('errors.date.0', 'Bitte das Datum der Leistung angeben.')
            ->assertJsonPath('errors.time.0', 'Bitte die Uhrzeit der Leistung angeben.');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '05.05.2026', 'time' => '9 Uhr', 'minutes' => 30])
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['date', 'time'])
            ->assertJsonCount(1, 'errors.date')
            ->assertJsonPath('errors.date.0', 'Bitte das Datum als JJJJ-MM-TT angeben.')
            ->assertJsonCount(1, 'errors.time');

        // F2 (#119): `bail` keeps the raw Carbon message out of the response;
        // an unparsable date yields exactly the German format hint.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => 'abc', 'time' => '09:00', 'minutes' => 30])
            ->assertUnprocessable()
            ->assertJsonCount(1, 'errors.date')
            ->assertJsonPath('errors.date.0', 'Bitte das Datum als JJJJ-MM-TT angeben.');

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_hours_reject_zero_minutes_an_impossible_date_and_a_rule_only_year(): void
    {
        $token = $this->tokenFor();
        $base = ['date' => '2026-05-05', 'time' => '09:00'];

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', array_merge($base, ['minutes' => 0]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('minutes');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '2026-02-30', 'time' => '09:00', 'minutes' => 30])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('date')
            ->assertJsonCount(1, 'errors.date');

        // 2024/2025 sind reine Regeljahre und kein Buchungsjahr.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '2025-05-05', 'time' => '09:00', 'minutes' => 30])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('date');

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_an_unknown_project_is_rejected_and_nothing_is_booked(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-07', 'time' => '10:00', 'minutes' => 60, 'project' => 'Erfindungen',
        ])->assertUnprocessable()
            ->assertJsonValidationErrors('project')
            ->assertJsonPath('errors.project.0', 'Das Projekt ist im Katalog nicht definiert.');

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_a_project_of_another_brand_is_not_bookable(): void
    {
        $token = $this->tokenFor();
        EaProject::create(['brand' => self::OTHER_BRAND, 'name' => 'Fremdprojekt']);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-07', 'time' => '10:00', 'minutes' => 60, 'project' => 'Fremdprojekt',
        ])->assertUnprocessable()->assertJsonValidationErrors('project');

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_an_empty_project_remains_bookable(): void
    {
        $token = $this->tokenFor();

        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'date' => '2026-05-07', 'time' => '10:00', 'minutes' => 45, 'project' => '',
        ])->assertCreated()->json('hour');

        $this->assertNull($created['project']);
        $this->assertDatabaseCount('ea_hours', 1);
    }
}

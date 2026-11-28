<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaProject;
use App\Support\BrandRegistry;

class EaHourApiTest extends EaBookkeepingTestCase
{
    public function test_hours_require_authentication(): void
    {
        $this->getJson('/api/management/ea/hours')->assertUnauthorized();
        $this->postJson('/api/management/ea/hours', [])->assertUnauthorized();
    }

    public function test_hours_accept_positive_minutes_and_total_minutes(): void
    {
        $token = $this->tokenFor();
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Shooting']);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'year' => 2026, 'month' => 5, 'day' => 5, 'minutes' => 90, 'project' => 'Shooting',
        ])->assertCreated()->assertJsonPath('hour.minutes', 90)->assertJsonPath('hour.project', 'Shooting');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'year' => 2026, 'month' => 5, 'day' => 6, 'minutes' => 30,
        ])->assertCreated();

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/hours?year=2026&month=5');

        $response->assertOk();
        $response->assertJsonCount(2, 'hours');
        $response->assertJsonPath('total_minutes', 120);
    }

    public function test_hours_reject_zero_minutes_and_foreign_year(): void
    {
        $token = $this->tokenFor();
        $base = ['year' => 2026, 'month' => 5, 'day' => 5];

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', array_merge($base, ['minutes' => 0]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('minutes');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', array_merge($base, ['minutes' => 30, 'year' => 2025]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', array_merge($base, ['minutes' => 30, 'day' => 32]))
            ->assertUnprocessable();

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_an_unknown_project_is_rejected_and_nothing_is_booked(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'year' => 2026, 'month' => 5, 'day' => 7, 'minutes' => 60, 'project' => 'Erfindungen',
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
            'year' => 2026, 'month' => 5, 'day' => 7, 'minutes' => 60, 'project' => 'Fremdprojekt',
        ])->assertUnprocessable()->assertJsonValidationErrors('project');

        $this->assertDatabaseCount('ea_hours', 0);
    }

    public function test_an_empty_project_remains_bookable(): void
    {
        $token = $this->tokenFor();

        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/hours', [
            'year' => 2026, 'month' => 5, 'day' => 7, 'minutes' => 45, 'project' => '',
        ])->assertCreated()->json('hour');

        $this->assertNull($created['project']);
        $this->assertDatabaseCount('ea_hours', 1);
    }
}

<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\ProjectAnalytics;
use App\Models\EaProject;
use App\Support\BrandRegistry;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use RuntimeException;

/** EUE-026 / RT-10 (#146): der Projektstamm ist pro Brand case-insensitive eindeutig (V072/V077). */
class EaProjectUniquenessTest extends EaBookkeepingTestCase
{
    public function test_a_project_name_is_unique_per_brand(): void
    {
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Objektiv 35mm']);

        $this->expectException(QueryException::class);
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Objektiv 35mm']);
    }

    public function test_the_same_name_is_allowed_in_another_brand(): void
    {
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Objektiv 35mm']);
        EaProject::create(['brand' => self::OTHER_BRAND, 'name' => 'Objektiv 35mm']);

        $this->assertSame(2, EaProject::query()->where('name', 'Objektiv 35mm')->count());
    }

    public function test_projects_are_year_crossing_not_year_scoped(): void
    {
        $project = EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Objektiv 35mm']);

        $this->assertDatabaseCount('ea_projects', 1);
        $this->assertSame('Objektiv 35mm', $project->name);
        $this->assertFalse(Schema::hasColumn('ea_projects', 'year'));
    }

    /** RT-10: `Alpha` und `alpha` sind im selben Brand ein Duplikat. */
    public function test_a_case_variant_of_a_project_name_is_rejected_in_the_same_brand(): void
    {
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Alpha']);

        $this->expectException(QueryException::class);
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'alpha']);
    }

    /** RT-10: der Index trimmed wie ProjectAnalytics::key(), auch am rechten Rand. */
    public function test_a_trailing_space_variant_of_a_project_name_is_rejected_in_the_same_brand(): void
    {
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Alpha']);

        $this->expectException(QueryException::class);
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'alpha ']);
    }

    /** RT-10: die Brand-Isolation gilt auch für die case-folded Eindeutigkeit. */
    public function test_a_case_variant_of_a_project_name_is_allowed_in_another_brand(): void
    {
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Alpha']);
        EaProject::create(['brand' => self::OTHER_BRAND, 'name' => 'alpha']);

        $this->assertSame(2, EaProject::query()->whereIn('name', ['Alpha', 'alpha'])->count());
    }

    /** RT-10: die Auswertung aggregiert case-folded Namen zu einer Zeile. */
    public function test_analytics_groups_case_variants_into_one_project_row(): void
    {
        $data = ProjectAnalytics::build(2026, [
            ['month' => 1, 'direction' => 'income', 'project' => 'Alpha', 'business_amount_cents' => 10000, 'e1a_code' => '9040'],
            ['month' => 1, 'direction' => 'income', 'project' => 'alpha', 'business_amount_cents' => 5000, 'e1a_code' => '9040'],
        ], [], 0, true);

        $this->assertCount(1, $data['projects']);
        $this->assertSame('Alpha', $data['projects'][0]['project']);
        $this->assertSame(15000, $data['projects'][0]['totals']['income_cents']);
        $this->assertTrue($data['match']);
    }

    /** RT-10: V077 bricht bei bestehenden case-folded Duplikaten fail-closed ab. */
    public function test_migration_preflight_refuses_existing_case_folded_duplicates(): void
    {
        // Simuliert den Zustand vor V077: der neue Index wird vorübergehend
        // entfernt, damit die beiden Zeilen überhaupt nebeneinander stehen.
        DB::statement('DROP INDEX IF EXISTS ea_projects_brand_name_lower_unique');

        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Alpha']);
        EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'alpha']);

        $migration = require database_path('migrations/V077__ea_project_name_case_insensitive_unique.php');

        $this->expectException(RuntimeException::class);
        $this->expectExceptionMessage('FATAL V077');

        $migration->up();
    }
}

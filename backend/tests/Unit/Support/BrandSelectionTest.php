<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Enums\Brand;
use App\Support\BrandSelection;
use Tests\TestCase;

/**
 * A `--brand=` option must resolve to a real brand or refuse the id:
 * `BrandRegistry::current()` silently falls back to B2B for an unknown id, so
 * accepting one would report B2B values under the requested label.
 */
final class BrandSelectionTest extends TestCase
{
    public function test_an_empty_id_keeps_the_current_context(): void
    {
        $this->assertNull(BrandSelection::resolve(null));
        $this->assertNull(BrandSelection::resolve(''));
        $this->assertNull(BrandSelection::resolve('   '));
    }

    public function test_a_known_id_resolves_to_its_brand(): void
    {
        $this->assertSame(Brand::B2B, BrandSelection::resolve('rp'));
        $this->assertSame(Brand::B2B, BrandSelection::resolve(' rp '));
    }

    public function test_an_unknown_id_is_refused_instead_of_falling_back(): void
    {
        $this->assertNull(BrandSelection::resolve('unknown'));
        $this->assertNull(BrandSelection::resolve('unknown-brand'));
    }

    public function test_known_lists_every_selectable_id(): void
    {
        $expected = array_map(static fn (Brand $brand): string => $brand->value, Brand::cases());

        $this->assertSame($expected, BrandSelection::known());
        $this->assertContains('rp', BrandSelection::known());
    }
}

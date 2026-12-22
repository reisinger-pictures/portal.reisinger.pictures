<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Support\DirectGalleryGrant;
use Tests\TestCase;

/**
 * D-43: a direct gallery assignment may only carry delivery galleries. A
 * selection gallery is a private rating surface reached through an invite; a
 * write that accepted it would produce a grant the reader voids.
 */
final class DirectGalleryGrantTest extends TestCase
{
    public function test_only_a_delivery_gallery_may_be_directly_assigned(): void
    {
        $this->assertTrue(DirectGalleryGrant::allowsType('delivery'));
        $this->assertFalse(DirectGalleryGrant::allowsType('selection'));
    }

    public function test_a_missing_type_is_refused_fail_closed(): void
    {
        $this->assertFalse(DirectGalleryGrant::allowsType(null));
        $this->assertFalse(DirectGalleryGrant::allowsType(''));
        $this->assertFalse(DirectGalleryGrant::allowsType('Delivery'));
    }

    public function test_the_contract_constants_stay_the_single_source(): void
    {
        $this->assertSame('delivery', DirectGalleryGrant::ALLOWED_TYPE);
        $this->assertSame(
            'Es dürfen nur Liefergalerien direkt zugewiesen werden.',
            DirectGalleryGrant::REJECTION_MESSAGE,
        );
    }
}

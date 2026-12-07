<?php

declare(strict_types=1);

namespace Tests\Feature\SoftDelete;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\ActionDraft;
use App\Models\Coupon;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\GalleryGroup;
use App\Models\LightroomCatalog;
use App\Models\Product;
use App\Models\TextSnippet;
use App\Models\WorkflowItem;

/**
 * The existing delete endpoints now close rows for normal queries instead of
 * destroying them, and the Papierkorb restore puts them back with a clean
 * audit state. Every first-wave domain is covered through its real endpoint.
 */
final class SoftDeleteLifecycleTest extends SoftDeleteTestCase
{
    public function test_workflow_project_delete_and_restore(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $this->admin->getKey(),
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
        ]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/workflow/projects/'.$item->getKey())
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertTrashed('workflow_items', $item->getKey(), $this->admin);
        $this->assertNull(WorkflowItem::query()->find($item->getKey()));
        $this->assertNotNull(WorkflowItem::withTrashed()->find($item->getKey()));

        $this->restore('workflow_project', $item->getKey())
            ->assertOk()
            ->assertJsonPath('restored', true);

        $this->assertRestored('workflow_items', $item->getKey());
        $this->assertNotNull(WorkflowItem::query()->find($item->getKey()));
    }

    public function test_workflow_photo_job_delete_and_restore(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $this->admin->getKey(),
            'project_status' => null,
            'photo_status' => PhotoJobStatus::NICHT_IMPORTIERT->value,
        ]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/workflow/photo-jobs/'.$item->getKey())
            ->assertOk();

        $this->assertTrashed('workflow_items', $item->getKey(), $this->admin);
        $this->assertNull(WorkflowItem::query()->find($item->getKey()));
        $this->assertNotNull(WorkflowItem::withTrashed()->find($item->getKey()));

        $this->restore('workflow_photo_job', $item->getKey())->assertOk();
        $this->assertRestored('workflow_items', $item->getKey());
        $this->assertNotNull(WorkflowItem::query()->find($item->getKey()));
    }

    public function test_action_draft_delete_and_restore(): void
    {
        $draft = ActionDraft::create([
            'brand' => Brand::B2B,
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'A-1'],
            'summary' => 'Angebot · A-1',
            'status' => ActionDraft::STATUS_DRAFT,
            'created_by' => (string) $this->admin->getKey(),
        ]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/action-drafts/'.$draft->getKey())
            ->assertOk();

        $this->assertTrashed('action_drafts', $draft->getKey(), $this->admin);
        $this->assertNull(ActionDraft::query()->find($draft->getKey()));
        $this->assertNotNull(ActionDraft::withTrashed()->find($draft->getKey()));

        $this->restore('action_draft', $draft->getKey())->assertOk();
        $this->assertRestored('action_drafts', $draft->getKey());
        $this->assertNotNull(ActionDraft::query()->find($draft->getKey()));
    }

    public function test_ea_invoice_preparation_delete_and_restore(): void
    {
        $preparation = EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-9001',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
        ]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/ea/invoice-preparations/'.$preparation->getKey())
            ->assertOk();

        $this->assertTrashed('ea_invoice_preparations', $preparation->getKey(), $this->admin);
        $this->assertNull(EaInvoicePreparation::query()->find($preparation->getKey()));
        $this->assertNotNull(EaInvoicePreparation::withTrashed()->find($preparation->getKey()));

        $this->restore('ea_invoice_preparation', $preparation->getKey())->assertOk();
        $this->assertRestored('ea_invoice_preparations', $preparation->getKey());
        $this->assertNotNull(EaInvoicePreparation::query()->find($preparation->getKey()));
    }

    public function test_ea_entry_delete_and_restore(): void
    {
        $entry = EaEntry::create([
            'brand' => 'rp',
            'year' => 2026,
            'month' => 5,
            'day' => 19,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'B-2026-9001',
        ]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/ea/entries/'.$entry->getKey())
            ->assertOk();

        $this->assertTrashed('ea_entries', $entry->getKey(), $this->admin);
        $this->assertNull(EaEntry::query()->find($entry->getKey()));
        $this->assertNotNull(EaEntry::withTrashed()->find($entry->getKey()));

        $this->restore('ea_entry', $entry->getKey())->assertOk();
        $this->assertRestored('ea_entries', $entry->getKey());
        $this->assertNotNull(EaEntry::query()->find($entry->getKey()));
    }

    public function test_gallery_group_delete_and_restore(): void
    {
        $group = GalleryGroup::factory()->create(['brand' => Brand::B2B]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/gallery-groups/'.$group->getKey())
            ->assertOk();

        $this->assertTrashed('gallery_groups', $group->getKey(), $this->admin);
        $this->assertNull(GalleryGroup::query()->find($group->getKey()));
        $this->assertNotNull(GalleryGroup::withTrashed()->find($group->getKey()));

        $this->restore('gallery_group', $group->getKey())->assertOk();
        $this->assertRestored('gallery_groups', $group->getKey());
        $this->assertNotNull(GalleryGroup::query()->find($group->getKey()));
    }

    public function test_product_delete_and_restore(): void
    {
        $product = Product::factory()->create(['brand' => Brand::B2B]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/products/'.$product->getKey())
            ->assertOk();

        $this->assertTrashed('products', $product->getKey(), $this->admin);
        $this->assertNull(Product::query()->find($product->getKey()));
        $this->assertNotNull(Product::withTrashed()->find($product->getKey()));

        $this->restore('product', $product->getKey())->assertOk();
        $this->assertRestored('products', $product->getKey());
        $this->assertNotNull(Product::query()->find($product->getKey()));
    }

    public function test_text_snippet_delete_and_restore(): void
    {
        $snippet = TextSnippet::factory()->create(['brand' => Brand::B2B]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/text-snippets/'.$snippet->getKey())
            ->assertOk();

        $this->assertTrashed('text_snippets', $snippet->getKey(), $this->admin);
        $this->assertNull(TextSnippet::query()->find($snippet->getKey()));
        $this->assertNotNull(TextSnippet::withTrashed()->find($snippet->getKey()));

        $this->restore('text_snippet', $snippet->getKey())->assertOk();
        $this->assertRestored('text_snippets', $snippet->getKey());
        $this->assertNotNull(TextSnippet::query()->find($snippet->getKey()));
    }

    public function test_coupon_delete_and_restore(): void
    {
        $coupon = Coupon::factory()->create(['brand' => Brand::B2B, 'code' => 'SOFT-DEL-1']);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/coupons/'.$coupon->getKey())
            ->assertOk();

        $this->assertTrashed('coupons', $coupon->getKey(), $this->admin);
        $this->assertNull(Coupon::query()->find($coupon->getKey()));
        $this->assertNotNull(Coupon::withTrashed()->find($coupon->getKey()));

        $this->restore('coupon', $coupon->getKey())->assertOk();
        $this->assertRestored('coupons', $coupon->getKey());
        $this->assertNotNull(Coupon::query()->find($coupon->getKey()));
    }

    public function test_lightroom_catalog_delete_and_restore(): void
    {
        $catalog = LightroomCatalog::factory()->create(['user_id' => $this->admin->getKey()]);

        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/lightroom-catalogs/'.$catalog->getKey())
            ->assertOk();

        $this->assertTrashed('lightroom_catalogs', $catalog->getKey(), $this->admin);
        $this->assertNull(LightroomCatalog::query()->find($catalog->getKey()));
        $this->assertNotNull(LightroomCatalog::withTrashed()->find($catalog->getKey()));

        $this->restore('lightroom_catalog', $catalog->getKey())->assertOk();
        $this->assertRestored('lightroom_catalogs', $catalog->getKey());
        $this->assertNotNull(LightroomCatalog::query()->find($catalog->getKey()));
    }
}

<?php

declare(strict_types=1);

namespace Tests\Feature\SoftDelete;

use App\Enums\Brand;
use App\Enums\ProjectStatus;
use App\Models\ActionDraft;
use App\Models\Coupon;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\EaMonthlyReport;
use App\Models\GalleryGroup;
use App\Models\Product;
use App\Models\WorkflowItem;
use Illuminate\Support\Facades\DB;

/**
 * Papierkorb contract: brand/role scoping and the invariants that are
 * re-checked at restore time. A rejected restore leaves the row trashed.
 */
final class TrashApiTest extends SoftDeleteTestCase
{
    public function test_index_lists_only_current_brand_trashed_items(): void
    {
        $own = Product::factory()->create(['brand' => Brand::B2B, 'name' => 'Eigen']);
        $other = Product::factory()->create(['brand' => 'srp', 'name' => 'Fremd']);
        $own->deleteBy($this->admin);
        $other->deleteBy($this->admin);

        $response = $this->actingAs($this->admin, 'api')
            ->getJson('/api/management/trash?domain=product')
            ->assertOk()
            ->assertJsonCount(1, 'items');

        foreach (['id', 'label', 'deleted_at', 'deleted_by', 'deleted_by_label', 'domain'] as $key) {
            $this->assertArrayHasKey($key, (array) $response->json('items.0'));
        }
        $response->assertJsonPath('items.0.id', $own->getKey())
            ->assertJsonPath('items.0.label', 'Eigen')
            ->assertJsonPath('items.0.domain', 'product')
            ->assertJsonPath('items.0.deleted_by', (string) $this->admin->getKey())
            ->assertJsonPath('items.0.deleted_by_label', (string) $this->admin->name);
        $this->assertNotNull($response->json('items.0.deleted_at'));
    }

    public function test_unknown_domain_is_404(): void
    {
        $this->actingAs($this->admin, 'api')
            ->getJson('/api/management/trash?domain=unknown')
            ->assertNotFound();
        $this->restore('unknown', 'x')->assertNotFound();
    }

    public function test_restore_is_denied_for_a_non_management_role(): void
    {
        $product = Product::factory()->create(['brand' => Brand::B2B]);
        $product->deleteBy($this->admin);

        $this->actingAs($this->photographer, 'api')
            ->getJson('/api/management/trash?domain=product')
            ->assertForbidden();
        $this->restore('product', $product->getKey(), $this->photographer)->assertForbidden();

        $this->assertTrashed('products', $product->getKey(), $this->admin);
    }

    public function test_restore_of_a_foreign_brand_row_is_404(): void
    {
        $foreign = Product::factory()->create(['brand' => 'srp']);
        $foreign->deleteBy($this->admin);

        $this->restore('product', $foreign->getKey())->assertNotFound();
        $this->assertTrashed('products', $foreign->getKey(), $this->admin);
    }

    public function test_executed_action_draft_cannot_be_restored(): void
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
        DB::table('action_drafts')->where('id', $draft->getKey())
            ->update(['status' => ActionDraft::STATUS_SENT, 'sent_at' => now()]);

        $this->restore('action_draft', $draft->getKey())->assertStatus(409);
        $this->assertTrashed('action_drafts', $draft->getKey(), $this->admin);
    }

    public function test_paid_invoice_preparation_cannot_be_restored(): void
    {
        $preparation = EaInvoicePreparation::create([
            'brand' => 'rp', 'invoice_number' => 'R-2026-9002',
            'year' => 2026, 'month' => 6, 'day' => 4, 'amount_cents' => 5000,
        ]);
        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/ea/invoice-preparations/'.$preparation->getKey())
            ->assertOk();
        DB::table('ea_invoice_preparations')->where('id', $preparation->getKey())
            ->update(['paid_at' => '2026-06-04 00:00:00']);

        $this->restore('ea_invoice_preparation', $preparation->getKey())->assertStatus(409);
        $this->assertTrashed('ea_invoice_preparations', $preparation->getKey(), $this->admin);
    }

    public function test_closed_ea_month_blocks_restore(): void
    {
        $entry = EaEntry::create([
            'brand' => 'rp', 'year' => 2026, 'month' => 7, 'day' => 4,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Abo', 'business_share' => 100,
            'amount_cents' => 1000, 'business_amount_cents' => 1000,
            'receipt_no' => 'B-2026-9002',
        ]);
        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/ea/entries/'.$entry->getKey())
            ->assertOk();
        EaMonthlyReport::create([
            'brand' => 'rp', 'year' => 2026, 'month' => 7, 'status' => 'closed',
        ]);

        $this->restore('ea_entry', $entry->getKey())->assertStatus(409);
        $this->assertTrashed('ea_entries', $entry->getKey(), $this->admin);
    }

    public function test_used_coupon_cannot_be_restored(): void
    {
        $coupon = Coupon::factory()->create(['brand' => Brand::B2B, 'code' => 'USED-9001']);
        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/coupons/'.$coupon->getKey())
            ->assertOk();
        DB::table('coupons')->where('id', $coupon->getKey())->update(['used_count' => 1]);

        $this->restore('coupon', $coupon->getKey())->assertStatus(409);
        $this->assertTrashed('coupons', $coupon->getKey(), $this->admin);
    }

    public function test_gallery_group_parent_cycle_blocks_restore(): void
    {
        $parent = GalleryGroup::factory()->create(['brand' => Brand::B2B, 'name' => 'Parent']);
        $child = GalleryGroup::factory()->create([
            'brand' => Brand::B2B, 'name' => 'Child', 'parent_id' => $parent->getKey(),
        ]);
        // Deleting a group detaches its children (`deleteGroup()`), so the
        // cycle has to be built from the *trashed* group's side: soft-delete
        // the child, then point its parent at the trashed child. Restoring the
        // child would re-attach it under the parent, closing the loop.
        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/gallery-groups/'.$child->getKey())
            ->assertOk();
        DB::table('gallery_groups')->where('id', $parent->getKey())
            ->update(['parent_id' => $child->getKey()]);

        $this->restore('gallery_group', $child->getKey())->assertStatus(409);
        $this->assertTrashed('gallery_groups', $child->getKey(), $this->admin);
    }

    public function test_workflow_track_status_is_rechecked_on_restore(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $this->admin->getKey(),
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
        ]);
        $this->actingAs($this->admin, 'api')
            ->deleteJson('/api/management/workflow/projects/'.$item->getKey())
            ->assertOk();
        DB::table('workflow_items')->where('id', $item->getKey())->update(['project_status' => null]);

        $this->restore('workflow_project', $item->getKey())->assertStatus(409);
        $this->assertTrashed('workflow_items', $item->getKey(), $this->admin);
    }
}

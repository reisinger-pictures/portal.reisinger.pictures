<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Mail\InvoiceMail;
use App\Models\Coupon;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\Org;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\InvoiceService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\View;
use Tests\TestCase;

class BrandLeakTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
    }

    public function test_order_creation_persists_brand_from_config(): void
    {
        BrandRegistry::set(Brand::B2B);
        $order = Order::create([
            'user_id' => User::factory()->create()->id,
            'status' => 'pending',
            'brand' => BrandRegistry::current()?->value,
            'total_amount' => 1000,
        ]);
        $this->assertSame(Brand::B2B, $order->brand);
    }

    public function test_invoice_snapshot_creation_persists_brand_from_order(): void
    {
        $order = Order::create([
            'user_id' => User::factory()->create()->id,
            'status' => 'pending',
            'brand' => Brand::B2B->value,
            'total_amount' => 1000,
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-2026-0001',
            'brand' => $order->brand,
            'customer_details' => ['name' => 'Test', 'items' => []],
            'total_net' => 1000,
            'total_gross' => 1000,
            'tax_rate' => 0,
        ]);

        $this->assertDatabaseHas('invoice_snapshots', [
            'invoice_number' => 'P-2026-0001',
            'brand' => Brand::B2B->value,
        ]);
    }

    public function test_invoice_mail_reconstructs_brand_from_order(): void
    {
        $order = Order::create([
            'user_id' => User::factory()->create()->id,
            'status' => 'invoice_created',
            'brand' => Brand::B2B->value,
            'total_amount' => 1000,
        ]);

        $snapshot = InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-2026-0002',
            'brand' => Brand::B2B->value,
            'customer_details' => ['name' => 'Test', 'items' => []],
            'total_net' => 1000,
            'total_gross' => 1000,
            'tax_rate' => 0,
        ]);

        BrandRegistry::set(null);

        $mailable = new InvoiceMail($order, $snapshot);
        $mailable->build();

        $this->assertSame(Brand::B2B, $mailable->brand);
        $this->assertNull(BrandRegistry::current());
    }

    public function test_invoice_mail_fallback_when_order_has_no_brand(): void
    {
        $order = Order::create([
            'user_id' => User::factory()->create()->id,
            'status' => 'invoice_created',
            'brand' => null,
            'total_amount' => 1000,
        ]);

        $snapshot = InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-2026-0003',
            'brand' => null,
            'customer_details' => ['name' => 'Test', 'items' => []],
            'total_net' => 1000,
            'total_gross' => 1000,
            'tax_rate' => 0,
        ]);

        BrandRegistry::set(null);

        $mailable = new InvoiceMail($order, $snapshot);
        $mailable->build();

        // Legacy order without brand → safe B2B default, never empty branding.
        $this->assertSame(Brand::B2B, $mailable->brand);
        // Brand context is restored after build — verify no leakage.
        $this->assertNull(BrandRegistry::current());
    }

    public function test_invoice_service_persists_brand_on_collective_orders(): void
    {
        $org = Org::create(['name' => 'Brand Org', 'invoice_frequency' => 'monthly']);
        $user = User::factory()->create(['email' => 'brand-tenant@example.com']);
        $user->org_id = $org->id;
        $user->save();

        $order = Order::create([
            'user_id' => $user->id,
            'status' => 'delivery_note',
            'brand' => Brand::B2B->value,
            'total_amount' => 5000,
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'L-2026-0001',
            'brand' => Brand::B2B->value,
            'customer_details' => ['name' => 'Brand Kunde', 'items' => [['photoId' => 'p1', 'price' => 5000, 'tier' => 'web']]],
            'total_net' => 5000,
            'total_gross' => 5000,
            'tax_rate' => 0,
        ]);

        $service = new InvoiceService;
        $result = $service->generateForOrg($org);
        $this->assertTrue($result['success']);

        $this->assertDatabaseHas('orders', [
            'status' => 'invoice_created',
            'brand' => Brand::B2B->value,
        ]);

        $collectiveOrder = Order::where('status', 'invoice_created')->first();
        $snapshot = InvoiceSnapshot::where('order_id', $collectiveOrder->id)->first();
        $this->assertSame(Brand::B2B, $snapshot->brand);
    }

    /**
     * B-01 F2: the invoice download renders the order brand, not the request host.
     * Also covers the $get regression (downloadInvoice must not 500).
     *
     * The assertion goes through the rendered document: the view data handed to
     * dompdf and the rendered HTML must carry the bank details resolved for the
     * order brand, not just leave the registry in the expected state.
     */
    public function test_download_invoice_uses_order_brand_not_request_host(): void
    {
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => Brand::B2B->value], ['value' => 'Reisinger Pictures GmbH']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => Brand::B2B->value], ['value' => 'AT61 1904 3002 3457 3201']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => Brand::B2B->value], ['value' => 'RZOOAT2L']);

        $user = User::factory()->create();
        $order = Order::create([
            'user_id' => $user->id,
            'status' => 'invoice_created',
            'brand' => Brand::B2B->value,
            'total_amount' => 1000,
        ]);
        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-2026-0010',
            'brand' => Brand::B2B->value,
            'customer_details' => ['name' => 'Test', 'items' => []],
            'total_net' => 1000,
            'total_gross' => 1000,
            'tax_rate' => 0,
        ]);

        $viewFactory = app('view');
        $viewData = null;
        View::shouldReceive('make')
            ->andReturnUsing(function (string $view, array $data = [], array $mergeData = []) use (&$viewData, $viewFactory) {
                if ($view === 'pdf.invoice') {
                    $viewData = $data;
                }

                return $viewFactory->make($view, $data, $mergeData);
            });
        $this->fakePdfRenderer(output: '%PDF-1.4');

        $this->actingAs($user, 'api')
            ->get("/api/orders/{$order->id}/invoice")
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf')
            ->assertHeader('Content-Disposition', 'attachment; filename="P-2026-0010.pdf"');

        $this->assertNotNull($viewData);
        $this->assertSame(Brand::B2B->prefix(), $viewData['pfx']);
        $this->assertSame('AT61 1904 3002 3457 3201', $viewData['bankIban']);

        $html = view('pdf.invoice', $viewData)->render();
        $this->assertStringContainsString('Reisinger Pictures GmbH', $html);
        $this->assertStringContainsString('AT61 1904 3002 3457 3201', $html);
        $this->assertStringContainsString('RZOOAT2L', $html);
    }

    public function test_super_admin_sees_brand_scoped_coupons(): void
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(
            Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value])
        );

        Coupon::factory()->count(2)->create(['brand' => 'rp']);

        $response = $this->actingAs($admin, 'api')
            ->getJson('/api/management/coupons');

        $response->assertOk();
        $response->assertJsonCount(2, 'data');
    }
}

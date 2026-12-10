<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;
use Illuminate\Database\Events\TransactionBeginning;
use Illuminate\Support\Facades\Event;

/**
 * #96/#396: die Jahresbuchung der AfA ist je Planzeile idempotent — und sie
 * entsteht für betriebliche Güter ausschließlich in der
 * Abschlussvorbereitung (08 §4). Der manuelle Buchungs-Endpunkt lehnt
 * betriebliche Güter mit deutscher 422 ab (vorher wie nachher); nur der
 * dokumentierte Nutzungseinlagen-Zweig bleibt bestehen (Option (b)).
 *
 * Die Planzeile ist die fachliche Identität der Buchung. Sie wird innerhalb
 * der Transaktion gesperrt und neu gelesen; ein zweiter Lauf der
 * Vorbereitung erzeugt weder eine zweite `EaEntry` noch einen zweiten
 * Audit-Eintrag.
 */
class EaAssetDepreciationBookingTest extends EaBookkeepingTestCase
{
    private const PREPARATION_URL = '/api/management/ea/closing-preparation';

    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
    }

    /** #396: kein manueller Buchungsweg — weder vor noch nach der Vorbereitung. */
    public function test_a_manual_business_booking_is_rejected_before_and_after_the_preparation(): void
    {
        $asset = $this->createAsset();

        $rejected = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->bookUrl($asset), ['year' => 2026]);
        $rejected->assertUnprocessable()
            ->assertJsonPath('error', 'Die betriebliche AfA wird ausschließlich in der Abschlussvorbereitung gebucht. Ein manueller Buchungsweg besteht nicht.');
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'booked_depreciation')->count());
        $this->assertNull($this->planRow($asset, 2026)->ea_entry_id);

        // Die Vorbereitung bucht die Dezember-AfA; auch danach bleibt der
        // manuelle Weg geschlossen (kein Replay über den Endpunkt).
        $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $this->assertNotNull($this->planRow($asset, 2026)->ea_entry_id);

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->bookUrl($asset), ['year' => 2026])
            ->assertUnprocessable();
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    public function test_a_replay_returns_the_existing_booking_and_audits_only_once(): void
    {
        $asset = $this->createAsset();

        $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $entryId = (int) $this->planRow($asset, 2026)->ea_entry_id;

        $second = $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 0);

        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());

        $plan = $this->planRow($asset, 2026);
        $this->assertSame($entryId, (int) $plan->ea_entry_id);
        $this->assertSame('booked', $plan->status);
        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(2026, (int) $entry->year);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);
        $this->assertSame('AV-'.$asset->id.'-2026', $entry->receipt_no);
    }

    /** D-107: die AfA trägt den festen Systemnamen als Kategorie. */
    public function test_afa_booking_uses_the_system_category_without_a_category_badge(): void
    {
        $asset = $this->createAsset();

        $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $this->assertSame('AfA', EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail()->category);

        $entries = $this->withHeaders($this->bearer($this->token))
            ->getJson('/api/management/ea/entries?year=2026&month=12')
            ->assertOk()
            ->json('entries');

        $entry = collect($entries)->firstWhere('kind_type', 'AfA');
        $this->assertNotNull($entry);
        $this->assertSame('AfA', $entry['category']);

        $failed = array_column(array_filter(
            $entry['checks'],
            static fn (array $check): bool => ! $check['ok'],
        ), 'code');
        $this->assertNotContains('CATEGORY', $failed);
    }

    public function test_two_years_are_booked_once_each_in_sequence(): void
    {
        $asset = $this->createAsset();

        $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $firstEntryId = (int) $this->planRow($asset, 2026)->ea_entry_id;
        $this->withHeaders($this->bearer($this->token))
            ->postJson(self::PREPARATION_URL, ['year' => 2027])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $secondEntryId = (int) $this->planRow($asset, 2027)->ea_entry_id;

        $this->assertNotSame($firstEntryId, $secondEntryId);
        $this->assertSame(2, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(2, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    /**
     * Die konkurrierende Buchung wird hier deterministisch zwischen der
     * Vorprüfung und dem gesperrten Neulesen der Planzeile eingefügt: sie
     * landet beim Beginn der Buchungstransaktion, also genau dort, wo eine
     * parallele Anfrage vor der Sperre stehen würde. Ohne die Sperre und das
     * Neulesen legt die zweite Anfrage eine weitere `EaEntry` samt weiterem
     * Audit-Eintrag an und überschreibt die Verknüpfung der Planzeile.
     */
    public function test_a_losing_parallel_booking_returns_the_existing_entry_without_a_second_audit(): void
    {
        $asset = $this->createAsset();
        $plan = $this->planRow($asset, 2026);
        $this->assertNull($plan->ea_entry_id);

        $injected = null;
        $armed = true;
        Event::listen(TransactionBeginning::class, function () use (&$injected, &$armed, $asset, $plan): void {
            if (! $armed) {
                return;
            }

            $armed = false;
            $injected = $this->bookAsParallelRequest($asset, $plan);
        });

        // #396: der Allokator läuft nur noch über die Vorbereitung; der
        // Race-Guard wird direkt an ihm geprüft (die HTTP-Vorbereitung
        // öffnet vorher weitere Transaktionen und würde den Einbau verfehlen).
        $result = app(EaClosingPreparationService::class)->allocateBusinessDepreciation($asset, 2026);

        $this->assertInstanceOf(EaEntry::class, $injected);

        $this->assertTrue($result['already_booked']);
        $this->assertSame((int) $injected->id, (int) $result['entry']?->id);

        // Genau eine AfA-Buchung und genau ein Audit: die verlorene Anfrage
        // schreibt nichts und überschreibt die vorhandene Verknüpfung nicht.
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());

        $fresh = $this->planRow($asset, 2026);
        $this->assertSame((int) $injected->id, (int) $fresh->ea_entry_id);
        $this->assertSame('booked', $fresh->status);
        $this->assertSame((int) $fresh->business_use_cents, (int) $injected->amount_cents);
    }

    private function createAsset(): EaAsset
    {
        $response = $this->withHeaders($this->bearer($this->token))->postJson('/api/management/ea/assets', [
            'name' => 'Buchungsgut',
            'invoice_no' => 'BOOK-96-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'linear',
        ]);

        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));
    }

    private function bookUrl(EaAsset $asset): string
    {
        return '/api/management/ea/assets/'.$asset->id.'/book-depreciation';
    }

    private function planRow(EaAsset $asset, int $year): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $year)
            ->firstOrFail();
    }

    /**
     * Die Buchung, die eine parallele Anfrage kurz vorher festgeschrieben hat.
     */
    private function bookAsParallelRequest(EaAsset $asset, EaAssetYear $plan): EaEntry
    {
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'description' => 'Jahresabschluss '.$asset->name,
            'e1a_code' => '9130',
            'business_share' => 100,
            'amount_cents' => (int) $plan->business_use_cents,
            'business_amount_cents' => (int) $plan->business_use_cents,
            'receipt_no' => 'AV-'.$asset->id.'-2026',
            'note' => 'Automatische AfA-Buchung aus dem Anlagegut '.$asset->name,
        ]);

        $plan->forceFill([
            'ea_entry_id' => $entry->id,
            'booked_at' => now(),
            'status' => 'booked',
        ])->save();

        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => null,
            'action' => 'booked_depreciation',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
            'payload' => ['year' => 2026, 'entry_id' => $entry->id],
        ]);

        return $entry;
    }
}

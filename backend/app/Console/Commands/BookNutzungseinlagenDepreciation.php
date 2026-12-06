<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Services\Ea\EaMonthDirtyService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;
use Illuminate\Console\Command;

/**
 * D-133 (#302): automatische Jahresabschlussbuchung der Nutzungseinlagen.
 *
 * Der Scheduler ruft das Kommando täglich auf; gebucht wird das abgelaufene
 * Jahr und am 31.12. zusätzlich das laufende. Ein verpasster Silvester-Lauf
 * wird damit am Folgetag nachgeholt. `--year` ist der Nachhol-/Altjahresweg,
 * `--dry-run` listet nur. Alles ist idempotent über die Jahreszeilen.
 */
final class BookNutzungseinlagenDepreciation extends Command
{
    protected $signature = 'ea:book-nutzungseinlagen {--year=} {--dry-run}';

    protected $description = 'Bucht die AfA-Ausgaben der Nutzungseinlagen (Einzelgüter und private Gruppen) je Jahr.';

    public function __construct(
        private readonly EaNutzungseinlageBookingService $booking = new EaNutzungseinlageBookingService,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {
        parent::__construct();
    }

    public function handle(): int
    {
        $rawYear = $this->option('year');
        $years = $rawYear === null || $rawYear === ''
            ? $this->scheduledYears()
            : [(int) $rawYear];
        $dryRun = (bool) $this->option('dry-run');
        $originalBrand = BrandRegistry::currentOrDefault();

        $counts = ['booked' => 0, 'already_booked' => 0, 'skipped' => 0, 'candidates' => 0];

        try {
            foreach (Brand::cases() as $brand) {
                BrandRegistry::set($brand);

                foreach ($years as $year) {
                    $targets = $this->booking->bookableTargets($year);
                    $wrote = false;

                    foreach ($targets['assets'] as $asset) {
                        $result = $this->processAsset($asset, $year, $dryRun);
                        $counts[$result]++;
                        $wrote = $wrote || $result === 'booked';
                    }
                    foreach ($targets['groups'] as $group) {
                        $result = $this->processGroup($group, $year, $dryRun);
                        $counts[$result]++;
                        $wrote = $wrote || $result === 'booked';
                    }

                    // D-136: AfA-Buchungen landen am 31.12. Ein bereits
                    // abgeschlossener Dezember wird nicht übersprungen; neue
                    // Buchungen markieren ihn auditiert als dirty. Replays
                    // ohne Buchung und Trockenläufe bleiben ohne Wirkung.
                    if ($wrote) {
                        $this->dirty->markDirty(
                            $year,
                            12,
                            'ea_book_nutzungseinlagen',
                            null,
                            null,
                            [['year' => $year, 'month' => 12]],
                        );
                    }
                }
            }
        } finally {
            BrandRegistry::set($originalBrand);
        }

        $prefix = $dryRun ? 'Trockenlauf' : 'Jahresabschluss';
        $summary = sprintf(
            '%s Nutzungseinlagen: %d gebucht, %d bereits gebucht, %d übersprungen.',
            $prefix,
            $counts['booked'],
            $counts['already_booked'],
            $counts['skipped'],
        );
        $this->info($summary.($dryRun ? sprintf(' %d Kandidaten gefunden.', $counts['candidates']) : ''));

        return self::SUCCESS;
    }

    /** @return list<int> */
    private function scheduledYears(): array
    {
        $current = (int) now()->year;
        $years = [$current - 1];
        if ((int) now()->month === 12 && (int) now()->day === 31) {
            $years[] = $current;
        }

        return $years;
    }

    /** @return 'booked'|'already_booked'|'skipped'|'candidates' */
    private function processAsset(EaAsset $asset, int $year, bool $dryRun): string
    {
        if ($dryRun) {
            $this->line(sprintf('%s: %s #%d, Jahr %d — würde gebucht.', $asset->brand->value, $asset->name, $asset->id, $year));

            return 'candidates';
        }

        $result = $this->booking->bookAsset($asset, $year);
        if ($result['entry'] === null) {
            $this->line(sprintf('%s #%d, Jahr %d: kein betrieblicher Betrag — übersprungen.', $asset->name, $asset->id, $year));

            return 'skipped';
        }

        $this->line(sprintf(
            '%s #%d, Jahr %d: %s (%s).',
            $asset->name,
            $asset->id,
            $year,
            $result['already_booked'] ? 'bereits gebucht' : 'gebucht',
            (string) $result['entry']->receipt_no,
        ));

        return $result['already_booked'] ? 'already_booked' : 'booked';
    }

    /** @return 'booked'|'already_booked'|'skipped'|'candidates' */
    private function processGroup(EaAssetGroup $group, int $year, bool $dryRun): string
    {
        if ($dryRun) {
            $this->line(sprintf('%s: Gruppe %s #%d, Jahr %d — würde gebucht.', $group->brand->value, $group->name, $group->id, $year));

            return 'candidates';
        }

        $result = $this->booking->bookGroup($group, $year);
        if ($result['entry'] === null) {
            $this->line(sprintf('Gruppe %s #%d, Jahr %d: kein betrieblicher Betrag — übersprungen.', $group->name, $group->id, $year));

            return 'skipped';
        }

        $this->line(sprintf(
            'Gruppe %s #%d, Jahr %d: %s (%s).',
            $group->name,
            $group->id,
            $year,
            $result['already_booked'] ? 'bereits gebucht' : 'gebucht',
            (string) $result['entry']->receipt_no,
        ));

        return $result['already_booked'] ? 'already_booked' : 'booked';
    }
}

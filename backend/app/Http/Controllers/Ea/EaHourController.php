<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaHour;
use App\Models\EaProject;
use App\Rules\NotFutureDate;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

/**
 * EAR · Stundenbuch (Portal #27).
 *
 * Zeit ist ausschließlich ganze Minuten; eine Buchung benötigt eine Dezimal-
 * position > 0. Ein 5-%-Anteil ist hier nicht relevant (der Gesamtstunden-
 * bestand ist fachlich nicht auf 5-%-Schritte beschränkt).
 *
 * D-116: Datum und Uhrzeit sind die Eingabe. `year`, `month`, `day` und die
 * Sortierung leitet ausschließlich der Server aus dem Zeitstempel ab; der
 * Client sendet weder Monat noch Tag. `GET` filtert weiterhin nach Jahr und
 * Monat, weil Monatsansicht und Auswertungen diesen Vertrag lesen.
 */
class EaHourController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $query = EaHour::forCurrentBrand();

        if (isset($data['year'])) {
            $query->where('year', (int) $data['year']);
        }

        if (isset($data['month'])) {
            $query->where('month', (int) $data['month']);
        }

        $hours = $query
            ->orderBy('started_at')
            ->orderBy('year')
            ->orderBy('month')
            ->orderBy('day')
            ->orderBy('id')
            ->get();

        return response()->json([
            'hours' => $hours->map(fn (EaHour $hour): array => $this->serialize($hour))->values(),
            'total_minutes' => (int) $hours->sum('minutes'),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            // D-116: Datum und Uhrzeit sind Pflicht; Monat und Tag kommen
            // nicht mehr vom Client. Das Jahr muss buchbar sein (ab 2026).
            // #404: geleistete Stunden liegen heute oder in der Vergangenheit.
            'date' => ['bail', 'required', 'date_format:Y-m-d', new NotFutureDate, function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    $year = (int) Carbon::createFromFormat('!Y-m-d', (string) $value)->year;
                    EaYear::assertBookable($year);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
            'time' => 'required|date_format:H:i',
            'minutes' => 'required|integer|gt:0',
            // EUE-006: die Projektliste des Brands ist die einzige zulässige
            // Auswahl. Leer bleibt erlaubt und landet in „Ohne Projekt“.
            'project' => ['nullable', 'string', 'max:190', Rule::in($this->projectNames())],
            'description' => 'nullable|string|max:190',
        ], [
            'date.required' => 'Bitte das Datum der Leistung angeben.',
            'date.date_format' => 'Bitte das Datum als JJJJ-MM-TT angeben.',
            'time.required' => 'Bitte die Uhrzeit der Leistung angeben.',
            'time.date_format' => 'Bitte die Uhrzeit als HH:MM angeben.',
            'project.in' => 'Das Projekt ist im Katalog nicht definiert.',
        ]);

        $startedAt = Carbon::createFromFormat(
            'Y-m-d H:i',
            (string) $data['date'].' '.(string) $data['time'],
        )->startOfMinute();

        $hour = EaHour::create([
            'brand' => BrandRegistry::currentId(),
            'year' => (int) $startedAt->year,
            'month' => (int) $startedAt->month,
            'day' => (int) $startedAt->day,
            'started_at' => $startedAt,
            'minutes' => (int) $data['minutes'],
            'project' => $data['project'] ?? null,
            'description' => $data['description'] ?? null,
        ]);

        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'created',
            'subject_type' => 'ea_hour',
            'subject_id' => $hour->id,
            'payload' => [
                'started_at' => $hour->started_at?->toDateTimeString(),
                'year' => $hour->year,
                'month' => $hour->month,
                'day' => $hour->day,
                'minutes' => $hour->minutes,
            ],
        ]);

        return response()->json(['hour' => $this->serialize($hour)], 201);
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaHour $hour): array
    {
        $startedAt = $hour->started_at;

        return [
            'id' => (int) $hour->id,
            'date' => $startedAt?->format('Y-m-d')
                ?? sprintf('%04d-%02d-%02d', (int) $hour->year, (int) $hour->month, (int) $hour->day),
            'time' => $startedAt?->format('H:i') ?? '00:00',
            'started_at' => $startedAt?->toIso8601String(),
            'year' => (int) $hour->year,
            'month' => (int) $hour->month,
            'day' => (int) $hour->day,
            'minutes' => (int) $hour->minutes,
            'project' => $hour->project,
            'description' => $hour->description,
        ];
    }

    /**
     * EUE-006 / #145: nur Projekte des aktuellen Brands sind buchbar. Der leere
     * Wert bleibt ausdrücklich zulässig (Stunden ohne Projektzuordnung).
     *
     * @return list<string>
     */
    private function projectNames(): array
    {
        return array_merge(
            [''],
            EaProject::forCurrentBrand()->pluck('name')
                ->map(static fn (mixed $name): string => (string) $name)
                ->all(),
        );
    }

    /**
     * `GET` filtert weiterhin nach Jahr/Monat (D-116), auch wenn der
     * Schreibpfad beides aus dem Zeitstempel ableitet.
     *
     * @return array<int, mixed>
     */
    private function yearRule(): array
    {
        return ['nullable', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }
}

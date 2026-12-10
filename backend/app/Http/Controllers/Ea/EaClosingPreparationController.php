<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Services\Ea\EaClosingPreparationService;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/** #384: expliziter POST-Schritt vor dem PDF-Download; GET bleibt lesend. */
final class EaClosingPreparationController extends Controller
{
    public function __construct(
        private readonly EaClosingPreparationService $preparation,
    ) {}

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assertBookable((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
            'month' => ['nullable', 'integer', 'between:1,12'],
        ]);

        $month = isset($data['month']) ? (int) $data['month'] : null;
        $year = (int) $data['year'];

        try {
            $prepared = $this->preparation->prepare($year, $month);
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 409);
        }

        return response()->json([
            'prepared' => $prepared,
            'year' => $year,
            'month' => $month,
        ]);
    }
}

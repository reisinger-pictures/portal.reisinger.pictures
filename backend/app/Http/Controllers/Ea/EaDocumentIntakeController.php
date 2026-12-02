<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Http\Controllers\Controller;
use App\Services\Ea\EaDocumentIntakeService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use InvalidArgumentException;

/**
 * EAR · Klassifikation und Rechnungsübernahme eines hochgeladenen Dokuments.
 *
 * Beide Endpunkte lesen ausschließlich den Upload. Die Übernahme führt ihre
 * Einstufung noch einmal serverseitig aus; ein clientseitiges Urteil wird nie
 * übernommen. Fehlermeldungen nennen die konkrete Ursache auf Deutsch.
 */
final class EaDocumentIntakeController extends Controller
{
    public function __construct(private readonly EaDocumentIntakeService $intake) {}

    public function classify(Request $request): JsonResponse
    {
        return response()->json($this->intake->classify($this->validatedFile($request)));
    }

    public function takeover(Request $request): JsonResponse
    {
        try {
            return response()->json($this->intake->takeover($this->validatedFile($request)));
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }
    }

    private function validatedFile(Request $request): UploadedFile
    {
        $data = $request->validate([
            'file' => 'required|file|mimes:pdf,png,jpeg|max:10240',
        ]);

        $file = $data['file'];

        if (! $file instanceof UploadedFile) {
            abort(422, 'Bitte laden Sie eine gültige Datei hoch.');
        }

        return $file;
    }
}

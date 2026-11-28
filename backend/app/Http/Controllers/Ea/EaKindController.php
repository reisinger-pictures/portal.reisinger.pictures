<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Http\Controllers\Controller;
use App\Services\Ea\EaKindService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use InvalidArgumentException;

/**
 * EAR · Buchungsarten-Katalog (Portal #80/#81).
 *
 * Lesen ist brand-scoped wie die übrigen EAR-Referenzdaten; Schreiben ist auf
 * `super_admin` beschränkt (Middleware und Gate). Die Antwort ist die
 * gespeicherte Liste des Brands oder — ohne gespeicherte Liste — die gepinnten
 * Vorgabewerte; gespeicherte und gepinnte Arten werden nicht gemergt.
 */
class EaKindController extends Controller
{
    public function index(EaKindService $kinds): JsonResponse
    {
        return response()->json($kinds->lists());
    }

    public function update(Request $request, EaKindService $kinds): JsonResponse
    {
        Gate::authorize('manage-catalog');

        $data = $request->validate([
            'expense' => 'required|array',
            'income' => 'required|array',
        ]);

        try {
            $kinds->save($data);
        } catch (InvalidArgumentException $exception) {
            abort(422, $exception->getMessage());
        }

        return response()->json($kinds->lists());
    }
}

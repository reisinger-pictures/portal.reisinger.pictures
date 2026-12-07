<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\TrashService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Human "Papierkorb" endpoints (Issues #329/#330).
 *
 * Access is gated by the surrounding `auth:api` + `management` middleware
 * group; the service applies the brand/owner scope and the restore invariants.
 */
class TrashController extends Controller
{
    public function __construct(private readonly TrashService $service) {}

    public function index(Request $request): JsonResponse
    {
        $domain = (string) $request->query('domain', '');
        abort_unless($this->service->isDomain($domain), 404);

        /** @var User $actor */
        $actor = auth('api')->user();

        return response()->json(['items' => $this->service->list($domain, $actor)]);
    }

    public function restore(string $domain, string $id): JsonResponse
    {
        abort_unless($this->service->isDomain($domain), 404);

        /** @var User $actor */
        $actor = auth('api')->user();
        $item = $this->service->restore($domain, $id, $actor);

        return response()->json([
            'restored' => true,
            'item' => $this->service->serialize($domain, $item),
        ]);
    }
}

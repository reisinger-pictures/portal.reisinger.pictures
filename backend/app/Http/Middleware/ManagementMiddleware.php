<?php

namespace App\Http\Middleware;

use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class ManagementMiddleware
{
    /**
     * Handle an incoming request.
     */
    public function handle(Request $request, Closure $next): Response
    {
        $user = auth('api')->user();
        if (! $user) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        $svc = app(AuthorizationService::class);
        if ($svc->isReservedNullBrandActor($user)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        $actorBrand = BrandRegistry::normalizeId($user->brand);
        if ($svc->isSuperAdmin($user)
            && $actorBrand !== null
            && $actorBrand !== BrandRegistry::currentIdOrNull()) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if ($svc->isAdmin($user)) {
            return $next($request);
        }

        $isAllowed = false;
        $path = $request->path();

        if ($svc->isPhotographer($user)) {
            $allowedPrefixes = ['api/management/galleries*', 'api/management/gallery-groups*', 'api/management/orgs*', 'api/management/upload*', 'api/management/ftp*', 'api/management/invites*', 'api/management/stats*', 'api/management/logs*', 'api/management/orders/quote-link*', 'api/management/coupons*', 'api/management/photo-jobs*', 'api/management/workflow/photo-jobs*', 'api/management/lightroom-catalogs*', 'api/management/settings/volume-presets'];
            foreach ($allowedPrefixes as $prefix) {
                if ($request->is($prefix)) {
                    $isAllowed = true;
                    break;
                }
            }
        }

        if ($svc->isOrgAdmin($user)) {
            // Org Admin dürfen nur die User-Verwaltung und rudimentäre Analytics sehen
            $allowedPrefixes = ['api/management/users*', 'api/management/roles*', 'api/management/stats*', 'api/management/logs*', 'api/management/orgs*'];
            foreach ($allowedPrefixes as $prefix) {
                if ($request->is($prefix)) {
                    $isAllowed = true;
                    break;
                }
            }
        }

        // Buchhaltungspersonal darf ausschließlich die EAR-Buchhaltungs-API
        // nutzen (issue #11). Settings-Änderungen bleiben super_admin-exklusiv
        // (eigene Middleware an der Route). Der Rollen-Check ist absichtlich
        // auf EAR-Pfade begrenzt: er kostet eine DB-Abfrage und würde sonst
        // die Query-Baseline jeder Management-Route verändern.
        if (! $isAllowed && $request->is('api/management/ea*') && $svc->isAccounting($user)) {
            $isAllowed = true;
        }

        if (! $isAllowed) {
            return response()->json(['error' => 'Zutritt verweigert. Keine ausreichenden Berechtigungen.'], 403);
        }

        return $next($request);
    }
}

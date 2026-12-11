<?php

namespace App\Http\Controllers;

use App\Http\Resources\GalleryResource;
use App\Http\Resources\PhotoResource;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\Location;
use App\Models\Photo;
use App\Services\AuthorizationService;
use App\Services\MediaVisibilityService;
use App\Support\BrandRegistry;
use App\Support\GalleryGroupSubtree;
use Carbon\Carbon;
use Illuminate\Http\Request;

class SearchController extends Controller
{
    public function search(Request $request)
    {
        $q = $request->input('q', '');
        $user = auth('api')->user();
        $svc = app(AuthorizationService::class);
        $currentBrand = BrandRegistry::currentIdOrNull();

        // Search results are public surfaces.  Without a concrete host brand
        // (or for a null-brand request context) fail closed instead of
        // exposing every configured brand.
        if ($currentBrand === null) {
            return response()->json(['galleries' => [], 'photos' => []]);
        }

        $canSeeExpired = $user && ($svc->isAdmin($user) || $svc->isPhotographer($user));

        if ($request->boolean('personal') && $user) {
            $allowedGalleryIds = $user->getAllowedGalleryIds();
            if (empty($allowedGalleryIds)) {
                return response()->json(['galleries' => [], 'photos' => []]);
            }

            $galQuery = Gallery::whereIn('id', $allowedGalleryIds);
            $phoQuery = Photo::whereIn('gallery_id', $allowedGalleryIds);
            $galQuery->where('brand', $currentBrand)
                ->where('is_hidden', false);
            $phoQuery->where('is_hidden', false)
                ->whereHas('gallery', fn ($query) => $query
                    ->where('brand', $currentBrand)
                    ->where('is_hidden', false));

            if (! $canSeeExpired) {
                $galQuery->where(function ($query) {
                    $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
                });
                $phoQuery->whereHas('gallery', function ($query) {
                    $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
                });
            }

            // Raw flags are only query prefilters; the effective accessor below
            // is the authoritative inherited-visibility decision.
            $galleriesCapped = (clone $galQuery)->count() >= 12;
            $photosCapped = (clone $phoQuery)->count() >= 24;
            $galResults = $galQuery->orderBy('id', 'desc')->take(12)->get()
                ->filter(fn (Gallery $gallery): bool => ! $gallery->effective_is_hidden
                    && BrandRegistry::galleryTreeMatchesCurrent($gallery))
                ->values();
            $phoResults = $phoQuery->orderBy('id', 'desc')->take(24)->get()
                ->filter(fn (Photo $photo): bool => ! $photo->effective_is_hidden
                    && $photo->gallery instanceof Gallery
                    && BrandRegistry::galleryTreeMatchesCurrent($photo->gallery))
                ->values();

            return response()->json([
                'galleries' => $galResults->map(fn ($g) => new GalleryResource($g))->values(),
                'photos' => $phoResults->map(fn ($p) => new PhotoResource($p))->values(),
                'galleries_capped' => $galleriesCapped,
                'photos_capped' => $photosCapped,
            ]);
        }

        if (strlen($q) < 1) {
            $publicQuery = Gallery::where('is_public', true)
                ->where('type', 'delivery')
                ->where('brand', $currentBrand)
                ->where('is_hidden', false)
                ->where(function ($query) {
                    $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
                });
            $publicGalleryIds = $this->brandScopedGalleryIds(
                $publicQuery->pluck('id')->toArray(),
                $currentBrand,
            );

            if ($user && ! $svc->isAdmin($user)) {
                $allowed = $user->getAllowedGalleryIds();
                $allowed = $this->brandScopedGalleryIds($allowed, $currentBrand);
                if (! $canSeeExpired && ! empty($allowed)) {
                    $allowed = Gallery::whereIn('id', $allowed)->where(function ($query) {
                        $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
                    })->pluck('id')->toArray();
                }
                $publicGalleryIds = array_unique(array_merge($allowed, $publicGalleryIds));
            }
            if (empty($publicGalleryIds)) {
                return response()->json(['galleries' => [], 'photos' => []]);
            }

            $galleriesQuery = Gallery::whereIn('id', $publicGalleryIds);
            $photosQuery = Photo::whereIn('gallery_id', $publicGalleryIds)
                ->where('is_hidden', false);
            $galleriesCapped = (clone $galleriesQuery)->count() >= 12;
            $photosCapped = (clone $photosQuery)->count() >= 24;
            $galleries = $galleriesQuery
                ->orderBy('id', 'desc')
                ->take(12)
                ->get()
                ->filter(fn (Gallery $gallery): bool => ! $gallery->effective_is_hidden)
                ->values();
            $photos = $photosQuery
                ->orderBy('id', 'desc')
                ->take(24)
                ->get()
                ->filter(fn (Photo $photo): bool => ! $photo->effective_is_hidden)
                ->values();

            return response()->json([
                'galleries' => $galleries->map(fn ($g) => new GalleryResource($g))->values(),
                'photos' => $photos->map(fn ($p) => new PhotoResource($p))->values(),
                'galleries_capped' => $galleriesCapped,
                'photos_capped' => $photosCapped,
            ]);
        }

        $photoQuery = Photo::search($q);
        $galleryQuery = Gallery::search($q);

        if (! $canSeeExpired) {
            $photoQuery->where('is_hidden', false);
            $galleryQuery->where('is_hidden', false);
        }

        $allowedGalleryIds = $user ? $user->getAllowedGalleryIds() : [];
        $allowedGalleryIds = $this->brandScopedGalleryIds($allowedGalleryIds, $currentBrand);
        $publicGalleryIds = $this->brandScopedGalleryIds(
            Gallery::where('is_public', true)
                ->where('type', 'delivery')
                ->where('brand', $currentBrand)
                ->where('is_hidden', false)
                ->pluck('id')
                ->toArray(),
            $currentBrand,
        );

        if (! $canSeeExpired) {
            $allowedGalleryIds = empty($allowedGalleryIds) ? [] : Gallery::whereIn('id', $allowedGalleryIds)->where(function ($query) {
                $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })->pluck('id')->toArray();
            $publicGalleryIds = empty($publicGalleryIds) ? [] : Gallery::whereIn('id', $publicGalleryIds)->where(function ($query) {
                $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })->pluck('id')->toArray();
        }

        $finalIds = array_values(array_unique(array_merge($allowedGalleryIds, $publicGalleryIds)));

        if (empty($finalIds)) {
            return response()->json(['galleries' => [], 'photos' => []]);
        }

        $photoQuery->whereIn('gallery_id', $finalIds);
        $galleryQuery->whereIn('id', $finalIds);

        // Scout-Builder hat kein count(): die Kappungs-Flags folgen aus
        // der begrenzten Treffermenge (take = Limit), wie unten geladen.
        $galleriesCapped = $galleryQuery->take(50)->get()->count() >= 50;
        $photosCapped = $photoQuery->take(100)->get()->count() >= 100;
        $galResults = $galleryQuery->take(50)->get()
            ->filter(fn (Gallery $gallery): bool => ! $gallery->effective_is_hidden)
            ->values();
        $phoResults = $photoQuery->take(100)->get()
            ->filter(fn (Photo $photo): bool => ! $photo->effective_is_hidden)
            ->values();

        return response()->json([
            'galleries' => $galResults->map(fn ($g) => new GalleryResource($g))->values(),
            'photos' => $phoResults->map(fn ($p) => new PhotoResource($p))->values(),
            'galleries_capped' => $galleriesCapped,
            'photos_capped' => $photosCapped,
        ]);
    }

    /**
     * Restrict a user's gallery grants to the active host brand and remove
     * effectively hidden galleries.  This is intentionally separate from
     * cross-brand management authorization: a public search response must
     * never contain another brand's or hidden resource row.
     *
     * @param  array<int, string>  $galleryIds
     * @return array<int, string>
     */
    private function brandScopedGalleryIds(array $galleryIds, string $brand): array
    {
        if ($galleryIds === []) {
            return [];
        }

        return Gallery::whereIn('id', $galleryIds)
            ->where('brand', $brand)
            ->get()
            ->filter(fn (Gallery $gallery): bool => ! $gallery->effective_is_hidden
                && BrandRegistry::galleryTreeMatchesCurrent($gallery))
            ->pluck('id')
            ->map(fn ($id) => (string) $id)
            ->values()
            ->all();
    }

    public function locations(Request $request)
    {
        $q = $request->query('q');
        $type = $request->query('type');

        if (strlen($q) < 1 || ! in_array($type, ['city', 'country'])) {
            return response()->json([]);
        }

        $results = Location::search($q)
            ->where('type', $type)
            ->orderBy('population', 'desc')
            ->orderBy('postal_code', 'asc')
            ->take(30)
            ->get();

        if ($type === 'city') {
            // Merging: Bei Städten behalten wir pro Name nur den Eintrag mit der höchsten Population
            // (oder den ersten Treffer, falls Population bei beiden 0 ist)
            $results = $results->unique(function ($item) {
                return $item->name.'-'.$item->state;
            })->values()->take(10);
        }

        return response()->json($results);
    }

    public function photoContext($id)
    {
        $visibility = app(MediaVisibilityService::class);
        $photo = $visibility->currentPhoto((string) $id);
        if (! $photo instanceof Photo || ! $photo->gallery) {
            abort(404);
        }
        if (! BrandRegistry::galleryTreeMatchesCurrent($photo->gallery)
            || ! $visibility->photoIsVisible($photo)
            || $photo->effective_is_hidden) {
            abort(404);
        }

        $user = auth('api')->user();
        $svc = app(AuthorizationService::class);
        $canManage = $user && $svc->canManageGallery($user, (string) $photo->gallery_id);
        if ($photo->gallery->expires_at
            && Carbon::parse($photo->gallery->expires_at)->isPast()
            && ! $canManage) {
            abort(403);
        }

        if (! $photo->gallery->effective_is_public) {
            if (! $user || ! $svc->canAccessGallery($user, $photo->gallery_id)) {
                abort(403);
            }
        }

        $breadcrumbs = [];
        $groupId = $photo->gallery->gallery_group_id;
        // AUTH-5: cycle-safe and depth-bounded breadcrumb walk.
        $visitedGroupIds = [];
        $depth = 0;
        while ($groupId) {
            $groupKey = (string) $groupId;
            if (isset($visitedGroupIds[$groupKey]) || $depth++ > GalleryGroupSubtree::MAX_DEPTH) {
                break;
            }
            $visitedGroupIds[$groupKey] = true;

            $group = GalleryGroup::find($groupId);
            if ($group) {
                if (! BrandRegistry::resourceMatchesCurrent($group->brand)) {
                    abort(404);
                }
                array_unshift($breadcrumbs, ['name' => $group->name, 'full_path' => 'meta/'.$group->id, 'type' => 'group']);
                $groupId = $group->parent_id;
            } else {
                break;
            }
        }
        $breadcrumbs[] = ['name' => $photo->gallery->name, 'full_path' => $photo->gallery->full_path, 'type' => 'gallery'];

        // FS-03: the detail view navigates within the gallery in listing
        // order (`Gallery::photos()` is `id desc`), so "previous" is the
        // next higher id. Hidden photos are skipped: they are not part of
        // the visible listing either, and leaking their ids here would
        // disclose records the context endpoint itself refuses to serve.
        $siblingQuery = Photo::where('gallery_id', $photo->gallery_id)
            ->where('is_hidden', false);

        return response()->json([
            'photo' => new PhotoResource($photo),
            'breadcrumbs' => $breadcrumbs,
            'previous_photo_id' => (clone $siblingQuery)
                ->where('id', '>', $photo->id)
                ->orderBy('id')
                ->value('id'),
            'next_photo_id' => (clone $siblingQuery)
                ->where('id', '<', $photo->id)
                ->orderByDesc('id')
                ->value('id'),
        ]);
    }
}

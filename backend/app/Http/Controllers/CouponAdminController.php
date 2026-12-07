<?php

namespace App\Http\Controllers;

use App\Enums\Brand;
use App\Http\Requests\CouponStoreRequest;
use App\Http\Requests\CouponUpdateRequest;
use App\Http\Resources\CouponResource;
use App\Models\Coupon;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\User;
use App\Services\AuthorizationService;
use App\Services\CouponService;
use App\Support\BrandRegistry;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;

class CouponAdminController extends Controller
{
    private CouponService $couponService;

    public function __construct(CouponService $couponService)
    {
        $this->couponService = $couponService;
    }

    // ──────────────────────────────────────────────
    //  Role-Based Authorization Helper
    // ──────────────────────────────────────────────

    private function authorizeCoupon(Coupon $coupon): void
    {
        $svc = app(AuthorizationService::class);
        $user = auth()->user();

        if ($svc->isSuperAdmin($user)) {
            return;
        }

        if ($svc->isAdmin($user)) {
            $couponBrandValue = $coupon->brand instanceof Brand ? $coupon->brand->value : $coupon->brand;
            if ($couponBrandValue !== BrandRegistry::currentId()) {
                abort(403, 'Forbidden');
            }

            return;
        }

        if ($svc->isPhotographer($user)) {
            if ($coupon->created_by !== $user->id) {
                abort(403, 'Forbidden');
            }

            return;
        }

        abort(403, 'Forbidden');
    }

    // ──────────────────────────────────────────────
    //  Admin: List (paginated, role-filtered)
    // ──────────────────────────────────────────────

    public function index(Request $request): JsonResponse
    {
        $user = auth()->user();
        $svc = app(AuthorizationService::class);
        $perPage = min((int) $request->query('per_page', 20), 100);

        $query = Coupon::forCurrentBrand()
            ->orderBy('created_at', 'desc');

        if ($svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user)) {
            $query->where('coupons.created_by', $user->getKey());
        }

        $coupons = $query->paginate($perPage);

        return CouponResource::collection($coupons)->response();
    }

    // ──────────────────────────────────────────────
    //  Admin: Create (role-aware field restrictions)
    // ──────────────────────────────────────────────

    /**
     * Normalize coupon input before persistence.
     *
     * `package_price_cents` needs no mapping: the wire is cents and the column
     * is cents, and the request rules already reject a non-integer amount, so
     * the value that arrives is the value that is stored. The conversion that
     * used to live here (euro in, × 100 on the way to the column) is gone:
     * every monetary amount is cents in storage and in the API, whole-euro
     * amounts included (cents rule, AGENTS.md §5). A `*_cents` field that
     * speaks euros is the exact class of defect this removes.
     *
     * For `photo_package` coupons, `value` / `max_items` are unused (the
     * `value` column is NOT NULL, so default it to 0).
     */
    private function normalizePhotoPackageInput(array $validated): array
    {
        if (($validated['type'] ?? null) === 'photo_package') {
            if (! isset($validated['value']) || $validated['value'] === '') {
                $validated['value'] = 0;
            }
            $validated['max_items'] = null;
        }

        return $validated;
    }

    public function store(CouponStoreRequest $request): JsonResponse
    {
        $user = auth()->user();
        $svc = app(AuthorizationService::class);
        $validated = $this->normalizePhotoPackageInput($request->validated());

        $validated['brand'] = BrandRegistry::currentId();

        if ($svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user)) {
            $validated['created_by'] = $user->id;
            unset($validated['max_uses_global']);
            $validated['active'] = true;
        }

        $this->authorizeCouponScope($validated);

        // A concurrent create (or a just-trashed row still holding the unique
        // index) must answer like the validation rule, never with a 500.
        try {
            $coupon = Coupon::create($validated);
        } catch (UniqueConstraintViolationException) {
            return response()->json([
                'success' => false,
                'error' => 'A coupon with this code already exists for this brand or in its trash.',
            ], 422);
        }

        return response()->json(['success' => true, 'coupon' => new CouponResource($coupon)], 201);
    }

    // ──────────────────────────────────────────────
    //  Admin: Update (role-aware)
    // ──────────────────────────────────────────────

    public function update(CouponUpdateRequest $request, string $id): JsonResponse
    {
        $coupon = Coupon::forCurrentBrand()->findOrFail($id);
        $this->authorizeCoupon($coupon);

        $user = auth()->user();
        $svc = app(AuthorizationService::class);
        $validated = $this->normalizePhotoPackageInput($request->validated());

        if ($svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user)) {
            unset($validated['max_uses_global']);
            $validated['active'] = true;
        }

        $this->authorizeCouponScope($validated, $coupon);

        try {
            $coupon->update($validated);
        } catch (UniqueConstraintViolationException) {
            return response()->json([
                'success' => false,
                'error' => 'A coupon with this code already exists for this brand or in its trash.',
            ], 422);
        }

        return response()->json(['success' => true, 'coupon' => new CouponResource($coupon)]);
    }

    // ──────────────────────────────────────────────
    //  Admin: Delete (role-aware, used_count check)
    // ──────────────────────────────────────────────

    public function destroy(string $id): JsonResponse
    {
        $coupon = Coupon::forCurrentBrand()->findOrFail($id);
        $this->authorizeCoupon($coupon);

        $user = auth()->user();
        $svc = app(AuthorizationService::class);

        if (! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user) && $coupon->used_count > 0) {
            return response()->json([
                'success' => false,
                'error' => 'Cannot delete a coupon that has already been used.',
            ], 422);
        }

        $coupon->deleteBy($user);

        return response()->json(['success' => true]);
    }

    // ──────────────────────────────────────────────
    //  Gallery Coupons: List + Create
    // ──────────────────────────────────────────────

    public function galleryCoupons(Request $request, string $galleryId): JsonResponse
    {
        $gallery = $this->findAndVerifyGallery($galleryId);
        $this->authorizeGalleryManage($gallery);

        $perPage = min((int) $request->query('per_page', 20), 100);

        $photographerIds = DB::table('photographer_galleries')
            ->where('gallery_id', $galleryId)
            ->pluck('user_id')
            ->toArray();

        $query = Coupon::forCurrentBrand()
            ->where(function ($q) use ($galleryId, $photographerIds) {
                $q->where(function ($sq) use ($galleryId) {
                    $sq->where('scope_type', 'gallery')
                        ->where('scope_id', $galleryId);
                })->orWhere(function ($sq) use ($galleryId) {
                    $sq->where('scope_type', 'meta_gallery')
                        ->where('scope_id', $galleryId);
                })->orWhere(function ($sq) use ($photographerIds) {
                    if (! empty($photographerIds)) {
                        $sq->where('scope_type', 'photographer')
                            ->whereIn('created_by', $photographerIds);
                    }
                });
            })
            ->orderBy('created_at', 'desc');

        $coupons = $query->paginate($perPage);
        $coupons->getCollection()->transform(fn ($c) => new CouponResource($c));

        return response()->json($coupons);
    }

    public function storeGalleryCoupon(CouponStoreRequest $request, string $galleryId): JsonResponse
    {
        $gallery = $this->findAndVerifyGallery($galleryId);
        $this->authorizeGalleryManage($gallery);

        $user = auth()->user();
        $svc = app(AuthorizationService::class);
        $validated = $this->normalizePhotoPackageInput($request->validated());

        $validated['brand'] = BrandRegistry::currentId();
        $validated['scope_type'] = 'gallery';
        $validated['scope_id'] = $galleryId;

        if ($svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user)) {
            $validated['created_by'] = $user->id;
            unset($validated['max_uses_global']);
            $validated['active'] = true;
        }

        $coupon = Coupon::create($validated);

        return response()->json(['success' => true, 'coupon' => new CouponResource($coupon)], 201);
    }

    // ──────────────────────────────────────────────
    //  GalleryGroup Coupons: List + Create
    // ──────────────────────────────────────────────

    public function groupCoupons(Request $request, string $groupId): JsonResponse
    {
        $group = GalleryGroup::findOrFail($groupId);
        $brand = BrandRegistry::currentOrDefault();

        $groupBrandValue = $group->brand instanceof Brand ? $group->brand->value : $group->brand;
        if ($group->brand !== null && $groupBrandValue !== $brand->value) {
            return response()->json(['error' => 'Not found.'], 404);
        }

        $this->authorizeGroupManage($group);

        $perPage = min((int) $request->query('per_page', 20), 100);

        $galleryIds = $group->galleries()->pluck('galleries.id')->toArray();
        $photographerIds = User::whereHas('photographerGalleryGroups', function ($q) use ($groupId) {
            $q->where('gallery_groups.id', $groupId);
        })->pluck('users.id')->toArray();

        $query = Coupon::forCurrentBrand()
            ->where(function ($q) use ($groupId, $galleryIds, $photographerIds) {
                $q->where(function ($sq) use ($groupId) {
                    $sq->where('scope_type', 'meta_gallery')
                        ->where('scope_id', $groupId);
                })->orWhere(function ($sq) use ($galleryIds) {
                    if (! empty($galleryIds)) {
                        $sq->where('scope_type', 'gallery')
                            ->whereIn('scope_id', $galleryIds);
                    }
                })->orWhere(function ($sq) use ($photographerIds) {
                    if (! empty($photographerIds)) {
                        $sq->where('scope_type', 'photographer')
                            ->whereIn('created_by', $photographerIds);
                    }
                });
            })
            ->orderBy('created_at', 'desc');

        $coupons = $query->paginate($perPage);
        $coupons->getCollection()->transform(fn ($c) => new CouponResource($c));

        return response()->json($coupons);
    }

    public function storeGroupCoupon(CouponStoreRequest $request, string $groupId): JsonResponse
    {
        $group = GalleryGroup::findOrFail($groupId);
        $brand = BrandRegistry::currentOrDefault();

        $groupBrandValue = $group->brand instanceof Brand ? $group->brand->value : $group->brand;
        if ($group->brand !== null && $groupBrandValue !== $brand->value) {
            return response()->json(['error' => 'Not found.'], 404);
        }

        $this->authorizeGroupManage($group);

        $user = auth()->user();
        $svc = app(AuthorizationService::class);
        $validated = $this->normalizePhotoPackageInput($request->validated());

        $validated['brand'] = BrandRegistry::currentId();
        $validated['scope_type'] = 'meta_gallery';
        $validated['scope_id'] = $groupId;

        if ($svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user)) {
            $validated['created_by'] = $user->id;
            unset($validated['max_uses_global']);
            $validated['active'] = true;
        }

        $coupon = Coupon::create($validated);

        return response()->json(['success' => true, 'coupon' => new CouponResource($coupon)], 201);
    }

    // ──────────────────────────────────────────────
    //  Helpers
    // ──────────────────────────────────────────────

    /**
     * Authorize the effective gallery/group scope of a generic coupon write.
     *
     * The specialized gallery/group endpoints already perform this check, but
     * the generic CRUD endpoints must not become a bypass for photographers.
     * On partial updates, validate the resulting scope rather than only fields
     * present in the request so an existing invalid scope cannot be edited
     * around the ownership guard.
     *
     * @param  array<string, mixed>  $validated
     */
    private function authorizeCouponScope(array $validated, ?Coupon $coupon = null): void
    {
        $scopeType = $coupon !== null && ! array_key_exists('scope_type', $validated)
            ? (string) $coupon->scope_type
            : ($validated['scope_type'] ?? null);
        $scopeId = $coupon !== null && ! array_key_exists('scope_id', $validated)
            ? $coupon->scope_id
            : ($validated['scope_id'] ?? null);

        if (! in_array($scopeType, ['gallery', 'meta_gallery'], true)) {
            return;
        }

        if (! is_string($scopeId) && ! is_int($scopeId)) {
            abort(422, 'Invalid coupon scope.');
        }

        $scopeId = trim((string) $scopeId);
        if ($scopeId === '') {
            abort(422, 'Invalid coupon scope.');
        }

        $user = auth()->user();
        $authorization = app(AuthorizationService::class);
        $crossBrandSuperAdmin = $user instanceof User
            && $user->brand === null
            && $authorization->isSuperAdmin($user);
        $expectedBrand = $crossBrandSuperAdmin
            ? null
            : ($user instanceof User && $user->brand !== null ? $user->brand : BrandRegistry::currentId());

        if ($scopeType === 'gallery') {
            $gallery = Gallery::find($scopeId);
            if ($gallery === null) {
                abort(404, 'Gallery not found.');
            }
            if (! $crossBrandSuperAdmin
                && ($expectedBrand === null || ! BrandRegistry::galleryTreeMatchesBrand($gallery, $expectedBrand))) {
                abort(403, 'Forbidden');
            }

            $this->authorizeGalleryManage($gallery);

            return;
        }

        $group = GalleryGroup::find($scopeId);
        if ($group === null) {
            abort(404, 'Gallery group not found.');
        }
        if (! $crossBrandSuperAdmin
            && ($expectedBrand === null || ! BrandRegistry::galleryGroupTreeMatchesBrand($group, $expectedBrand))) {
            abort(403, 'Forbidden');
        }

        $this->authorizeGroupManage($group);
    }

    private function findAndVerifyGallery(string $galleryId): Gallery
    {
        $gallery = Gallery::findOrFail($galleryId);
        $brand = BrandRegistry::currentOrDefault();

        $galleryBrandValue = $gallery->brand instanceof Brand ? $gallery->brand->value : $gallery->brand;
        if ($gallery->brand !== null && $galleryBrandValue !== $brand->value) {
            abort(404, 'Not found.');
        }

        return $gallery;
    }

    /**
     * Gallery-scoped coupons may only be managed by users who may manage the gallery.
     * The brand check alone is not sufficient (photographers must not reach foreign galleries).
     */
    private function authorizeGalleryManage(Gallery $gallery): void
    {
        if (Gate::denies('manage', $gallery)) {
            abort(403, 'Forbidden');
        }
    }

    /**
     * Group-scoped coupons may only be managed by admins or photographers assigned
     * to the group (including its subgroups) via `photographer_gallery_groups`.
     */
    private function authorizeGroupManage(GalleryGroup $group): void
    {
        $svc = app(AuthorizationService::class);
        $user = auth()->user();

        if ($svc->isSuperAdmin($user) || $svc->isAdmin($user)) {
            return;
        }

        if ($svc->isPhotographer($user)) {
            $groupIds = $user->photographerGalleryGroups()->pluck('gallery_groups.id')->toArray();
            $allGroupIds = $svc->getSubGroupIds($groupIds);

            if (in_array($group->id, $allGroupIds, true)) {
                return;
            }
        }

        abort(403, 'Forbidden');
    }
}

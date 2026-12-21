<?php

namespace App\Http\Controllers;

use App\Http\Requests\GenerateInviteRequest;
use App\Http\Requests\RedeemInviteRequest;
use App\Http\Requests\SendInviteEmailRequest;
use App\Mail\GalleryInviteMail;
use App\Models\BrowserSession;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\BrowserSessionService;
use App\Services\Auth\TransientClaims;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class InviteController extends Controller
{
    public function generate(GenerateInviteRequest $request, $galleryId)
    {
        $gallery = Gallery::findOrFail($galleryId);
        if (! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Galerie nicht gefunden.'], 404);
        }
        if (Gate::denies('manage', $gallery)) {
            return response()->json(['error' => 'Keine Berechtigung'], 403);
        }

        $validated = $request->validated();
        $token = Str::random(64);

        GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => $token,
            'name' => $validated['name'] ?? null,
            'can_edit_metadata' => $validated['can_edit_metadata'] ?? false,
        ]);

        return response()->json([
            'success' => true,
            'link' => BrandRegistry::frontendUrl().'/invite/'.$token,
        ]);
    }

    public function sendEmail(SendInviteEmailRequest $request, $galleryId)
    {
        $gallery = Gallery::findOrFail($galleryId);
        if (! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Galerie nicht gefunden.'], 404);
        }
        if (Gate::denies('manage', $gallery)) {
            return response()->json(['error' => 'Keine Berechtigung'], 403);
        }

        $validated = $request->validated();

        DB::transaction(function () use ($gallery, $validated) {
            $token = Str::random(64);

            GalleryInvite::create([
                'gallery_id' => $gallery->id,
                'token' => $token,
                'name' => $validated['name'] ?? null,
            ]);

            $link = BrandRegistry::frontendUrl().'/invite/'.$token;
            Mail::to($validated['email'])->send(new GalleryInviteMail($gallery->name, $link));
        });

        return response()->json(['success' => true]);
    }

    public function check($token)
    {
        $invite = GalleryInvite::where('token', $token)->with('gallery')->firstOrFail();
        if (! $invite->gallery || ! BrandRegistry::galleryTreeMatchesCurrent($invite->gallery)) {
            return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
        }

        return response()->json([
            'gallery_name' => $invite->gallery->name,
            'requires_password' => ! empty($invite->gallery->password_hash),
            'invite_name' => $invite->name,
        ]);
    }

    public function redeem(RedeemInviteRequest $request)
    {
        $validated = $request->validated();

        $invite = GalleryInvite::where('token', $validated['token'])->with('gallery')->firstOrFail();
        $gallery = $invite->gallery;
        if (! $gallery || ! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
        }

        if ($gallery->password_hash && ! Hash::check($validated['password'] ?? null, $gallery->password_hash)) {
            return response()->json(['error' => 'Das Galerie-Passwort ist nicht korrekt.'], 403);
        }

        $currentUser = Auth::guard('api')->user();

        $bearer = $request->bearerToken();
        // The mere presence of an Authorization header is the request's
        // credential class, even when its bearer value is empty or malformed:
        // the guard never falls back to the cookie then.
        $hasBearer = $request->headers->has('Authorization');

        // An explicit Authorization header is the request's credential even
        // when its bearer value is invalid (including a retired legacy
        // `refresh` token); the guard never falls back to the cookie then.
        // Reject instead of continuing into the anonymous branch, which would
        // overwrite the browser's existing session cookie.
        if (! $currentUser && $hasBearer) {
            return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 401);
        }

        if ($currentUser) {
            $authorization = app(AuthorizationService::class);
            if ($authorization->isReservedNullBrandActor($currentUser)) {
                return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
            }

            if (! $authorization->isTransientGuest($currentUser)
                && ! $authorization->sharesBrand($currentUser, $gallery->brand)) {
                return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
            }
        }

        $transientGalleries = [(string) $gallery->id];
        $transientMetaGalleries = $invite->can_edit_metadata ? [(string) $gallery->id] : [];

        if ($currentUser) {
            $tokens = app(AuthTokenService::class);
            $sessions = app(BrowserSessionService::class);

            // Mirror the guard's credential priority exactly: a Bearer header
            // is the machine identity of this request, so the browser cookie
            // is neither read nor rotated then. Only a cookie-authenticated
            // request resolves a browser session.
            $browserSession = $hasBearer ? null : $sessions->currentSession($request);

            // Claims come from the presented browser session or, for a
            // machine client, from the bearer token's abilities. They are
            // never trusted at face value: sanitizeTransientClaims()
            // revalidates every grant against live invite state
            // (D-39/D-44, FINAL-6).
            $claims = $browserSession instanceof BrowserSession
                ? $sessions->claims($browserSession)
                : $tokens->claimsOf($bearer);

            $inviteId = (string) $invite->getKey();
            $existingInvites = $claims->transientInvites;
            $existingInvites[$inviteId] = [
                'gallery_ids' => [(string) $gallery->getKey()],
                'meta_gallery_ids' => $invite->can_edit_metadata ? [(string) $gallery->getKey()] : [],
            ];

            $sanitized = app(AuthorizationService::class)->sanitizeTransientClaims([
                'transient_galleries' => array_values(array_unique([
                    ...$claims->transientGalleries,
                    ...$transientGalleries,
                ])),
                'transient_meta_galleries' => array_values(array_unique([
                    ...$claims->transientMetaGalleries,
                    ...$transientMetaGalleries,
                ])),
                'transient_invites' => $existingInvites,
                'transient_invite_ids' => array_values(array_unique([
                    ...$claims->transientInviteIds,
                    $inviteId,
                ])),
            ], true);

            $merged = new TransientClaims(
                guestId: $claims->guestId,
                guestName: $claims->guestName,
                transientInviteIds: $sanitized['transient_invite_ids'],
                transientGalleries: $sanitized['transient_galleries'],
                transientMetaGalleries: $sanitized['transient_meta_galleries'],
                transientInvites: $sanitized['transient_invites'],
            );

            if ($browserSession instanceof BrowserSession) {
                // A new grant is a privilege change: merge it and rotate the
                // session id so the pre-grant id cannot be replayed. Merge,
                // revalidation and rotation share one transaction, so a
                // concurrently revoked session yields no successor.
                $rotated = $sessions->rotateWithClaims($browserSession, $merged);
                if ($rotated === null) {
                    return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 401);
                }

                return $this->respondWithBrowserSession(
                    $rotated,
                    ['full_path' => $gallery->full_path],
                );
            }

            // Machine client (Bearer): a browser session cookie would be
            // useless to it. Write the merged grants back onto the presented
            // token instead, so the same Bearer credential stays usable.
            if (! is_string($bearer) || $bearer === '' || ! $tokens->replaceClaims($bearer, $merged)) {
                return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 401);
            }

            return response()->json([
                'success' => true,
                'full_path' => $gallery->full_path,
            ]);
        }

        // Anonymous Guest
        $guestName = $invite->name ?? $validated['name'] ?? 'Gast';
        $guestEmail = $validated['email'] ?? null;
        $guestId = (string) Str::uuid();

        if ($guestEmail) {
            $realUser = User::query()->matchingEmail($guestEmail)->first();
            if ($realUser) {
                return response()->json(['error' => 'Diese E-Mail gehört bereits zu einem Konto. Bitte melde dich über SSO an.'], 403);
            }
        }

        // The guest is DB-less; the session's `guest_id` keeps every lookup
        // out of the users table (D-73).
        $claims = new TransientClaims(
            guestId: $guestId,
            guestName: $guestName,
            transientInviteIds: [(string) $invite->getKey()],
            transientGalleries: $transientGalleries,
            transientMetaGalleries: $transientMetaGalleries,
        );
        $guest = new User;
        $guest->id = null;
        $guest->name = $guestName;
        $guest->guest_id = $guestId;

        return $this->respondWithBrowserSession(
            app(BrowserSessionService::class)->create($guest, BrowserSessionService::AUTH_LEVEL_INVITE, $claims),
            ['full_path' => $gallery->full_path],
        );
    }

    public function index($galleryId)
    {
        $gallery = Gallery::findOrFail($galleryId);
        if (! BrandRegistry::galleryTreeMatchesCurrent($gallery)) {
            return response()->json(['error' => 'Galerie nicht gefunden.'], 404);
        }
        if (Gate::denies('manage', $gallery)) {
            return response()->json(['error' => 'Keine Berechtigung'], 403);
        }

        return response()->json(GalleryInvite::where('gallery_id', $galleryId)->orderBy('id', 'desc')->get());
    }

    public function update(Request $request, $id)
    {
        $invite = GalleryInvite::with('gallery')->findOrFail($id);
        if (! $invite->gallery || ! BrandRegistry::galleryTreeMatchesCurrent($invite->gallery)) {
            return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
        }
        if (Gate::denies('manage', $invite->gallery)) {
            return response()->json(['error' => 'Keine Berechtigung'], 403);
        }
        $request->validate(['name' => 'nullable|string|max:255']);
        $invite->update(['name' => $request->name]);

        return response()->json(['success' => true]);
    }

    public function destroy($id)
    {
        $invite = GalleryInvite::with('gallery')->findOrFail($id);
        if (! $invite->gallery || ! BrandRegistry::galleryTreeMatchesCurrent($invite->gallery)) {
            return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
        }
        if (Gate::denies('manage', $invite->gallery)) {
            return response()->json(['error' => 'Keine Berechtigung'], 403);
        }

        GalleryInvite::destroy($id);

        $tokens = app(AuthTokenService::class);
        // Mirror the access window so a still-valid token that carries this
        // invite is refused while its credential can be used (D-76). This is a
        // cache marker only: AuthorizationService::isInviteActive() also checks
        // the database after the marker expires, so the revocation is not
        // solely bounded by this TTL.
        $ttl = max(1, $tokens->accessTtlMinutes());
        // The same marker is checked for guest_invite_id and registered
        // transient_invite_ids. It is intentionally independent of the token
        // subject so one invite can be revoked for every issued session.
        Cache::put('blacklisted_invite_'.$id, true, now()->addMinutes($ttl));

        return response()->json(['success' => true]);
    }
}

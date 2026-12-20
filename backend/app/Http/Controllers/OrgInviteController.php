<?php

namespace App\Http\Controllers;

use App\Enums\Brand;
use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Mail\OrgInviteMail;
use App\Models\BrowserSession;
use App\Models\Org;
use App\Models\OrgInvite;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\AuthorizationService;
use App\Services\OrgDefaultRolePolicy;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class OrgInviteController extends Controller
{
    use EnforcesBrandIsolation;

    public function invite(Request $request, $orgId)
    {
        $user = auth('api')->user();

        // `orgs.id` is a UUID column. A malformed route parameter cannot name
        // an org, so it keeps the existing 404 contract instead of reaching the
        // database and failing with SQLSTATE 22P02.
        if (! is_string($orgId) || ! Str::isUuid($orgId)) {
            abort(404);
        }

        $org = Org::findOrFail($orgId);

        if ($this->brandValue($org) === null) {
            return response()->json(['error' => 'Keine Berechtigung, Nutzer in diese Organisation einzuladen.'], 403);
        }

        // Scoped Policy: Nur Admins oder Org-Admin DES Org dürfen einladen
        $svc = app(AuthorizationService::class);
        if (! $svc->isAdmin($user) && ! ($svc->isOrgAdmin($user) && $user->org_id === $orgId)) {
            return response()->json(['error' => 'Keine Berechtigung, Nutzer in diese Organisation einzuladen.'], 403);
        }

        // Brand isolation: a brand-bound actor may only invite into orgs of their own brand.
        if ($this->isBrandMismatch($user, $org)) {
            return response()->json(['error' => 'Keine Berechtigung, Nutzer in diese Organisation einzuladen.'], 403);
        }

        $request->validate([
            'email' => 'required|email',
            'send_email' => 'nullable|boolean',
        ]);

        $token = Str::random(64);

        $invite = OrgInvite::create([
            'email' => $request->email,
            'org_id' => $org->id,
            'token' => $token,
            'expires_at' => now()->addDays(7),
        ]);

        $orgBrand = $org->brand instanceof Brand ? $org->brand : BrandRegistry::currentOrDefault();
        $link = BrandRegistry::frontendUrl($orgBrand).'/org-invite/'.$token;

        // A link-only invite is still created by a human in the domain UI; it
        // simply has no delivery channel. The default keeps the old behaviour.
        if ($request->boolean('send_email', true)) {
            Mail::to($request->email)->queue(new OrgInviteMail($org->name, $link));
        }

        return response()->json([
            'success' => true,
            'link' => $link,
            'invite' => [
                'id' => (string) $invite->getKey(),
                'email' => (string) $invite->email,
                'org_id' => (string) $invite->org_id,
                'expires_at' => $invite->expires_at?->toISOString(),
            ],
        ]);
    }

    public function check($token)
    {
        $invite = OrgInvite::where('token', $token)
            ->with('org')
            ->firstOrFail();

        // Org invite links are host-bound. A legacy null/foreign org must not
        // be redeemed merely because its token is still present in the table.
        if (! $invite->org || ! BrandRegistry::resourceMatchesCurrent($invite->org->brand)) {
            return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
        }

        if ($invite->expires_at === null || $invite->expires_at->lte(now())) {
            return response()->json([
                'expired' => true,
                'expires_at' => $invite->expires_at?->toISOString(),
            ], 410);
        }

        return response()->json([
            'org_name' => $invite->org->name,
            'email' => $invite->email,
            'expires_at' => $invite->expires_at?->toISOString(),
        ]);
    }

    public function redeem(Request $request)
    {
        $user = auth('api')->user();

        // The mere presence of an Authorization header is the request's
        // credential class, even when its bearer value is empty or malformed:
        // the guard never falls back to the cookie then. Do not let such a
        // request continue into the anonymous redemption branch, which would
        // overwrite the browser's existing session cookie.
        $hasBearer = $request->headers->has('Authorization');

        if (! $user && $hasBearer) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        // A transient guest is a DB-less identity rebuilt from a gallery
        // invite; it has no persisted account that could switch organizations.
        // Treat it exactly like an anonymous redeemer (name + privacy consent,
        // no actor brand check), but remember its browser session so a
        // successful redemption can revoke it instead of leaving a replayable
        // guest session alive.
        $isTransientGuest = $user !== null && app(AuthorizationService::class)->isTransientGuest($user);

        // A Bearer credential never redeems an org invite: the resulting
        // credential is a browser session, which a Bearer client cannot use,
        // and the guard's token would keep the guest identity. Same class
        // boundary as the anonymous+Bearer 401 above; no session cookie is
        // ever written for a Bearer request.
        if ($hasBearer && $isTransientGuest) {
            return response()->json([
                'error' => 'Diese Einladung kann nur in der Browser-Sitzung eingelöst werden.',
            ], 403);
        }

        $guestSession = null;
        if ($isTransientGuest) {
            $guestSession = app(BrowserSessionService::class)->currentSession($request);
            $user = null;
        }

        if ($user) {
            $request->validate([
                'token' => 'required|string',
                'accept_privacy' => 'required|accepted',
            ]);
        } else {
            $request->validate([
                'token' => 'required|string',
                'name' => 'required|string|max:255',
                'accept_privacy' => 'required|accepted',
            ]);
        }

        $invite = OrgInvite::where('token', $request->token)
            ->where('expires_at', '>', now())
            ->with('org')
            ->firstOrFail();

        // A legacy org without a concrete brand is not a valid invite target.
        // Resolve the brand before any user row is created; never copy NULL
        // into a new non-Super-Admin account.
        $inviteBrand = $this->brandValue($invite->org);
        if (! $invite->org || $inviteBrand === null || ! BrandRegistry::resourceMatchesCurrent($inviteBrand)) {
            return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
        }

        // Brand isolation: the invite belongs to the org of a specific brand. A
        // brand-bound actor may only redeem an invite of their own brand — this
        // also blocks a brand-bound actor from being flipped to cross-brand via a
        // brand-less org invite. A trusted null-brand Super-Admin may act across
        // brands (magic-link trust: holding the token is the credential).
        if ($user && $this->isBrandMismatch($user, $invite->org)) {
            return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
        }

        $isAuthenticatedUser = $user !== null;
        $authenticatedUserId = $user?->getKey();

        return DB::transaction(function () use ($request, $invite, $isAuthenticatedUser, $authenticatedUserId, $hasBearer, $guestSession) {
            // Keep the same org -> user lock order as membership sync. Accepting
            // this invite is explicit consent to switch organizations.
            $org = Org::query()->whereKey($invite->org_id)->lockForUpdate()->first();
            if (! $org) {
                return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
            }

            $invite = OrgInvite::query()
                ->whereKey($invite->getKey())
                ->where('token', $request->token)
                ->where('expires_at', '>', now())
                ->lockForUpdate()
                ->first();
            if (! $invite) {
                return response()->json(['error' => 'Einladung nicht gefunden.'], 404);
            }
            $invite->setRelation('org', $org);

            $inviteBrand = $this->brandValue($org);
            if ($inviteBrand === null || ! BrandRegistry::resourceMatchesCurrent($inviteBrand)) {
                return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
            }

            if ($isAuthenticatedUser) {
                $user = User::query()
                    ->whereKey($authenticatedUserId)
                    ->lockForUpdate()
                    ->first();
                if (! $user) {
                    return response()->json(['error' => 'Unauthenticated'], 401);
                }

                if ($this->isBrandMismatch($user, $org)) {
                    return response()->json(['error' => 'Keine Berechtigung für diese Einladung.'], 403);
                }
            } else {
                // The invite issuer sees this link too, so it must never be an
                // impersonation credential for an existing account: an
                // anonymous or transient guest with an account for the invite
                // e-mail is refused before anything is modified or consumed.
                // The account has to authenticate first (the authenticated
                // branch above is the only org-switch path for it).
                $existing = User::query()
                    ->matchingEmail($invite->email)
                    ->lockForUpdate()
                    ->first();

                if ($existing) {
                    return response()->json([
                        'error' => 'Für diese E-Mail besteht bereits ein Konto. Bitte melde dich an und öffne die Einladung erneut.',
                    ], 409);
                }

                // The invite token is the credential: it opens the session
                // below, so no password is set or needed here. Accounts stay
                // passwordless like every SSO/activation account.
                $user = User::create([
                    'name' => $request->name,
                    'email' => $invite->email,
                    'brand' => $inviteBrand,
                ]);
            }

            $sameOrg = (string) $user->org_id === (string) $org->id;
            if (! $sameOrg) {
                $defaultRolePolicy = app(OrgDefaultRolePolicy::class);

                // Remove the previous organization's delegated authority before
                // changing org_id, then grant only the destination default role.
                $defaultRolePolicy->assignRoleForNewAssignment($user, $org);
                $user->org_id = $org->id;
                $user->brand = $inviteBrand;
                $user->save();
            }

            // Token consumption follows every validation and membership write,
            // so a rejected brand-bound redemption leaves it available.
            $invite->delete();

            if ($isAuthenticatedUser) {
                $response = response()->json(['success' => true]);

                if (! $hasBearer) {
                    $sessions = app(BrowserSessionService::class);
                    $session = $sessions->currentSession($request);

                    // The cookie is this request's credential: the privilege
                    // change is only complete once the browser holds a rotated
                    // session id. If the session vanished or lost its rotation
                    // race, abort the transaction instead of committing the org
                    // switch and invite consumption without a usable credential.
                    $rotated = $session instanceof BrowserSession ? $sessions->rotate($session) : null;
                    if ($rotated === null) {
                        abort(401, 'Unauthenticated');
                    }

                    $response->withCookie($sessions->sessionCookie($rotated['plain']));
                }

                // A Bearer client needs no new credential: org roles are live
                // DB queries (D-78), so its existing token already reflects
                // the new membership on the next request.
                return $response;
            }

            $sessions = app(BrowserSessionService::class);
            // The guest session that redeemed this invite is replaced by a
            // fresh registered-user session; leaving it valid would keep a
            // replayable guest session alive. Only when the cookie really is
            // this request's credential.
            if (! $hasBearer) {
                if ($guestSession instanceof BrowserSession) {
                    // Consume the guest session atomically: if a concurrent
                    // request already rotated it, abort instead of committing
                    // the invite while its successor stays replayable.
                    if (! $sessions->revokeIfLive($guestSession)) {
                        abort(401, 'Unauthenticated');
                    }
                } else {
                    $sessions->revokeFromRequest($request);
                }
            }

            return $this->respondWithBrowserSession(
                $sessions->create($user, BrowserSessionService::AUTH_LEVEL_ORG_INVITE),
            );
        });
    }
}

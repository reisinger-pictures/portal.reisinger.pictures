<?php

namespace App\Services;

use App\Enums\AutoJoinPolicy;
use App\Models\Org;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;

/**
 * Deferred domain auto-join after a login path has proven e-mail ownership.
 *
 * Both passwordless entry paths call this: the activation link (one-time
 * token) and the SSO callback (verified IdP claim). Keeping it in one service
 * is what makes their behaviour identical instead of merely documented as
 * identical.
 */
class DeferredAutoJoin
{
    public function apply(User $user): User
    {
        $emailParts = explode('@', $user->email);
        $domain = $emailParts[1] ?? null;
        $org = $domain ? Org::query()->matchingDomain($domain)->first() : null;
        $orgBrandMatches = $org && BrandRegistry::resourceMatchesCurrent($org->brand);
        if (! $org || ! $orgBrandMatches || $org->auto_join_policy !== AutoJoinPolicy::IMMEDIATE || $user->org_id) {
            return $user;
        }

        return DB::transaction(function () use ($org, $user): User {
            // Match membership-sync lock order and re-check the user under
            // lock: another explicit join may have assigned an org after this
            // request first read the account.
            $lockedOrg = Org::query()->whereKey($org->getKey())->lockForUpdate()->first();
            $lockedUser = User::query()->whereKey($user->getKey())->lockForUpdate()->firstOrFail();

            if (! $lockedOrg
                || ! BrandRegistry::resourceMatchesCurrent($lockedOrg->brand)
                || $lockedOrg->auto_join_policy !== AutoJoinPolicy::IMMEDIATE
                || $lockedUser->org_id !== null) {
                return $lockedUser;
            }

            app(OrgDefaultRolePolicy::class)->assignRoleForNewAssignment($lockedUser, $lockedOrg);

            // Inherit flatrate settings from org
            if ($lockedOrg->default_flatrate_level) {
                $lockedUser->flatrate_level = $lockedOrg->default_flatrate_level;
            }
            if ($lockedOrg->can_purchase_upgrades) {
                $lockedUser->can_purchase_upgrades = true;
            }

            $lockedUser->org_id = $lockedOrg->id;
            $lockedUser->save();

            return $lockedUser;
        });
    }
}

<?php

namespace App\Services;

use App\Models\User;
use Illuminate\Http\Exceptions\HttpResponseException;

class CheckoutEligibilityService
{
    public function assertImmediateCheckoutAllowed(User $user): void
    {
        // Only the account age gates immediate checkout. A password is no
        // longer evidence of activation: SSO and activation-link accounts are
        // deliberately passwordless, and every account-creation path proves
        // e-mail ownership (IdP claim, activation link or invite token).
        if ($user->created_at === null) {
            throw $this->denied();
        }

        $minimumAgeHours = max(0, (int) config('checkout.new_account_hours', 24));
        if ($user->created_at->isAfter(now()->subHours($minimumAgeHours))) {
            throw $this->denied();
        }
    }

    private function denied(): HttpResponseException
    {
        // The message must not promise a retry in minutes: the policy is
        // CHECKOUT_NEW_ACCOUNT_HOURS (24 hours by default), so "later"
        // is the only honest wording.
        return new HttpResponseException(response()->json([
            'error' => 'Der Account ist noch nicht lange genug aktiviert. Bitte versuche den Checkout später erneut.',
        ], 403));
    }
}

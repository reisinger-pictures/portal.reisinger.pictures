<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Support\EmailNormalizer;
use Illuminate\Http\Request;

/**
 * E2E-only session bootstrap: the password login is gone, so browser tests
 * open a real browser session for an existing fixture user by e-mail.
 * Registered only in local/testing environments (see routes/api.php) and never
 * in production.
 */
class E2ETestAuthController extends Controller
{
    public function login(Request $request)
    {
        abort_unless(app()->environment('local', 'testing'), 404);

        $data = $request->validate([
            'email' => 'required|email',
        ]);

        $user = User::query()
            ->matchingEmail(EmailNormalizer::normalize($data['email']))
            ->first();

        if (! $user) {
            return response()->json(['error' => 'E2E user not found.'], 401);
        }

        $sessions = app(BrowserSessionService::class);

        return $this->respondWithBrowserSession(
            $sessions->create($user, BrowserSessionService::AUTH_LEVEL_E2E),
        );
    }
}

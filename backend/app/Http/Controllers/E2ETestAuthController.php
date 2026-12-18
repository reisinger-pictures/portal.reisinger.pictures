<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Support\EmailNormalizer;
use Illuminate\Http\Request;

/**
 * E2E-only session bootstrap: the password login is gone, so browser tests
 * open a real session for an existing fixture user by e-mail. Registered only
 * in local/testing environments (see routes/api.php) and never in production.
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

        $tokens = app(AuthTokenService::class);

        return $this->respondWithTokens(
            $tokens->issue($user),
            $tokens->issueRefresh($user),
        );
    }
}

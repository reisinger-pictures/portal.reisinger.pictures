<?php

namespace App\Http\Controllers;

use App\Models\MagicLink;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\DeferredAutoJoin;
use App\Services\MagicLinkService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Two-step exchange of a magic-link entry token for a browser session
 * (issue #487).
 *
 * `validate` is the GET the mailed link lands on: it only checks the token and
 * binds it to this browser through the `rp_magic_tx` transaction cookie, so a
 * scanner or prefetch cannot burn the link. `consume` is the explicit POST
 * that claims the token once and opens the opaque `rp_session` (#486).
 *
 * Every rejection answers with the same 400 body: unknown, expired, consumed,
 * wrong transaction, system admin, foreign brand and reserved null brand are
 * deliberately indistinguishable.
 */
class MagicLinkController extends Controller
{
    private const GENERIC_ERROR = 'Der Anmelde-Link ist ungültig oder abgelaufen.';

    public function __construct(private readonly MagicLinkService $magicLinks) {}

    public function validate(Request $request): JsonResponse
    {
        $token = $request->query('token');

        if (! is_string($token) || $token === '') {
            return $this->rejection();
        }

        $transaction = $this->magicLinks->beginTransaction($token);
        if ($transaction === null) {
            return $this->rejection();
        }

        return response()->json([
            'valid' => true,
            'purpose' => $transaction['purpose'],
        ])
            ->withCookie($transaction['cookie'])
            ->header('Cache-Control', 'no-store');
    }

    public function consume(Request $request): JsonResponse
    {
        $token = $request->input('token');

        if (! is_string($token) || $token === '') {
            return $this->rejection();
        }

        $transaction = $request->cookie(MagicLinkService::TRANSACTION_COOKIE);
        $sessions = app(BrowserSessionService::class);

        // One transaction from claim to session row: a failure after the
        // claim must not leave a consumed token without its session.
        $created = DB::transaction(function () use ($token, $transaction, $sessions): ?array {
            $link = $this->magicLinks->consume(
                $token,
                is_string($transaction) ? $transaction : null,
            );

            if (! $link instanceof MagicLink || ! $link->resolvedUser instanceof User) {
                return null;
            }

            $user = app(DeferredAutoJoin::class)->apply($link->resolvedUser);

            // Opening a session through a one-time token replaces every
            // earlier session of the account; the new one is the only survivor.
            $sessions->revokeAll($user);

            $created = $sessions->create($user, BrowserSessionService::AUTH_LEVEL_ACTIVATION);
            $this->magicLinks->attributeSession($link, $created['session']);

            return $created;
        });

        if ($created === null) {
            return $this->rejection();
        }

        return $this->respondWithBrowserSession($created, ['redirect' => '/'])
            ->withCookie($this->magicLinks->forgetTransactionCookie())
            ->header('Cache-Control', 'no-store');
    }

    private function rejection(): JsonResponse
    {
        return response()->json(['error' => self::GENERIC_ERROR], 400)
            ->header('Cache-Control', 'no-store');
    }
}

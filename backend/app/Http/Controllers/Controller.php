<?php

namespace App\Http\Controllers;

use App\Models\BrowserSession;
use App\Services\Auth\BrowserSessionService;

abstract class Controller
{
    /**
     * Attach the opaque browser session cookie and the standard session body.
     *
     * @param  array{plain: string, session: BrowserSession}  $created
     * @param  array<string, mixed>  $additionalData
     */
    protected function respondWithBrowserSession(array $created, array $additionalData = [])
    {
        $session = $created['session'];
        $expiresIn = max(0, $session->idle_expires_at->getTimestamp() - now()->getTimestamp());

        return response()->json(array_merge([
            'success' => true,
            'expires_in' => $expiresIn,
        ], $additionalData))
            ->withCookie(app(BrowserSessionService::class)->sessionCookie($created['plain']));
    }
}

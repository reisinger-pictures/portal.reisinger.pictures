<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Browser-session-only routes for MCP credential administration (D-139).
 *
 * A Bearer credential may list and revoke MCP tokens, but it must not mint
 * an independent successor: issuing, updating or revealing the secret of an
 * MCP token is reserved for the browser session. Otherwise a leaked Bearer
 * token could bootstrap a second, long-lived MCP credential that survives its
 * own revocation.
 *
 * The check is header-presence only and fails closed: any Authorization
 * header is refused, whether its bearer value is valid or not. It is applied
 * per route, not globally.
 */
final class BrowserSessionOnly
{
    public function handle(Request $request, Closure $next): Response
    {
        if ($request->headers->has('Authorization')) {
            return response()->json([
                'error' => 'MCP-Zugangsdaten können nur in der Browser-Sitzung verwaltet werden. Bitte melde dich im Browser an.',
            ], 403);
        }

        return $next($request);
    }
}

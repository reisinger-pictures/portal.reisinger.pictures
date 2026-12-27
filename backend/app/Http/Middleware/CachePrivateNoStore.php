<?php

namespace App\Http\Middleware;

use App\Support\BearerRouteCachePolicy;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class CachePrivateNoStore
{
    public function handle(Request $request, Closure $next): Response
    {
        return BearerRouteCachePolicy::applyHeader($next($request));
    }
}

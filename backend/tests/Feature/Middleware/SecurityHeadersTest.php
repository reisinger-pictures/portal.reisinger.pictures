<?php

namespace Tests\Feature\Middleware;

use Tests\TestCase;

class SecurityHeadersTest extends TestCase
{
    public function test_api_response_includes_security_headers(): void
    {
        // The /up health route is a simple public route to inspect headers.
        $response = $this->getJson('/up');

        $response->assertHeader('X-Content-Type-Options', 'nosniff');
        // SAMEORIGIN still blocks third-party framing; the portal's own SPA
        // needs same-origin framing for its EA document/PDF previews.
        $response->assertHeader('X-Frame-Options', 'SAMEORIGIN');
        $response->assertHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
}

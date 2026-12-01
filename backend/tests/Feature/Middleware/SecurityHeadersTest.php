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

        // Boundary: this proves the BACKEND emits exactly one SAMEORIGIN header.
        // The second header in the production incident was added by Caddy at the
        // edge, so this PHPUnit test cannot detect that conflict; the static
        // check in scripts/check-csp-policy.sh covers the edge declaration.
        $frameOptions = $response->headers->all('X-Frame-Options');
        $this->assertCount(1, $frameOptions, 'The backend must emit exactly one X-Frame-Options header.');
        $this->assertSame('SAMEORIGIN', $frameOptions[0]);

        $response->assertHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
}

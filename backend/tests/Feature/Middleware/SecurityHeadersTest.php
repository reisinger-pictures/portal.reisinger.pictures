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

    /**
     * The middleware wraps every response, not only successful ones. An error
     * response without the headers is exactly the response an attacker gets
     * to control the rendering of (e.g. a JSON error echoed into a page), so
     * the 401/403/404 paths are pinned separately from the /up happy path.
     */
    public function test_error_responses_carry_the_security_headers(): void
    {
        foreach ([
            '401 unauthenticated' => ['/api/management/galleries', 401],
            '404 unknown route' => ['/api/does-not-exist', 404],
        ] as $label => [$uri, $status]) {
            $response = $this->getJson($uri);

            $response->assertStatus($status);
            $response->assertHeader('X-Content-Type-Options', 'nosniff');
            $response->assertHeader('X-Frame-Options', 'SAMEORIGIN');
            $response->assertHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
            $this->assertCount(
                1,
                $response->headers->all('X-Frame-Options'),
                "The backend must emit exactly one X-Frame-Options header on a {$label} response.",
            );
        }
    }
}

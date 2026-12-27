<?php

namespace App\Http\Middleware;

use App\Services\Auth\BrowserSessionService;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;

class ProtectApiMutations
{
    private const CSRF_COOKIE = 'XSRF-TOKEN';

    private const CSRF_HEADER = 'X-XSRF-TOKEN';

    /**
     * Credential-bearing public endpoints whose responses must never be cached.
     *
     * @var list<string>
     */
    private const NO_STORE_MUTATION_PATHS = [
        'api/contracts/join/*',
        'api/contracts/sign/*',
        'api/mcp',
        'api/mcp/*',
    ];

    /**
     * Server-to-server callbacks: no browser, no cookie, no CSRF token. They
     * authenticate themselves — the FTP event by its shared secret, Mollie by
     * re-reading the payment with the server credential.
     *
     * @var array<int, string>
     */
    private const TRUSTED_INGRESS_PATHS = [
        'api/webhooks/mollie',
        'api/internal/ftp/upload-event',
    ];

    /**
     * Paths whose provider posts a form body instead of JSON. Mollie's classic
     * webhook sends `application/x-www-form-urlencoded` with a single `id`,
     * which the JSON/multipart boundary rejects with 415 — measured on a real
     * test payment whose webhook Mollie retried and gave up on.
     *
     * @var array<int, string>
     */
    private const FORM_ENCODED_PATHS = [
        'api/webhooks/mollie',
    ];

    /** @var array<int, string> */
    private const MULTIPART_PATHS = [
        'api/management/upload',
        'api/management/ea/documents',
        // #183: derselbe Multipart-Upload, nur mit der Prüfung im selben Request.
        'api/management/ea/documents/ocr',
        // D-132: derselbe authentifizierte Multipart-Upload wie bei den
        // Dokumenten selbst — Klassifikation und manuelle Rechnungsübernahme.
        'api/management/ea/documents/intake/*',
        'api/management/ea/documents/*/signed',
        // #311: gleicher Multipart-Upload wie der Dokumentpfad, nur ohne ID.
        'api/management/ea/documents/monthly-signed',
        'api/management/ea/entries/import',
        'api/management/settings/watermark',
        // #344: public, token-scoped identity upload (multipart FormData).
        'api/contracts/sign/*/identity-document',
        // #351: staff upload of a customer-level identity document.
        'api/management/customers/*/identity-document',
        'api/management/invoices/extract-offer',
        // Wave 5b: the one-time signed upload link accepts the file body only.
        'api/mcp/files/upload',
        'api/model-registration/*',
        'api/model-profil/*',
    ];

    public function handle(Request $request, Closure $next): Response
    {
        if (! $request->is('api/*')) {
            return $next($request);
        }

        if ($this->isUnsafeMethod($request)) {
            if (! $this->hasAllowedMutationContentType($request)) {
                return $this->mutationError($request, ['error' => 'Unsupported mutation content type.'], 415);
            }

            $isTrustedIngress = $this->matchesPath($request, self::TRUSTED_INGRESS_PATHS);

            if (! $isTrustedIngress && ! $this->hasAllowedOrigin($request)) {
                return $this->mutationError($request, ['error' => 'Cross-origin mutation rejected.'], 403);
            }

            if (! $isTrustedIngress && $this->hasSessionCookie($request) && ! $this->hasValidCsrfToken($request)) {
                return $this->mutationError($request, ['error' => 'CSRF token missing or invalid.'], 403);
            }
        }

        $response = $next($request);
        $response->headers->setCookie($this->csrfCookie($request, $response));

        return $response;
    }

    /**
     * Global mutation-boundary rejections occur before route middleware, so
     * apply the route's cache policy here without changing other API responses.
     *
     * @param  array<string, string>  $body
     */
    private function mutationError(Request $request, array $body, int $status): Response
    {
        $response = response()->json($body, $status);
        foreach (self::NO_STORE_MUTATION_PATHS as $path) {
            if (! $request->is($path)) {
                continue;
            }

            $response->headers->set('Cache-Control', 'private, no-store');
            break;
        }

        return $response;
    }

    private function isUnsafeMethod(Request $request): bool
    {
        return ! in_array($request->getMethod(), ['GET', 'HEAD', 'OPTIONS'], true);
    }

    private function hasAllowedMutationContentType(Request $request): bool
    {
        $contentType = strtolower(trim(explode(';', (string) $request->header('Content-Type'), 2)[0]));
        if ($contentType === '') {
            // The boundary governs what a body may be, not whether one exists.
            // A request without a body cannot submit a form — DELETE and the
            // zero-payload POSTs are body-less by design — so it is allowed
            // only while it really carries nothing.
            return trim((string) $request->getContent()) === '';
        }

        if ($contentType === 'application/json') {
            return true;
        }

        if ($contentType === 'application/x-www-form-urlencoded') {
            return $this->matchesPath($request, self::FORM_ENCODED_PATHS);
        }

        if ($contentType !== 'multipart/form-data') {
            return false;
        }

        foreach (self::MULTIPART_PATHS as $path) {
            if ($request->is($path)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<int, string>  $paths
     */
    private function matchesPath(Request $request, array $paths): bool
    {
        foreach ($paths as $path) {
            if ($request->is($path)) {
                return true;
            }
        }

        return false;
    }

    private function hasAllowedOrigin(Request $request): bool
    {
        $hasOrigin = $request->headers->has('Origin');
        $hasReferer = $request->headers->has('Referer');

        if (! $hasOrigin && ! $hasReferer) {
            // Browser cookie credentials never get a missing-origin exception.
            // Cookie-less CLI, bearer-token, and token-link callers may omit it.
            $fetchSite = strtolower(trim((string) $request->header('Sec-Fetch-Site', '')));

            return ! $this->hasSessionCookie($request)
                && ($fetchSite === '' || $fetchSite === 'same-origin');
        }

        $allowedOrigins = array_values(array_filter([
            $this->originFromUrl($request->getSchemeAndHttpHost(), true),
            $this->originFromUrl((string) config('app.frontend_url', ''), true),
        ]));

        if ($hasOrigin) {
            $origin = $this->originFromUrl((string) $request->header('Origin'), true);
            if ($origin === null || ! in_array($origin, $allowedOrigins, true)) {
                return false;
            }
        }

        if ($hasReferer) {
            $refererOrigin = $this->originFromUrl((string) $request->header('Referer'), false);
            if ($refererOrigin === null || ! in_array($refererOrigin, $allowedOrigins, true)) {
                return false;
            }
        }

        $fetchSite = strtolower(trim((string) $request->header('Sec-Fetch-Site', '')));

        return $fetchSite === '' || $fetchSite === 'same-origin';
    }

    private function originFromUrl(string $url, bool $strictOrigin): ?string
    {
        $parts = parse_url($url);
        if (! is_array($parts)
            || ! isset($parts['scheme'], $parts['host'])
            || ! in_array(strtolower((string) $parts['scheme']), ['http', 'https'], true)
            || isset($parts['user'])
            || isset($parts['pass'])) {
            return null;
        }

        if ($strictOrigin && (isset($parts['path']) && ! in_array($parts['path'], ['', '/'], true)
            || isset($parts['query'])
            || isset($parts['fragment']))) {
            return null;
        }

        $scheme = strtolower((string) $parts['scheme']);
        $host = rtrim(strtolower((string) $parts['host']), '.');
        if ($host === '') {
            return null;
        }

        $port = $parts['port'] ?? null;
        if (($scheme === 'http' && $port === 80) || ($scheme === 'https' && $port === 443)) {
            $port = null;
        }

        return $scheme.'://'.$host.($port === null ? '' : ':'.$port);
    }

    private function hasSessionCookie(Request $request): bool
    {
        return $request->hasCookie(app(BrowserSessionService::class)->cookieName());
    }

    /**
     * The session hash the CSRF token is bound to.
     *
     * A presented `rp_session` cookie binds the token to its SHA-256 hash, so
     * a token minted for one session cannot be replayed with another. Without
     * a session cookie the binding is the empty string (pre-login requests,
     * public mutations).
     */
    private function sessionBinding(Request $request): string
    {
        $cookie = $request->cookie(app(BrowserSessionService::class)->cookieName());

        return is_string($cookie) && $cookie !== ''
            ? BrowserSessionService::hashSecret($cookie)
            : '';
    }

    private function hasValidCsrfToken(Request $request): bool
    {
        $cookieToken = $request->cookie(self::CSRF_COOKIE);
        $headerToken = $request->header(self::CSRF_HEADER);

        return is_string($cookieToken)
            && is_string($headerToken)
            && hash_equals($cookieToken, $headerToken)
            && $this->isSignedCsrfTokenValid($cookieToken, $this->sessionBinding($request));
    }

    private function isSignedCsrfTokenValid(string $token, string $binding): bool
    {
        $key = $this->csrfSigningKey();
        if ($key === null || ! preg_match('/\A([0-9]{10})\.([a-f0-9]{64})\.([a-f0-9]{64})\z/D', $token, $matches)) {
            return false;
        }

        $expiresAt = (int) $matches[1];
        if ($expiresAt <= time()) {
            return false;
        }

        $expectedSignature = hash_hmac('sha256', $matches[1].'.'.$matches[2].'.'.$binding, $key);

        return hash_equals($expectedSignature, $matches[3]);
    }

    private function csrfSigningKey(): ?string
    {
        $key = config('app.key');
        if (! is_string($key) || $key === '') {
            return null;
        }

        if (str_starts_with($key, 'base64:')) {
            $decodedKey = base64_decode(substr($key, 7), true);

            return is_string($decodedKey) && $decodedKey !== '' ? $decodedKey : null;
        }

        return $key;
    }

    /**
     * Issue the double-submit token for the response.
     *
     * The binding is the session the browser will hold after this response. A
     * `rp_session` cookie this response sets (login, activation, SSO callback,
     * rotation) or clears (logout) therefore wins over the request cookie:
     * otherwise a rotation would hand out a new session cookie together with a
     * token still signed for the old one, and the next mutation would fail.
     * Without such a cookie the presented session remains the binding. That
     * keeps the token usable on the very next mutation instead of only after
     * another GET.
     */
    private function csrfCookie(Request $request, Response $response): Cookie
    {
        $binding = $this->sessionBinding($request);

        $issued = $this->responseSessionCookie($response);
        if ($issued !== null) {
            $binding = $issued === '' ? '' : BrowserSessionService::hashSecret($issued);
        }

        $token = $request->cookie(self::CSRF_COOKIE);
        if (! is_string($token) || ! $this->isSignedCsrfTokenValid($token, $binding)) {
            $token = $this->createCsrfToken($binding);
        }

        return cookie(self::CSRF_COOKIE, $token ?? '', $this->csrfTtlMinutes(), '/', null, $request->isSecure(), false, false, 'Lax');
    }

    /**
     * The `rp_session` cookie this response writes: its value, `''` when the
     * response clears the cookie, or null when it does not touch it.
     */
    private function responseSessionCookie(Response $response): ?string
    {
        $name = app(BrowserSessionService::class)->cookieName();

        foreach ($response->headers->getCookies() as $cookie) {
            if ($cookie->getName() !== $name) {
                continue;
            }

            $value = $cookie->getValue();

            return is_string($value) ? $value : '';
        }

        return null;
    }

    private function createCsrfToken(string $binding): ?string
    {
        $key = $this->csrfSigningKey();
        if ($key === null) {
            return null;
        }

        $expiresAt = (string) (time() + $this->csrfTtlMinutes() * 60);
        $nonce = bin2hex(random_bytes(32));
        $signature = hash_hmac('sha256', $expiresAt.'.'.$nonce.'.'.$binding, $key);

        return $expiresAt.'.'.$nonce.'.'.$signature;
    }

    /**
     * The token must outlive every session it protects, so its lifetime is
     * coupled to the longest absolute browser-session window instead of an
     * independent timer. The session-bound signature (above) is the actual
     * authority; the expiry is only the outer bound.
     */
    private function csrfTtlMinutes(): int
    {
        return max(
            1,
            (int) config('auth.browser.absolute_ttl', 10080),
            (int) config('auth.browser.admin_absolute_ttl', 720),
        );
    }
}

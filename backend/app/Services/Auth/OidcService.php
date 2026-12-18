<?php

namespace App\Services\Auth;

use App\Exceptions\OidcException;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use OpenSSLAsymmetricKey;

/**
 * OIDC client for the Authentik IdP (issues #478/#479).
 *
 * Implements the Authorization Code flow with PKCE, `state` and `nonce`.
 * The ID token is verified locally: RS256 signature against the IdP's JWKS,
 * plus `iss`, `aud`/`azp`, `exp`/`nbf`/`iat` and `nonce` checks. Discovery and
 * JWKS documents are cached briefly.
 *
 * Deliberately portal-side only:
 * - no role, group or brand claim is trusted; authorization stays local
 *   (ADR-003), and the caller re-checks the linked local account's brand,
 * - no e-mail address is used as a linking key,
 * - no secret or token is logged.
 */
final class OidcService
{
    public const TRANSACTION_COOKIE = 'rp_oidc_tx';

    public function enabled(): bool
    {
        return (bool) config('services.oidc.enabled', false)
            && BrandRegistry::configOrDefault()->hasFeature('sso_oidc');
    }

    public function configured(): bool
    {
        return $this->issuer() !== ''
            && $this->clientId() !== ''
            && $this->clientSecret() !== ''
            && $this->redirectUri() !== '';
    }

    public function issuer(): string
    {
        return rtrim((string) config('services.oidc.issuer', ''), '/');
    }

    public function clientId(): string
    {
        return (string) config('services.oidc.client_id', '');
    }

    private function clientSecret(): string
    {
        return (string) config('services.oidc.client_secret', '');
    }

    public function redirectUri(): string
    {
        return (string) config('services.oidc.redirect_uri', '');
    }

    private function scopes(): string
    {
        $scopes = trim((string) config('services.oidc.scopes', 'openid profile email'));

        // `openid` is what makes the response an OIDC response at all.
        return in_array('openid', preg_split('/\s+/', $scopes) ?: [], true)
            ? $scopes
            : trim('openid '.$scopes);
    }

    private function timeout(): int
    {
        return max(1, (int) config('services.oidc.timeout', 10));
    }

    private function leeway(): int
    {
        return max(0, (int) config('services.oidc.leeway', 60));
    }

    private function transactionTtl(): int
    {
        return max(60, (int) config('services.oidc.transaction_ttl', 600));
    }

    /**
     * Create the server-side half of one login: state, nonce and PKCE
     * verifier, bound to a transaction id that travels in an httpOnly cookie.
     * Returns only what the browser may see.
     *
     * @return array{transaction_id: string, state: string, nonce: string, code_challenge: string}
     */
    public function beginTransaction(): array
    {
        $transactionId = Str::random(48);
        $state = Str::random(48);
        $nonce = Str::random(48);
        $verifier = Str::random(64);

        Cache::put($this->transactionKey($transactionId), [
            'state' => $state,
            'nonce' => $nonce,
            'verifier' => $verifier,
            'brand' => BrandRegistry::currentIdOrNull(),
        ], now()->addSeconds($this->transactionTtl()));

        return [
            'transaction_id' => $transactionId,
            'state' => $state,
            'nonce' => $nonce,
            'code_challenge' => $this->base64UrlEncode(hash('sha256', $verifier, true)),
        ];
    }

    /**
     * Consume a transaction exactly once and validate the returned state and
     * the brand context. A missing, expired, replayed or foreign transaction
     * returns null.
     *
     * @return array{state: string, nonce: string, verifier: string, brand: ?string}|null
     */
    public function pullTransaction(string $transactionId, string $state): ?array
    {
        if ($transactionId === '' || $state === '') {
            return null;
        }

        $entry = Cache::pull($this->transactionKey($transactionId));
        if (! is_array($entry)) {
            return null;
        }

        if (! hash_equals((string) ($entry['state'] ?? ''), $state)) {
            return null;
        }

        if (($entry['brand'] ?? null) !== BrandRegistry::currentIdOrNull()) {
            return null;
        }

        return $entry;
    }

    public function authorizationUrl(string $state, string $nonce, string $codeChallenge): string
    {
        $discovery = $this->discovery();
        $endpoint = (string) ($discovery['authorization_endpoint'] ?? '');
        if ($endpoint === '') {
            throw new OidcException(OidcException::DISCOVERY_FAILED, 'authorization_endpoint missing');
        }

        $query = http_build_query([
            'response_type' => 'code',
            'client_id' => $this->clientId(),
            'redirect_uri' => $this->redirectUri(),
            'scope' => $this->scopes(),
            'state' => $state,
            'nonce' => $nonce,
            'code_challenge' => $codeChallenge,
            'code_challenge_method' => 'S256',
        ]);

        return $endpoint.(str_contains($endpoint, '?') ? '&' : '?').$query;
    }

    /**
     * Exchange the authorization code (with the PKCE verifier) for tokens.
     *
     * @return array<string, mixed>
     */
    public function exchangeCode(string $code, string $verifier): array
    {
        $discovery = $this->discovery();
        $endpoint = (string) ($discovery['token_endpoint'] ?? '');
        if ($endpoint === '') {
            throw new OidcException(OidcException::DISCOVERY_FAILED, 'token_endpoint missing');
        }

        $response = Http::asForm()
            ->timeout($this->timeout())
            ->acceptJson()
            ->post($endpoint, [
                'grant_type' => 'authorization_code',
                'code' => $code,
                'redirect_uri' => $this->redirectUri(),
                'client_id' => $this->clientId(),
                'client_secret' => $this->clientSecret(),
                'code_verifier' => $verifier,
            ]);

        if (! $response->successful()) {
            throw new OidcException(OidcException::TOKEN_EXCHANGE_FAILED, 'token endpoint answered HTTP '.$response->status());
        }

        $payload = $response->json();
        if (! is_array($payload) || ! is_string($payload['id_token'] ?? null) || $payload['id_token'] === '') {
            throw new OidcException(OidcException::TOKEN_EXCHANGE_FAILED, 'token response has no id_token');
        }

        return $payload;
    }

    /**
     * Verify the ID token and return its claims.
     *
     * @return array<string, mixed>
     */
    public function validateIdToken(string $idToken, string $expectedNonce): array
    {
        $parts = explode('.', $idToken);
        if (count($parts) !== 3) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token is not a compact JWS');
        }

        [$headerPart, $payloadPart, $signaturePart] = $parts;

        $header = json_decode($this->base64UrlDecode($headerPart), true);
        $claims = json_decode($this->base64UrlDecode($payloadPart), true);
        if (! is_array($header) || ! is_array($claims)) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token header or payload is not JSON');
        }

        // Only RS256: anything else (including `none`) is refused instead of
        // being negotiated down from the algorithm an attacker chose.
        if (($header['alg'] ?? null) !== 'RS256') {
            throw new OidcException(OidcException::INVALID_TOKEN, 'unsupported id_token algorithm');
        }

        $kid = $header['kid'] ?? null;
        $publicKey = $this->signingKey(is_string($kid) ? $kid : null);
        $verified = openssl_verify(
            $headerPart.'.'.$payloadPart,
            $this->base64UrlDecode($signaturePart),
            $publicKey,
            OPENSSL_ALGO_SHA256,
        );
        if ($verified !== 1) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token signature is invalid');
        }

        $now = time();
        $leeway = $this->leeway();

        $issuer = isset($claims['iss']) && is_string($claims['iss']) ? rtrim($claims['iss'], '/') : '';
        if ($issuer === '' || ! hash_equals($this->issuer(), $issuer)) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token issuer mismatch');
        }

        $audience = $claims['aud'] ?? null;
        $audiences = is_array($audience) ? $audience : [$audience];
        if (! in_array($this->clientId(), $audiences, true)) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token audience mismatch');
        }
        if (is_array($audience) && count($audience) > 1
            && ($claims['azp'] ?? null) !== $this->clientId()) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token azp mismatch');
        }

        if (! is_numeric($claims['exp'] ?? null) || (int) $claims['exp'] < $now - $leeway) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token expired');
        }
        if (isset($claims['nbf']) && is_numeric($claims['nbf']) && (int) $claims['nbf'] > $now + $leeway) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token not yet valid');
        }
        if (isset($claims['iat']) && is_numeric($claims['iat']) && (int) $claims['iat'] > $now + $leeway) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token issued in the future');
        }

        $nonce = $claims['nonce'] ?? null;
        if (! is_string($nonce) || ! hash_equals($expectedNonce, $nonce)) {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token nonce mismatch');
        }

        if (! is_string($claims['sub'] ?? null) || $claims['sub'] === '') {
            throw new OidcException(OidcException::INVALID_TOKEN, 'id_token has no subject');
        }

        return $claims;
    }

    /**
     * @return array<string, mixed>
     */
    private function discovery(): array
    {
        $issuer = $this->issuer();
        if ($issuer === '') {
            throw new OidcException(OidcException::NOT_CONFIGURED, 'OIDC_ISSUER missing');
        }
        if (! str_starts_with($issuer, 'https://') && ! app()->environment('local', 'testing')) {
            throw new OidcException(OidcException::NOT_CONFIGURED, 'OIDC issuer must be https');
        }

        $key = 'oidc:discovery:'.hash('sha256', $issuer);

        return Cache::remember($key, now()->addMinutes(10), function () use ($issuer): array {
            $response = Http::timeout($this->timeout())
                ->acceptJson()
                ->get($issuer.'/.well-known/openid-configuration');

            if (! $response->successful()) {
                throw new OidcException(OidcException::DISCOVERY_FAILED, 'discovery answered HTTP '.$response->status());
            }

            $document = $response->json();
            if (! is_array($document)) {
                throw new OidcException(OidcException::DISCOVERY_FAILED, 'discovery is not JSON');
            }

            $documentIssuer = isset($document['issuer']) && is_string($document['issuer'])
                ? rtrim($document['issuer'], '/')
                : '';
            if (! hash_equals($issuer, $documentIssuer)) {
                throw new OidcException(OidcException::DISCOVERY_FAILED, 'discovery issuer does not match OIDC_ISSUER');
            }

            return $document;
        });
    }

    private function signingKey(?string $kid): OpenSSLAsymmetricKey
    {
        $discovery = $this->discovery();
        $jwksUri = (string) ($discovery['jwks_uri'] ?? '');
        if ($jwksUri === '') {
            throw new OidcException(OidcException::DISCOVERY_FAILED, 'jwks_uri missing');
        }

        $key = 'oidc:jwks:'.hash('sha256', $jwksUri);
        $jwks = Cache::remember($key, now()->addMinutes(10), function () use ($jwksUri): array {
            $response = Http::timeout($this->timeout())->acceptJson()->get($jwksUri);
            if (! $response->successful()) {
                throw new OidcException(OidcException::DISCOVERY_FAILED, 'JWKS answered HTTP '.$response->status());
            }
            $document = $response->json();
            if (! is_array($document) || ! is_array($document['keys'] ?? null)) {
                throw new OidcException(OidcException::DISCOVERY_FAILED, 'JWKS has no keys');
            }

            return $document;
        });

        foreach ($jwks['keys'] as $jwk) {
            if (! is_array($jwk) || ($jwk['kty'] ?? null) !== 'RSA') {
                continue;
            }
            if ($kid !== null && ($jwk['kid'] ?? null) !== $kid) {
                continue;
            }

            return $this->rsaPublicKeyFromJwk($jwk);
        }

        throw new OidcException(OidcException::INVALID_TOKEN, 'no matching JWKS key');
    }

    /**
     * @param  array<string, mixed>  $jwk
     */
    private function rsaPublicKeyFromJwk(array $jwk): OpenSSLAsymmetricKey
    {
        $modulus = $this->base64UrlDecode((string) ($jwk['n'] ?? ''));
        $exponent = $this->base64UrlDecode((string) ($jwk['e'] ?? ''));
        if ($modulus === '' || $exponent === '') {
            throw new OidcException(OidcException::DISCOVERY_FAILED, 'JWK has no RSA modulus/exponent');
        }

        // SubjectPublicKeyInfo ::= SEQUENCE { algorithm, BIT STRING { RSAPublicKey } }
        $rsaPublicKey = $this->derSequence($this->derInteger($modulus).$this->derInteger($exponent));
        $algorithm = "\x30\x0d\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x01\x01\x05\x00";
        $bitString = "\x03".$this->derLength(strlen($rsaPublicKey) + 1)."\x00".$rsaPublicKey;
        $spki = $this->derSequence($algorithm.$bitString);

        $pem = "-----BEGIN PUBLIC KEY-----\n"
            .chunk_split(base64_encode($spki), 64, "\n")
            ."-----END PUBLIC KEY-----\n";

        $key = openssl_pkey_get_public($pem);
        if ($key === false) {
            throw new OidcException(OidcException::DISCOVERY_FAILED, 'JWK could not be parsed');
        }

        return $key;
    }

    private function derInteger(string $bytes): string
    {
        $bytes = ltrim($bytes, "\x00");
        if ($bytes === '') {
            $bytes = "\x00";
        }
        if ((ord($bytes[0]) & 0x80) !== 0) {
            $bytes = "\x00".$bytes;
        }

        return "\x02".$this->derLength(strlen($bytes)).$bytes;
    }

    private function derSequence(string $content): string
    {
        return "\x30".$this->derLength(strlen($content)).$content;
    }

    private function derLength(int $length): string
    {
        if ($length < 0x80) {
            return chr($length);
        }

        $bytes = ltrim(pack('N', $length), "\x00");

        return chr(0x80 | strlen($bytes)).$bytes;
    }

    private function transactionKey(string $transactionId): string
    {
        return 'oidc:tx:'.hash('sha256', $transactionId);
    }

    private function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private function base64UrlDecode(string $value): string
    {
        $decoded = base64_decode(strtr($value, '-_', '+/'), true);

        return $decoded === false ? '' : $decoded;
    }
}

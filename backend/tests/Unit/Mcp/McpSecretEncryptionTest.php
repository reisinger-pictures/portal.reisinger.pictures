<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Models\McpAccessToken;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Contracts\Encryption\Encrypter;
use Illuminate\Encryption\Encrypter as ConcreteEncrypter;
use Illuminate\Support\Facades\Crypt;
use Tests\TestCase;

/** D-139: the encrypted cast is reversible for the owner but never a lookup key. */
final class McpSecretEncryptionTest extends TestCase
{
    private const SECRET = 'a-64-character-opaque-mcp-secret-0123456789abcdef0123456789abcdef';

    protected function tearDown(): void
    {
        McpAccessToken::encryptUsing(null);
        parent::tearDown();
    }

    private function encrypter(string $key, array $previous = []): Encrypter
    {
        return (new ConcreteEncrypter($key, 'aes-256-cbc'))->previousKeys($previous);
    }

    private function tokenFromRaw(string $ciphertext, string $hash): McpAccessToken
    {
        $token = new McpAccessToken;
        // Raw attributes prevent the setter from encrypting a second time.
        $token->setRawAttributes(['secret_encrypted' => $ciphertext, 'token_hash' => $hash], true);

        return $token;
    }

    public function test_the_cast_stores_ciphertext_and_reveals_only_a_hash_matching_plaintext(): void
    {
        $token = new McpAccessToken;
        $token->secret_encrypted = self::SECRET;
        $token->token_hash = McpAccessToken::hashSecret(self::SECRET);
        $ciphertext = (string) $token->getAttributes()['secret_encrypted'];

        $this->assertNotSame(self::SECRET, $ciphertext);
        $this->assertStringNotContainsString(self::SECRET, $ciphertext);
        $this->assertSame(self::SECRET, $token->secret_encrypted);
        $this->assertSame(self::SECRET, $this->tokenFromRaw($ciphertext, $token->token_hash)->revealableSecret());
        $this->assertArrayNotHasKey('secret_encrypted', $token->toArray());
    }

    public function test_a_rotated_app_key_with_previous_keys_can_still_decrypt(): void
    {
        $oldKey = random_bytes(32);
        $newKey = random_bytes(32);
        // config('app.previous_keys') is populated from APP_PREVIOUS_KEYS.
        config()->set('app.previous_keys', [$oldKey]);
        $old = $this->encrypter($oldKey);
        McpAccessToken::encryptUsing($old);

        $token = new McpAccessToken;
        $token->secret_encrypted = self::SECRET;
        $token->token_hash = McpAccessToken::hashSecret(self::SECRET);
        $ciphertext = (string) $token->getAttributes()['secret_encrypted'];
        McpAccessToken::encryptUsing(null);

        // A new APP_KEY alone cannot read existing ciphertext; the previous key
        // from APP_PREVIOUS_KEYS is what keeps reveals working after rotation.
        $rotated = $this->encrypter($newKey, config('app.previous_keys'));
        Crypt::swap($rotated);
        $this->assertSame(self::SECRET, $this->tokenFromRaw($ciphertext, $token->token_hash)->revealableSecret());

        $withoutPrevious = $this->encrypter($newKey);
        Crypt::swap($withoutPrevious);
        try {
            $this->tokenFromRaw($ciphertext, $token->token_hash)->secret_encrypted;
            $this->fail('Ciphertext must not decrypt without the previous key.');
        } catch (DecryptException) {
            $this->addToAssertionCount(1);
        }
        $this->assertNull($this->tokenFromRaw($ciphertext, $token->token_hash)->revealableSecret());
    }

    public function test_corrupt_ciphertext_and_hash_mismatch_fail_closed(): void
    {
        $token = new McpAccessToken;
        $token->secret_encrypted = self::SECRET;
        $token->token_hash = McpAccessToken::hashSecret(self::SECRET);
        $ciphertext = (string) $token->getAttributes()['secret_encrypted'];

        $corrupt = substr($ciphertext, 0, -1).(substr($ciphertext, -1) === 'A' ? 'B' : 'A');
        $this->assertNull($this->tokenFromRaw($corrupt, $token->token_hash)->revealableSecret());
        try {
            $this->tokenFromRaw($corrupt, $token->token_hash)->secret_encrypted;
            $this->fail('Corrupt ciphertext must raise a decrypt error.');
        } catch (DecryptException) {
            $this->addToAssertionCount(1);
        }

        $other = new McpAccessToken;
        $other->secret_encrypted = 'a-different-secret';
        $this->assertNull($this->tokenFromRaw(
            (string) $other->getAttributes()['secret_encrypted'],
            $token->token_hash,
        )->revealableSecret());

        $this->assertNull($this->tokenFromRaw('', $token->token_hash)->revealableSecret());
        $legacy = new McpAccessToken;
        $legacy->token_hash = $token->token_hash;
        $this->assertNull($legacy->revealableSecret());
    }
}

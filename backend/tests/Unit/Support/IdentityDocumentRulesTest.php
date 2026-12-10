<?php

namespace Tests\Unit\Support;

use App\Support\IdentityDocumentRules;
use PHPUnit\Framework\TestCase;

class IdentityDocumentRulesTest extends TestCase
{
    /**
     * The composed rules must stay byte-identical to the literals the four
     * identity controllers used before the extraction (#399/R8).
     */
    public function test_document_rule_string_is_unchanged(): void
    {
        $this->assertSame(
            'required|file|mimes:jpg,jpeg,png,webp,pdf|max:10240',
            'required|file|mimes:'.IdentityDocumentRules::MIMES.'|max:'.IdentityDocumentRules::MAX_KILOBYTES,
        );
    }

    public function test_age_proof_rules_are_unchanged(): void
    {
        $this->assertSame(
            ['file', 'mimes:jpg,jpeg,png,webp,pdf', 'max:10240'],
            ['file', 'mimes:'.IdentityDocumentRules::MIMES, 'max:'.IdentityDocumentRules::MAX_KILOBYTES],
        );
    }

    public function test_photo_rules_are_unchanged(): void
    {
        $this->assertSame(
            ['file', 'mimes:jpg,jpeg,png,webp', 'max:10240'],
            ['file', 'mimes:'.IdentityDocumentRules::PHOTO_MIMES, 'max:'.IdentityDocumentRules::MAX_KILOBYTES],
        );
    }

    public function test_max_bytes_is_ten_mebibytes(): void
    {
        $this->assertSame(10240, IdentityDocumentRules::MAX_KILOBYTES);
        $this->assertSame(10 * 1024 * 1024, IdentityDocumentRules::MAX_BYTES);
    }

    public function test_mime_to_extension_map_is_unchanged(): void
    {
        $this->assertSame(
            [
                'image/png' => 'png',
                'image/jpeg' => 'jpg',
                'image/webp' => 'webp',
                'application/pdf' => 'pdf',
            ],
            IdentityDocumentRules::MIME_TO_EXTENSION,
        );
    }
}

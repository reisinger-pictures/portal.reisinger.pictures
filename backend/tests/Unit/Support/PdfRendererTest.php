<?php

namespace Tests\Unit\Support;

use App\Support\BloodPdfRenderer;
use App\Support\PdfRenderer;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

final class PdfRendererTest extends TestCase
{
    public function test_render_html_invokes_the_native_cli_and_returns_its_output(): void
    {
        [$stub, $argsLog, $dir] = $this->stubBinary();

        try {
            config()->set('pdf.bloodpdf.binary', $stub);
            config()->set('pdf.bloodpdf.margin', '12mm');

            $pdf = PdfRenderer::renderHtml('<html><body><p>Grüße aus München – 15 €</p></body></html>');

            $this->assertSame("%PDF-1.7 stub\n%%EOF\n", $pdf);
            $args = file($argsLog, FILE_IGNORE_NEW_LINES);
            $this->assertContains('--page-size', $args);
            $this->assertContains('A4', $args);
            $this->assertContains('--margin', $args);
            $this->assertContains('12mm', $args);
            $this->assertNotContains('--font', $args);
        } finally {
            $this->removeStub($stub, $argsLog, $dir);
        }
    }

    /** @return iterable<string, array{string}> */
    public static function nonWinAnsiHtml(): iterable
    {
        yield 'literal utf-8' => ['<html><body><p>Łódź</p></body></html>'];
        yield 'numeric entity' => ['<html><body><p>&#321;ód&#378;</p></body></html>'];
        yield 'named entity' => ['<html><body><p>&Lstrok;ód&zstrok;</p></body></html>'];
        yield 'hex entity' => ['<html><body><p>&#x26A0; Hinweis</p></body></html>'];
        yield 'entity without semicolon' => ['<html><body><p>&#321;ód&#378</p></body></html>'];
        yield 'css escape' => ['<html><body><style>p::after { content: "\141 "; }</style></body></html>'];
        yield 'css unicode escape' => ['<html><body><style>p::after { content: "\AC00 "; }</style></body></html>'];
    }

    #[DataProvider('nonWinAnsiHtml')]
    public function test_render_html_embeds_a_font_for_characters_outside_windows_1252(string $html): void
    {
        [$stub, $argsLog, $dir] = $this->stubBinary();

        try {
            config()->set('pdf.bloodpdf.binary', $stub);
            config()->set('pdf.bloodpdf.font', $dir.'/DejaVuSans.ttf');
            file_put_contents($dir.'/DejaVuSans.ttf', 'font-stub');

            PdfRenderer::renderHtml($html);

            $args = file($argsLog, FILE_IGNORE_NEW_LINES);
            $this->assertContains('--font', $args);
            $this->assertContains('DejaVu Sans='.$dir.'/DejaVuSans.ttf', $args);
        } finally {
            $this->removeStub($stub, $argsLog, $dir);
        }
    }

    public function test_render_html_fails_closed_when_unicode_font_is_missing(): void
    {
        [$stub, $argsLog, $dir] = $this->stubBinary();

        try {
            config()->set('pdf.bloodpdf.binary', $stub);
            config()->set('pdf.bloodpdf.font', $dir.'/missing.ttf');

            $this->expectException(RuntimeException::class);
            PdfRenderer::renderHtml('<html><body><p>Łódź</p></body></html>');
        } finally {
            $this->removeStub($stub, $argsLog, $dir);
        }
    }

    public function test_bloodpdf_fails_closed_on_nonzero_exit(): void
    {
        [$stub, $argsLog, $dir] = $this->stubBinary("echo 'broken document' >&2\nexit 2");

        try {
            config()->set('pdf.bloodpdf.binary', $stub);

            $this->expectExceptionMessage('broken document');
            (new BloodPdfRenderer)->render('<html><body>Test</body></html>');
        } finally {
            $this->removeStub($stub, $argsLog, $dir);
        }
    }

    public function test_bloodpdf_fails_closed_on_incomplete_pdf_output(): void
    {
        [$stub, $argsLog, $dir] = $this->stubBinary('', "%PDF-1.7 truncated\n");

        try {
            config()->set('pdf.bloodpdf.binary', $stub);

            $this->expectExceptionMessage('complete PDF document');
            (new BloodPdfRenderer)->render('<html><body>Test</body></html>');
        } finally {
            $this->removeStub($stub, $argsLog, $dir);
        }
    }

    public function test_render_view_uses_bloodpdf_footer_layout(): void
    {
        $capturedHtml = null;
        $this->fakePdfRenderer(onHtml: function (string $html) use (&$capturedHtml): void {
            $capturedHtml = $html;
        });

        PdfRenderer::renderView('pdf.fragments.styles');

        $this->assertIsString($capturedHtml);
        $this->assertStringContainsString('.footer { position: relative; bottom: 0; margin-top: 30px; }', $capturedHtml);
        $this->assertStringNotContainsString('.footer { position: absolute;', $capturedHtml);
    }

    public function test_bloodpdf_fails_closed_when_binary_is_missing(): void
    {
        config()->set('pdf.bloodpdf.binary', '/nonexistent/bloodpdf');

        $this->expectException(RuntimeException::class);
        (new BloodPdfRenderer)->render('<html><body>Test</body></html>');
    }

    /** @return array{0: string, 1: string, 2: string} */
    private function stubBinary(string $extra = '', string $output = "%PDF-1.7 stub\n%%EOF\n"): array
    {
        $dir = sys_get_temp_dir().'/pdf-renderer-test-'.bin2hex(random_bytes(6));
        mkdir($dir, 0700, true);
        $argsLog = $dir.'/args.txt';
        $stub = $dir.'/bloodpdf-stub.sh';
        $quotedOutput = str_replace("'", "'\\''", $output);

        file_put_contents($stub, sprintf(<<<'SH'
#!/bin/sh
printf '%%s\n' "$@" > '%s'
while [ "$#" -gt 0 ]; do
    if [ "$1" = "-o" ]; then
        printf '%%s' '%s' > "$2"
        %s
        exit 0
    fi
    shift
done
exit 1
SH
            , $argsLog, $quotedOutput, $extra));
        chmod($stub, 0700);

        return [$stub, $argsLog, $dir];
    }

    private function removeStub(string $stub, string $argsLog, string $dir): void
    {
        @unlink($stub);
        @unlink($argsLog);
        @unlink($dir.'/DejaVuSans.ttf');
        @rmdir($dir);
    }
}

<?php

namespace Tests\Unit\Support;

use App\Support\PdfRenderer;
use GdImage;
use Symfony\Component\Process\Process;
use Tests\Support\PdfVisualAssertions;
use Tests\TestCase;

final class PdfVisualRegressionTest extends TestCase
{
    use PdfVisualAssertions;

    public function test_two_page_document_matches_reviewed_visual_baseline(): void
    {
        $fixture = __DIR__.'/../../Fixtures/pdf-visual/invoice-contract';
        $dir = sys_get_temp_dir().'/portal-pdf-visual-'.bin2hex(random_bytes(6));
        $this->assertTrue(mkdir($dir, 0700));

        try {
            config()->set('pdf.bloodpdf.margin', '12mm');
            $actual = $dir.'/actual.pdf';
            $html = (string) file_get_contents($fixture.'.html');
            $this->assertNotFalse(file_put_contents($actual, PdfRenderer::renderHtml($html)));
            $this->comparePdfPages($fixture.'-v1.5.3.pdf', $actual, $dir, 2, true);

            $blank = imagecreatetruecolor(90, 60);
            $this->assertInstanceOf(GdImage::class, $blank);
            imagefill($blank, 0, 0, 0xFFFFFF);
            $this->assertTrue(imagepng($blank, $dir.'/blank.png'));
            $omittedHtml = preg_replace('/data:image\/png;base64,[A-Za-z0-9+\/=]+/', 'data:image/png;base64,'.base64_encode((string) file_get_contents($dir.'/blank.png')), $html, -1, $replacements);
            $this->assertSame(1, $replacements);
            $this->assertIsString($omittedHtml);
            $omittedPdf = $dir.'/omitted.pdf';
            $this->assertNotFalse(file_put_contents($omittedPdf, PdfRenderer::renderHtml($omittedHtml)));
            (new Process(['pdftoppm', '-r', '96', '-aa', 'yes', '-aaVector', 'yes', '-f', '2', '-l', '2', '-png', $omittedPdf, $dir.'/omitted'], timeout: 30))->mustRun();
            $expected = imagecreatefrompng($dir.'/baseline-2.png');
            $omitted = imagecreatefrompng($dir.'/omitted-2.png');
            $this->assertInstanceOf(GdImage::class, $expected);
            $this->assertInstanceOf(GdImage::class, $omitted);
            $this->assertImageOmissionDetected($expected, $omitted);
        } finally {
            foreach (glob($dir.'/*') as $file) {
                unlink($file);
            }
            rmdir($dir);
        }
    }
}

<?php

namespace Tests\Support;

use GdImage;
use Symfony\Component\Process\Process;

trait PdfVisualAssertions
{
    private function comparePdfPages(string $baseline, string $actual, string $dir, ?int $expectedPages = null, bool $checkEmbeddedImage = false): void
    {
        $baselineText = $this->normalizedText($baseline);
        $this->assertNotSame('', $baselineText);
        $this->assertSame($baselineText, $this->normalizedText($actual));
        $counts = [];
        foreach (['baseline' => $baseline, 'actual' => $actual] as $name => $pdf) {
            // The exact same rasterizer/settings are used for both engines.
            (new Process(['pdftoppm', '-r', '96', '-aa', 'yes', '-aaVector', 'yes', '-png', $pdf, $dir.'/'.$name], timeout: 30))->mustRun();
            $counts[$name] = count(glob($dir.'/'.$name.'-*.png'));
        }
        $pageCount = $counts['baseline'];
        $this->assertGreaterThan(0, $pageCount);
        $this->assertSame($pageCount, $counts['actual']);
        if ($expectedPages !== null) {
            $this->assertSame($expectedPages, $pageCount);
        }
        $this->assertA4Geometry($baseline, $pageCount);
        $this->assertA4Geometry($actual, $pageCount);
        for ($page = 1; $page <= $pageCount; $page++) {
            $expected = imagecreatefrompng($dir.'/baseline-'.$page.'.png');
            $rendered = imagecreatefrompng($dir.'/actual-'.$page.'.png');
            $this->assertInstanceOf(GdImage::class, $expected);
            $this->assertInstanceOf(GdImage::class, $rendered);
            $this->assertPageSimilar($expected, $rendered, $page);
            if ($checkEmbeddedImage && $page === 2) {
                $this->assertEmbeddedImageRegion($expected, $rendered);
            }
        }
    }

    private function assertA4Geometry(string $path, int $pageCount): void
    {
        $process = new Process(['pdfinfo', '-f', '1', '-l', (string) $pageCount, $path], timeout: 30);
        $process->setEnv(['LC_ALL' => 'C']);
        $process->mustRun();
        preg_match_all('/^Page\s+\d+ size:\s+([0-9.]+) x ([0-9.]+) pts/m', $process->getOutput(), $pages, PREG_SET_ORDER);
        $this->assertCount($pageCount, $pages);
        foreach ($pages as $page) {
            // One raster pixel at 96 DPI equals 0.75 PDF points.
            $this->assertEqualsWithDelta(210 * 72 / 25.4, (float) $page[1], 0.75);
            $this->assertEqualsWithDelta(297 * 72 / 25.4, (float) $page[2], 0.75);
        }
    }

    private function assertEmbeddedImageRegion(GdImage $expected, GdImage $actual): void
    {
        // Fixed region of the synthetic 90x60 image on page 2 (96 DPI).
        // Local thresholds prevent a missing small image hiding in page averages.
        $region = ['x' => 50, 'y' => 225, 'width' => 95, 'height' => 67];
        $expectedCrop = imagecrop($expected, $region);
        $actualCrop = imagecrop($actual, $region);
        $this->assertInstanceOf(GdImage::class, $expectedCrop);
        $this->assertInstanceOf(GdImage::class, $actualCrop);
        $this->assertGreaterThan(0.10, $this->darkFraction($actualCrop));
        [$strong, $error] = $this->pixelDifference($expectedCrop, $actualCrop);
        $this->assertLessThanOrEqual(0.05, $strong, 'Embedded image: strong local difference');
        $this->assertLessThanOrEqual(0.02, $error, 'Embedded image: local RGB error');

    }

    private function assertImageOmissionDetected(GdImage $expectedPage, GdImage $omittedPage): void
    {
        $region = ['x' => 50, 'y' => 225, 'width' => 95, 'height' => 67];
        $expectedCrop = imagecrop($expectedPage, $region);
        $omittedCrop = imagecrop($omittedPage, $region);
        $this->assertInstanceOf(GdImage::class, $expectedCrop);
        $this->assertInstanceOf(GdImage::class, $omittedCrop);
        // Negative control: the actual renderer received a same-size all-white image.
        [$omittedStrong, $omittedError] = $this->pixelDifference($expectedCrop, $omittedCrop);
        $this->assertGreaterThan(0.05, $omittedStrong);
        $this->assertGreaterThan(0.02, $omittedError);
        $this->assertLessThan(0.10, $this->darkFraction($omittedCrop));
    }

    private function darkFraction(GdImage $image): float
    {
        $dark = 0;
        for ($y = 0; $y < imagesy($image); $y++) {
            for ($x = 0; $x < imagesx($image); $x++) {
                $pixel = imagecolorat($image, $x, $y);
                $dark += (int) (max(($pixel >> 16) & 255, ($pixel >> 8) & 255, $pixel & 255) < 160);
            }
        }

        return $dark / (imagesx($image) * imagesy($image));
    }

    private function normalizedText(string $path): string
    {
        $process = new Process(['pdftotext', '-layout', $path, '-'], timeout: 30);
        $process->mustRun();

        return trim((string) preg_replace('/\s+/u', ' ', $process->getOutput()));
    }

    private function assertPageSimilar(GdImage $expected, GdImage $actual, int $page): void
    {
        $this->assertLessThanOrEqual(1, abs(imagesx($expected) - imagesx($actual)), "Page {$page} width");
        $this->assertLessThanOrEqual(1, abs(imagesy($expected) - imagesy($actual)), "Page {$page} height");
        [$strong, $error] = $this->pixelDifference($expected, $actual);
        $this->assertLessThanOrEqual(0.01, $strong, "Page {$page}: strong pixel difference");
        $this->assertLessThanOrEqual(0.005, $error, "Page {$page}: mean absolute RGB error");
    }

    /** @return array{float, float} */
    private function pixelDifference(GdImage $expected, GdImage $actual): array
    {
        $width = max(imagesx($expected), imagesx($actual));
        $height = max(imagesy($expected), imagesy($actual));
        $strong = 0;
        $error = 0;
        for ($y = 0; $y < $height; $y++) {
            for ($x = 0; $x < $width; $x++) {
                // Count any extra one-pixel edge against white, rather than cropping content.
                $a = $x < imagesx($expected) && $y < imagesy($expected) ? imagecolorat($expected, $x, $y) : 0xffffff;
                $b = $x < imagesx($actual) && $y < imagesy($actual) ? imagecolorat($actual, $x, $y) : 0xffffff;
                $red = abs((($a >> 16) & 255) - (($b >> 16) & 255));
                $green = abs((($a >> 8) & 255) - (($b >> 8) & 255));
                $blue = abs(($a & 255) - ($b & 255));
                $strong += (int) (max($red, $green, $blue) > 32);
                $error += $red + $green + $blue;
            }
        }
        $pixels = $width * $height;
        return [$strong / $pixels, $error / ($pixels * 3 * 255)];
    }
}

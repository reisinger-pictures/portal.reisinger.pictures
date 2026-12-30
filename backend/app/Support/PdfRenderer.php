<?php

namespace App\Support;

use Illuminate\Support\Facades\View;

/**
 * Single entry point for PDF generation via the native bloodpdf CLI.
 * There is no dompdf fallback on this branch.
 */
final class PdfRenderer
{
    public static function renderView(string $view, array $data = []): string
    {
        return self::renderHtml(View::make($view, $data)->render());
    }

    public static function renderHtml(string $html): string
    {
        return app(BloodPdfRenderer::class)->render($html);
    }
}

<?php

declare(strict_types=1);

return [
    /*
    |--------------------------------------------------------------------------
    | EA PDF text extraction
    |--------------------------------------------------------------------------
    |
    | The signed monthly upload is checked against the current monthly report
    | by extracting text with poppler's `pdftotext -layout` (present in the CI,
    | E2E and production images). The pure-PHP fallback in EaPdfTextService is
    | used when the binary is unavailable, for example on a macOS test host.
    | Override the binary only for local tests with a drop-in replacement.
    |
    */

    'pdf_text_binary' => env('EA_PDFTOTEXT_BINARY', 'pdftotext'),
];

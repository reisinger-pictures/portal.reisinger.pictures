<?php

return [
    'bloodpdf' => [
        'binary' => env('BLOODPDF_BINARY', '/usr/local/bin/bloodpdf'),
        // Matches dompdf's previous default content width (~12mm vs bloodpdf's 15mm).
        'margin' => env('BLOODPDF_MARGIN', '12mm'),
        'timeout' => (int) env('BLOODPDF_TIMEOUT', 60),
        // TrueType font passed via `--font` when HTML contains characters
        // outside Windows-1252; the backend image ships DejaVu Sans here.
        'font' => env('BLOODPDF_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
    ],
];

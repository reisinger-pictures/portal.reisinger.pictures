<!DOCTYPE html>
<html lang="de">
<head>
    <meta charset="UTF-8">
    <title>@if(str_starts_with($snapshot->invoice_number, 'L-')) Lieferschein @else Rechnung @endif {{ $snapshot->invoice_number }}</title>
    @include('pdf.fragments.styles', ['primaryColor' => $primaryColor ?? '#1E5631', 'secondaryColor' => $secondaryColor ?? '#A4B494'])
</head>
<body>
    @include('pdf.fragments.invoice_document', [
        'title' => str_starts_with($snapshot->invoice_number, 'L-') ? 'LIEFERSCHEIN' : 'RECHNUNG',
        'snapshot' => $snapshot,
        'items' => $items,
        'bankHolder' => $bankHolder,
        'bankIban' => $bankIban,
        'bankBic' => $bankBic,
        'pfx' => $pfx,
    ])
</body>
</html>

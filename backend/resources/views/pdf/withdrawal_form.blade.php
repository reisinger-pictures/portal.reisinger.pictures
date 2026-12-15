<!DOCTYPE html>
<html lang="de">
<head>
    <meta charset="UTF-8">
    <title>Widerrufsformular</title>
    <style>
        body { font-family: DejaVu Sans, sans-serif; font-size: 11px; color: #222; line-height: 1.5; }
        h1 { font-size: 18px; color: {{ $primaryColor }}; margin: 0 0 4px; }
        h2 { font-size: 13px; color: {{ $secondaryColor }}; margin: 18px 0 6px; border-bottom: 1px solid {{ $secondaryColor }}; padding-bottom: 3px; }
        .hint { font-size: 10px; color: #555; margin: 0 0 12px; }
        .field { margin-top: 14px; }
        .line { border-bottom: 1px dotted #777; height: 18px; }
        table { width: 100%; border-collapse: collapse; }
        td { vertical-align: top; padding: 2px 0; }
        .meta td:first-child { width: 35%; font-weight: bold; }
    </style>
</head>
<body>
    <h1>Muster-Widerrufsformular</h1>
    <p class="hint">
        (Wenn Sie den Vertrag widerrufen wollen, dann füllen Sie bitte dieses Formular aus und senden Sie es zurück.)
    </p>

    <h2>An</h2>
    <p>
        {{ $trader['name'] }}<br>
        @if($trader['street'] !== ''){{ $trader['street'] }}<br>@endif
        @if(trim($trader['zip'].' '.$trader['city']) !== ''){{ trim($trader['zip'].' '.$trader['city']) }}<br>@endif
        @if($trader['country'] !== ''){{ $trader['country'] }}<br>@endif
        @if($trader['phone'] !== '')Telefon: {{ $trader['phone'] }}<br>@endif
        @if($trader['email'] !== '')E-Mail: {{ $trader['email'] }}@endif
    </p>

    <h2>Erklärung</h2>
    <p>
        Hiermit widerrufe(n) ich/wir den von mir/uns abgeschlossenen Vertrag über die Erbringung der folgenden Dienstleistung:
    </p>
    <div class="field"><div class="line"></div></div>

    <div class="field">
        Bestellt am (*)/erhalten am (*):
        <div class="line"></div>
    </div>

    <div class="field">
        Name des/der Verbraucher(s):
        <div class="line"></div>
    </div>

    <div class="field">
        Anschrift des/der Verbraucher(s):
        <div class="line"></div>
        <div class="line"></div>
    </div>

    <div class="field">
        Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier):
        <div class="line"></div>
    </div>

    <div class="field">
        Datum:
        <div class="line"></div>
    </div>

    <p class="hint" style="margin-top: 18px;">(*) Unzutreffendes streichen.</p>
</body>
</html>

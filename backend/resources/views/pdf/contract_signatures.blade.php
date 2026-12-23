<!DOCTYPE html>
<html lang="de">
<head>
    <meta charset="UTF-8">
    <title>Vertrag {{ $contract->contract_number ?? $contract->id }}</title>
    @include('pdf.fragments.styles', [
        'primaryColor' => $primaryColor ?? '#1E5631',
        'secondaryColor' => $secondaryColor ?? '#A4B494',
        'footerAbsolute' => false,
    ])
    <style>
        .signature-section { margin-top: 40px; }
        .signature-section table { width: 100%; border-collapse: collapse; }
        .signature-section th, .signature-section td { padding: 10px; border: 1px solid #ddd; text-align: left; }
        .signature-section th { background-color: {{ $primaryColor }}; color: #fff; font-weight: bold; }
        .audit-section { margin-top: 30px; page-break-inside: avoid; }
        .audit-section h4 { color: {{ $secondaryColor }}; margin-bottom: 5px; }
        .audit-section table { width: 100%; border-collapse: collapse; font-size: 11px; }
        .audit-section th, .audit-section td { padding: 8px; border: 1px solid #ddd; text-align: left; }
        .audit-section th { background-color: #f8f9fa; font-weight: bold; color: {{ $secondaryColor }}; }
        .early-performance { margin-top: 12px; padding: 10px; border: 1px solid #ddd; font-size: 11px; }
        .early-performance h4 { margin-top: 0; }
        .withdrawal-text { font-size: 10.5px; margin-top: 6px; }
        .section-title { font-size: 18px; font-weight: bold; color: {{ $secondaryColor }}; border-bottom: 2px solid {{ $secondaryColor }}; padding-bottom: 5px; margin-top: 30px; margin-bottom: 15px; }
        .identity-page { page-break-before: always; page-break-inside: avoid; }
        .identity-page table { width: 100%; border-collapse: collapse; font-size: 11px; }
        .identity-page th, .identity-page td { padding: 8px; border: 1px solid #ddd; text-align: left; }
        .identity-page th { background-color: #f8f9fa; font-weight: bold; color: {{ $secondaryColor }}; width: 35%; }
        .identity-warning { margin-top: 12px; padding: 10px; border: 1px solid {{ $secondaryColor }}; font-size: 11px; font-weight: bold; }
        .identity-image-title { color: {{ $secondaryColor }}; margin: 18px 0 6px; font-size: 14px; }
        .identity-page img { max-width: 100%; border: 1px solid #ddd; }
        .identity-image-failed { margin-top: 12px; padding: 10px; border: 1px solid #c00; font-size: 11px; font-weight: bold; color: #c00; }
        .invoice-page { page-break-before: always; page-break-inside: auto; }
        .parties-section { margin-top: 20px; page-break-inside: avoid; }
        .parties-section table { width: 100%; border-collapse: collapse; font-size: 11px; }
        .parties-section th, .parties-section td { padding: 8px; border: 1px solid #ddd; text-align: left; vertical-align: top; }
        .parties-section th { background-color: #f8f9fa; font-weight: bold; color: {{ $secondaryColor }}; width: 30%; }
    </style>
</head>
<body>
    @include('pdf.header', ['title' => 'VERTRAG', 'bankHolder' => $bankHolder, 'pfx' => $pfx ?? ''])

    <table class="invoice-details">
        <tr>
            <td style="width: 50%;">
                @if(!empty($contract->billing_details['name']) || !empty($contract->billing_details['company']))
                    <strong>Vertragspartner:</strong><br>
                    @if(!empty($contract->billing_details['company'])) {{ $contract->billing_details['company'] }}<br> @endif
                    @if(!empty($contract->billing_details['name'])) {{ $contract->billing_details['name'] }}<br> @endif
                    @if(!empty($contract->billing_details['street'])) {{ $contract->billing_details['street'] }}<br> @endif
                    @if(!empty($contract->billing_details['zip']) || !empty($contract->billing_details['city'])) {{ $contract->billing_details['zip'] }} {{ $contract->billing_details['city'] }}<br> @endif
                    @if(!empty($contract->billing_details['country'])) {{ $contract->billing_details['country'] }}<br> @endif
                    @if(!empty($contract->billing_details['uid'])) UID: {{ $contract->billing_details['uid'] }}<br> @endif
                    @if($ageLabel)
                        <p style="margin-top: 4px; font-size: 10px; color: #666;">{{ $ageLabel }}</p>
                    @endif
                @endif
            </td>
            @php
                $contractStatusLabels = [
                    'draft' => 'Entwurf',
                    'active' => 'Aktiv',
                    'closed' => 'Geschlossen',
                    'cancelled' => 'Storniert',
                ];
                $contractStatusLabel = $contractStatusLabels[$contract->status] ?? (string) $contract->status;
            @endphp
            <td style="width: 50%; text-align: right;">
                <strong>Vertragsnummer:</strong> {{ $contract->contract_number ?? $contract->id }}<br>
                <strong>Datum:</strong> {{ \Carbon\Carbon::parse($contract->created_at)->format('d.m.Y') }}<br>
                <strong>Status:</strong> {{ $contractStatusLabel }}@if($contract->status === 'closed' && $contract->updated_at) am {{ $contract->updated_at->timezone('Europe/Vienna')->format('d.m.Y') }}@endif
            </td>
        </tr>
    </table>

    @php
        // Generated parties block: the durable source is the portal (billing
        // recipient + signer rows), never hand-typed contract text. Signer name
        // and e-mail are frozen on the signer row, and a fully signed contract
        // is final, so an executed contract's parties stay stable; a partially
        // signed contract may change only by discarding those signatures.
        $partyBilling = is_array($contract->billing_details) ? $contract->billing_details : [];
        $partySigners = collect($partySigners ?? []);
        $hasBillingParty = !empty($partyBilling['name']) || !empty($partyBilling['company']) || !empty($partyBilling['email']);
    @endphp
    @if($hasBillingParty || $partySigners->isNotEmpty())
        <div class="section-title">Vertragsparteien</div>
        <div class="parties-section">
            <table>
                @if($hasBillingParty)
                    <tr>
                        <th>Rechnungsempfänger</th>
                        <td>
                            @if(!empty($partyBilling['company'])){{ $partyBilling['company'] }}<br>@endif
                            @if(!empty($partyBilling['name'])){{ $partyBilling['name'] }}<br>@endif
                            @if(!empty($partyBilling['street'])){{ $partyBilling['street'] }}<br>@endif
                            @if(!empty($partyBilling['zip']) || !empty($partyBilling['city']))
                                {{ trim(((string) ($partyBilling['zip'] ?? '')).' '.((string) ($partyBilling['city'] ?? ''))) }}<br>
                            @endif
                            @if(!empty($partyBilling['country'])){{ $partyBilling['country'] }}<br>@endif
                            @if(!empty($partyBilling['email'])){{ $partyBilling['email'] }}<br>@endif
                            @if(!empty($partyBilling['uid']))UID: {{ $partyBilling['uid'] }}@endif
                        </td>
                    </tr>
                @endif
                @foreach($partySigners as $partySigner)
                    <tr>
                        <th>{{ !empty($partySigner->roles) ? implode(', ', $partySigner->roles) : 'Unterzeichner' }}</th>
                        <td>
                            {{ $partySigner->name }}<br>
                            {{ $partySigner->email ?: 'Keine E-Mail-Adresse' }}
                        </td>
                    </tr>
                @endforeach
            </table>
        </div>
    @endif

    @if(!empty($contract->terms_html))
        <div class="section-title">Vertragstext</div>
        <div class="editor-content" style="margin-top: 20px;">
            {!! $contract->terms_html !!}
        </div>
    @endif

    <div class="section-title">Leistungen und Vergütung</div>

    <div style="margin-top: 20px;">
        @include('pdf.fragments.items_table', [
            'items' => $items,
            'totalLabel' => 'Gesamtbetrag',
            'totalGross' => $total,
            'invoiceMode' => false,
        ])
        @if(!empty($invoiceSnapshot))
            <p style="margin-top: 8px; font-size: 11px; color: #555;">
                Die Rechnung {{ $invoiceSnapshot->invoice_number }} ist Bestandteil dieses Dokuments (eigene Seite).
            </p>
        @endif
    </div>

    @php
        // V108: only a contract that actually received a frozen instruction
        // renders the withdrawal pages. Legacy rows stay byte-identical.
        $withdrawalClassification = \App\Support\ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );
        $showWithdrawal = \App\Support\ContractLegalClassification::hasWithdrawalRight($withdrawalClassification)
            && !empty($contract->withdrawal_instruction_text);
    @endphp

    @if($showWithdrawal)
        <div class="section-title">Widerrufsbelehrung</div>
        <div class="withdrawal-text">{!! nl2br(e($contract->withdrawal_instruction_text)) !!}</div>

        @if(!empty($contract->withdrawal_model_form_text))
            <div class="section-title">Muster-Widerrufsformular</div>
            <div class="withdrawal-text">{!! nl2br(e($contract->withdrawal_model_form_text)) !!}</div>
        @endif
    @endif

    <div class="signature-section">
        <div class="section-title">Unterschriften</div>

        @if($signers->isNotEmpty())
            <table>
                <thead>
                    <tr>
                        <th>Name</th>
                        <th>E-Mail</th>
                        <th>Rolle(n)</th>
                        <th>Unterschrieben am</th>
                    </tr>
                </thead>
                <tbody>
                    @foreach($signers as $signer)
                        <tr>
                            <td>{{ $signer->name }}</td>
                            <td>{{ $signer->email ?: 'Keine E-Mail-Adresse' }}</td>
                            <td>{{ is_array($signer->roles) ? implode(', ', $signer->roles) : $signer->roles }}</td>
                            <td>{{ $signer->signed_at ? $signer->signed_at->format('d.m.Y H:i') : '-' }}</td>
                        </tr>
                    @endforeach
                </tbody>
            </table>
        @else
            <p style="color: #888;">Keine Unterschriften vorhanden.</p>
        @endif
    </div>

    @if($signers->isNotEmpty())
        <div class="section-title">Prüfprotokoll</div>

        @foreach($signers as $signer)
            <div class="audit-section">
                <h4>{{ $signer->name }} ({{ $signer->email ?: 'Keine E-Mail-Adresse' }}) — Rolle(n): {{ is_array($signer->roles) ? implode(', ', $signer->roles) : $signer->roles }}</h4>
                @php
                    $logs = ($signer->auditLogs ?? collect())->sortBy('created_at')->values();
                    // Between opening and closing the page the heartbeat endpoint
                    // can log hundreds of rows. Keep only the first and the last,
                    // so the protocol stays readable; every other event remains.
                    $heartbeats = $logs->where('action', 'heartbeat')->values();
                    $keptHeartbeats = collect([$heartbeats->first()?->id, $heartbeats->last()?->id])
                        ->filter()
                        ->unique();
                    $logs = $logs->reject(static fn ($log): bool => $log->action === 'heartbeat'
                        && ! $keptHeartbeats->contains($log->id));
                @endphp
                @if($logs->isNotEmpty())
                    <table>
                        <thead>
                            <tr>
                                <th>Aktion</th>
                                <th>IP-Adresse</th>
                                <th>Zeitpunkt</th>
                            </tr>
                        </thead>
                        <tbody>
                            @foreach($logs as $log)
                                <tr>
                                    <td>{{ $log->action }}</td>
                                    <td>{{ $log->ip_address ?? '-' }}</td>
                                    <td>{{ $log->created_at ? $log->created_at->format('d.m.Y H:i:s') : '-' }}</td>
                                </tr>
                            @endforeach
                        </tbody>
                    </table>
                @else
                    <p style="color: #888; font-size: 11px;">Keine Protokolleinträge vorhanden.</p>
                @endif
                @php
                    // Latest signed log wins (#467): a resign round (#345) can
                    // leave two signed entries; the operative confirmation is
                    // the most recent one. Legacy rows carry the combined
                    // `text`; new rows carry two independent declarations.
                    $signedLog = $logs->last(
                        static fn ($log): bool => $log->action === 'signed'
                            && !empty($log->details[\App\Services\ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY]),
                    );
                    $earlyPerformance = $signedLog?->details[\App\Services\ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY] ?? null;
                    $legacyEarlyPerformanceText = is_array($earlyPerformance)
                        ? ($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_TEXT_KEY] ?? null)
                        : null;
                    $requested = is_array($earlyPerformance)
                        && ($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_REQUESTED_KEY] ?? false) === true;
                    $acknowledged = is_array($earlyPerformance)
                        && ($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGED_KEY] ?? false) === true;
                @endphp
                @if($legacyEarlyPerformanceText !== null)
                    <div class="early-performance">
                        <h4>Vorzeitiger Leistungsbeginn</h4>
                        <p>{{ $legacyEarlyPerformanceText }}</p>
                        <p>Bestätigt am {{ \Carbon\Carbon::parse($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_AT_KEY] ?? $signedLog->created_at)->format('d.m.Y, H:i') }} Uhr</p>
                    </div>
                @elseif($signedLog !== null && is_array($earlyPerformance))
                    <div class="early-performance">
                        <h4>Vorzeitiger Leistungsbeginn</h4>
                        <p><strong>Verlangen:</strong> {{ $requested ? 'Ja' : 'Nein' }}</p>
                        @if($requested && isset($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT_KEY]))
                            <p>{{ $earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT_KEY] }}</p>
                        @endif
                        <p><strong>Kenntnisnahme vom Erlöschen des Rücktrittsrechts:</strong> {{ $acknowledged ? 'Ja' : 'Nein' }}</p>
                        @if($acknowledged && isset($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT_KEY]))
                            <p>{{ $earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT_KEY] }}</p>
                        @endif
                        @if(!$requested || !$acknowledged)
                            <p><strong>Ein vorzeitiger Leistungsbeginn ist nicht freigegeben.</strong></p>
                        @endif
                        <p>Bestätigt am {{ \Carbon\Carbon::parse($earlyPerformance[\App\Services\ContractAuditService::EARLY_PERFORMANCE_AT_KEY] ?? $signedLog->created_at)->format('d.m.Y, H:i') }} Uhr</p>
                    </div>
                @endif
            </div>
        @endforeach
    @endif

    @if(!empty($invoiceSnapshot))
        <div class="invoice-page">
            @include('pdf.fragments.invoice_document', [
                'title' => 'RECHNUNG',
                'snapshot' => $invoiceSnapshot,
                'items' => $invoiceItems ?? [],
                'contractReference' => (string) ($contract->contract_number ?? $contract->id),
                'withFooter' => false,
                'bankHolder' => $bankHolder,
                'bankIban' => $bankIban,
                'bankBic' => $bankBic,
                'pfx' => $pfx ?? '',
            ])
        </div>
    @endif

    @foreach(($identityPages ?? []) as $page)
        @php $audit = $page['audit'] ?? null; $image = $page['image'] ?? null; @endphp
        <div class="identity-page">
            <div class="section-title">{{ $audit !== null ? 'Ausweisprüfung' : 'Ausweisdokument' }}</div>

            @if($audit !== null)
                <table>
                    <tbody>
                        <tr>
                            <th>Unterzeichner</th>
                            <td>{{ $audit['name'] }} ({{ $audit['email'] ?: 'Keine E-Mail-Adresse' }})@if(!empty($audit['roles'])) — {{ $audit['roles'] }}@endif</td>
                        </tr>
                        <tr>
                            <th>Erkennungsergebnis</th>
                            <td>{{ $audit['result_label'] }}</td>
                        </tr>
                        <tr>
                            <th>Geprüft am</th>
                            <td>{{ $audit['checked_at'] ? $audit['checked_at']->timezone('Europe/Vienna')->format('d.m.Y H:i') : '-' }}</td>
                        </tr>
                        <tr>
                            <th>Prüfer</th>
                            <td>Automatische OCR-Prüfung</td>
                        </tr>
                        <tr>
                            <th>Name stimmt überein</th>
                            <td>{{ $audit['name_label'] }}</td>
                        </tr>
                        <tr>
                            <th>Altersnachweis</th>
                            <td>{{ $audit['age_label'] }}</td>
                        </tr>
                        @if($audit['invalidated_at'] !== null)
                            <tr>
                                <th>Ungültig erklärt am</th>
                                <td>{{ $audit['invalidated_at']->timezone('Europe/Vienna')->format('d.m.Y H:i') }}</td>
                            </tr>
                            <tr>
                                <th>Grund</th>
                                <td>{{ $audit['invalidation_reason'] }}</td>
                            </tr>
                            @if(!empty($audit['invalidated_by']))
                                <tr>
                                    <th>Ungültig erklärt von</th>
                                    <td>{{ $audit['invalidated_by'] }}</td>
                                </tr>
                            @endif
                        @endif
                    </tbody>
                </table>

                <p class="identity-warning">{{ $identityWarning ?? 'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.' }}</p>
            @endif

            @if($image !== null)
                @if($audit !== null)
                    <h4 class="identity-image-title">Ausweisdokument</h4>
                @endif
                <p style="font-size: 11px;">{{ $image['name'] }} ({{ $image['email'] ?: 'Keine E-Mail-Adresse' }})</p>
                @if(!empty($image['data_uri']))
                    @php
                        // Dompdf does not reliably honour max-height, so the
                        // rendered size is derived from the source pixels: at
                        // most 360 px high, at most 660 px wide, never
                        // upscaled. This keeps the longest audit table and the
                        // image on one page (#364).
                        $sourceHeight = max(1, (int) ($image['height'] ?? 1));
                        $sourceWidth = max(1, (int) ($image['width'] ?? 1));
                        $ratio = $sourceWidth / $sourceHeight;
                        $renderHeight = min(360, $sourceHeight);
                        $renderWidth = (int) round($renderHeight * $ratio);
                        if ($renderWidth > 660) {
                            $renderWidth = 660;
                            $renderHeight = (int) round(660 / $ratio);
                        }
                    @endphp
                    <img src="{{ $image['data_uri'] }}" width="{{ $renderWidth }}" height="{{ $renderHeight }}" alt="Ausweisdokument von {{ $image['name'] }}">
                @else
                    <p class="identity-image-failed">{{ $identityImageWarning ?? 'Das Ausweisbild konnte nicht in das PDF eingebettet werden — bitte das Dokument manuell prüfen.' }}</p>
                @endif
            @endif
        </div>
    @endforeach

    @include('pdf.footer', ['bankHolder' => $bankHolder, 'bankIban' => $bankIban, 'bankBic' => $bankBic])

    <div style="position: absolute; bottom: 5px; right: 5px; font-size: 1px; color: transparent; opacity: 0;">
        {!! $offerMarker !!}
    </div>
</body>
</html>

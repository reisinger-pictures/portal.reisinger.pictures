<?php

namespace App\Services;

use App\Models\ContractAuditLog;
use Illuminate\Http\Request;

class ContractAuditService
{
    /**
     * Canonical early-performance declaration for consumer contracts (#467).
     * Shown verbatim in the sign checkbox, stored in the `signed` audit
     * log's `details` and rendered in the contract PDF — define it only here.
     */
    public const EARLY_PERFORMANCE_TEXT = 'Ich verlange ausdrücklich, dass der Fotograf bereits vor Ablauf einer gegebenenfalls bestehenden gesetzlichen Rücktrittsfrist mit der vereinbarten Leistung beginnt. Ich nehme zur Kenntnis, dass mein gesetzliches Rücktrittsrecht bei vollständiger Leistungserbringung unter den gesetzlich vorgesehenen Voraussetzungen erlischt. Zwingende gesetzliche Rechte bleiben unberührt.';

    /** Audit-`details` key naming for the #467 evidence payload (stored JSON keys stay literal). */
    public const EARLY_PERFORMANCE_DETAILS_KEY = 'early_performance';

    public const EARLY_PERFORMANCE_REQUESTED_KEY = 'requested';

    public const EARLY_PERFORMANCE_TEXT_KEY = 'text';

    public const EARLY_PERFORMANCE_AT_KEY = 'at';

    /**
     * @param  array<string, mixed>|null  $details
     */
    public function log(string $contractId, ?string $signerId, string $action, Request $request, ?array $details = null): ContractAuditLog
    {
        return ContractAuditLog::create([
            'contract_id' => $contractId,
            'contract_signer_id' => $signerId,
            'action' => $action,
            'ip_address' => $request->ip(),
            'user_agent' => $request->userAgent(),
            'details' => $details,
        ]);
    }
}

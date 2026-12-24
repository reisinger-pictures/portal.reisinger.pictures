<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Models\Contract;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;

class ContractDownloadController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(
        private readonly ContractPdfService $contractPdfService,
    ) {}

    public function downloadContract(Request $request, $id)
    {
        $contract = $this->authorizedContract($request, $id);

        if ($contract === null) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if ($contract->status !== 'closed') {
            abort(403, 'Vertrag kann erst nach Schließung heruntergeladen werden.');
        }

        $pdfOutput = $this->renderContractPdf($contract);

        return response()->streamDownload(function () use ($pdfOutput) {
            echo $pdfOutput;
        }, 'Vertrag_'.$contract->id.'.pdf', [
            'Content-Type' => 'application/pdf',
        ]);
    }

    /**
     * Side-effect-free inline PDF preview for management before sending a
     * contract. Renders the exact same archive variant as the management
     * download; no status change, audit entry, number assignment, mail, order,
     * invoice or snapshot is created.
     */
    public function previewContractPdf(Request $request, $id)
    {
        $contract = $this->authorizedContract($request, $id);

        if ($contract === null) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if (! in_array($contract->status, ['draft', 'active', 'closed'], true)) {
            abort(403, 'Vorschau für diesen Vertragsstatus nicht verfügbar.');
        }

        $pdfOutput = $this->renderContractPdf($contract);

        return response()->stream(function () use ($pdfOutput) {
            echo $pdfOutput;
        }, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => 'inline; filename="Vorschau-Vertrag_'.$contract->id.'.pdf"',
            'Cache-Control' => 'no-store',
        ]);
    }

    /**
     * One loading and brand-isolation path for both management PDF responses.
     * The route is super-admin only, but a brand-bound super admin stays
     * isolated to their own brand like every other contract controller.
     */
    private function authorizedContract(Request $request, $id): ?Contract
    {
        $contract = Contract::with('signers')->findOrFail($id);

        return $this->isBrandMismatch($request->user('api'), $contract) ? null : $contract;
    }

    /**
     * Bank details and colours resolve through the brand registry: pin the
     * contract's own brand for generation instead of trusting the request
     * context (a cross-brand super admin could carry another brand). The exact
     * previous context (a custom BrandConfig included) is always restored.
     */
    private function renderContractPdf(Contract $contract): string
    {
        $brand = BrandRegistry::resolveFromContract($contract);
        $previousBrand = BrandRegistry::config();
        BrandRegistry::set($brand);

        try {
            return $this->contractPdfService->generate($contract);
        } finally {
            BrandRegistry::set($previousBrand);
        }
    }
}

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
        $contract = Contract::with('signers')->findOrFail($id);

        // The route is super-admin only, but a brand-bound super admin stays
        // isolated to their own brand like every other contract controller.
        if ($this->isBrandMismatch($request->user('api'), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if ($contract->status !== 'closed') {
            abort(403, 'Vertrag kann erst nach Schließung heruntergeladen werden.');
        }

        // Bank details and colours resolve through the brand registry: pin the
        // contract's own brand for generation instead of trusting the request
        // context (a cross-brand super admin could carry another brand).
        $brand = BrandRegistry::resolveFromContract($contract);
        // Keep the exact previous context (a custom BrandConfig included).
        $previousBrand = BrandRegistry::config();
        BrandRegistry::set($brand);

        try {
            $pdfOutput = $this->contractPdfService->generate($contract);
        } finally {
            BrandRegistry::set($previousBrand);
        }

        return response()->streamDownload(function () use ($pdfOutput) {
            echo $pdfOutput;
        }, 'Vertrag_'.$contract->id.'.pdf', [
            'Content-Type' => 'application/pdf',
        ]);
    }
}

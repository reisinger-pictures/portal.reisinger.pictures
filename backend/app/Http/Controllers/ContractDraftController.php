<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Controllers\Concerns\SerializesContracts;
use App\Http\Requests\AppendContractDraftBlocksRequest;
use App\Http\Requests\PatchContractDraftRequest;
use App\Models\Contract;
use App\Models\TextSnippet;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractPricingService;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

/**
 * Step-by-step editing of a contract draft (issues #340/#341).
 *
 * Every write stays on the existing draft row: no new contract, no
 * `content_version` bump, no lifecycle transition and no delivery side effect.
 * Status check and write share one transaction and a row lock, so a concurrent
 * transition cannot slip between them. The dispatcher reaches these endpoints with the token owner pinned on
 * `auth:api`, so the same brand gate as ContractController::show applies.
 */
class ContractDraftController extends Controller
{
    use EnforcesBrandIsolation, SerializesContracts;

    public function __construct(
        private readonly HtmlSanitizer $htmlSanitizer,
        ContractPricingService $contractPricingService,
        ContractIdentityVerificationService $identityVerificationService,
        WithdrawalPeriodService $withdrawalPeriodService,
        WithdrawalInstructionService $withdrawalInstructionService,
    ) {
        $this->contractPricingService = $contractPricingService;
        $this->identityVerificationService = $identityVerificationService;
        $this->withdrawalPeriodService = $withdrawalPeriodService;
        $this->withdrawalInstructionService = $withdrawalInstructionService;
    }

    public function append(AppendContractDraftBlocksRequest $request, $id): JsonResponse
    {
        $contract = DB::transaction(function () use ($request, $id): Contract {
            $contract = $this->draftFor($request, $id);
            $document = (string) ($contract->terms_html ?? '');

            foreach ($request->validated()['blocks'] as $block) {
                $document .= $block['kind'] === 'html'
                    ? $this->htmlSanitizer->sanitize((string) $block['html'])
                    : $this->snippetHtml($block);
            }

            $contract->update(['terms_html' => $document]);

            return $contract;
        });

        return $this->response($contract);
    }

    public function patch(PatchContractDraftRequest $request, $id): JsonResponse
    {
        $contract = DB::transaction(function () use ($request, $id): Contract {
            $contract = $this->draftFor($request, $id);
            $document = (string) ($contract->terms_html ?? '');

            foreach ($request->validated()['operations'] as $operation) {
                if ($operation['op'] === 'replace') {
                    $search = (string) $operation['search'];
                    $matches = substr_count($document, $search);
                    if ($matches !== 1) {
                        throw ValidationException::withMessages([
                            'operations' => sprintf(
                                'Der Suchtext „%s“ wurde %d Mal gefunden; für einen Patch ist genau ein Treffer erforderlich.',
                                $search,
                                $matches,
                            ),
                        ]);
                    }

                    // Sanitize only the inserted text. The existing document is
                    // byte-for-byte preserved outside the replaced spot.
                    $replacement = $this->htmlSanitizer->sanitize((string) $operation['replace']);
                    $document = str_replace($search, $replacement, $document);

                    continue;
                }

                $document .= $this->htmlSanitizer->sanitize((string) $operation['html']);
            }

            $contract->update(['terms_html' => $document]);

            return $contract;
        });

        return $this->response($contract);
    }

    /**
     * Load the draft under a row lock so the status check and the write below
     * cannot be separated by a concurrent lifecycle transition.
     */
    private function draftFor(Request $request, string $id): Contract
    {
        $contract = Contract::query()->whereKey($id)->lockForUpdate()->firstOrFail();

        if ($this->isBrandMismatch($request->user(), $contract)) {
            throw new HttpResponseException(response()->json(['error' => 'Forbidden (Brand Isolation)'], 403));
        }

        if ($contract->status !== 'draft') {
            throw new HttpResponseException(response()->json(['error' => 'Nur Entwürfe können bearbeitet werden.'], 409));
        }

        return $contract;
    }

    /** @param array<string, mixed> $block */
    private function snippetHtml(array $block): string
    {
        $query = TextSnippet::forCurrentBrand();
        if (isset($block['snippet_id']) && $block['snippet_id'] !== '') {
            $needle = (string) ($block['shortcut'] ?? $block['snippet_id']);
            $query->where('id', $block['snippet_id']);
        } else {
            $needle = (string) $block['shortcut'];
            $query->where('shortcut', $needle);
        }

        $snippet = $query->first();
        if ($snippet === null) {
            throw ValidationException::withMessages([
                'blocks' => sprintf('Textbaustein „%s“ wurde in dieser Marke nicht gefunden.', $needle),
            ]);
        }

        return $this->htmlSanitizer->sanitize((string) ($snippet->content_html ?? ''));
    }

    private function response(Contract $contract): JsonResponse
    {
        return response()->json([
            'success' => true,
            'contract' => $this->serializeContract($contract->load($this->contractReadRelations())),
        ]);
    }
}

<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Controllers\Concerns\SerializesContracts;
use App\Http\Requests\AppendContractDraftBlocksRequest;
use App\Http\Requests\PatchContractDraftRequest;
use App\Models\Contract;
use App\Models\TextSnippet;
use App\Services\ContractPricingService;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

/**
 * Step-by-step editing of a contract draft (issues #340/#341).
 *
 * Every write stays on the existing draft row: no new contract, no
 * `content_version` bump, no lifecycle transition and no delivery side effect.
 * The dispatcher reaches these endpoints with the token owner pinned on
 * `auth:api`, so the same brand gate as ContractController::show applies.
 */
class ContractDraftController extends Controller
{
    use EnforcesBrandIsolation, SerializesContracts;

    public function __construct(
        private readonly HtmlSanitizer $htmlSanitizer,
        ContractPricingService $contractPricingService,
    ) {
        $this->contractPricingService = $contractPricingService;
    }

    public function append(AppendContractDraftBlocksRequest $request, $id): JsonResponse
    {
        $contract = $this->draftFor($request, $id);
        $document = (string) ($contract->terms_html ?? '');

        foreach ($request->validated()['blocks'] as $block) {
            $document .= $block['kind'] === 'html'
                ? $this->htmlSanitizer->sanitize((string) $block['html'])
                : $this->snippetHtml($block);
        }

        $contract->update(['terms_html' => $document]);

        return $this->response($contract);
    }

    public function patch(PatchContractDraftRequest $request, $id): JsonResponse
    {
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

                $document = $this->htmlSanitizer->sanitize(
                    str_replace($search, (string) $operation['replace'], $document),
                );

                continue;
            }

            $document .= $this->htmlSanitizer->sanitize((string) $operation['html']);
        }

        $contract->update(['terms_html' => $document]);

        return $this->response($contract);
    }

    private function draftFor(Request $request, string $id): Contract
    {
        $contract = Contract::findOrFail($id);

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
            'contract' => $this->serializeContract($contract->load('signers')),
        ]);
    }
}

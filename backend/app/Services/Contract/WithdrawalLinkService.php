<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Carbon\CarbonInterface;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;

/**
 * Signed, time-limited electronic withdrawal link (§ 13a FAGG).
 *
 * The mailed link addresses the frontend route and binds the contract, the
 * signer and the signer's e-mail. The e-mail binding is an opaque HMAC token,
 * so the address itself never appears in the URL, the browser history or a
 * server access log. The frontend forwards the signed query string verbatim;
 * the API validates a relative Laravel signature (contract, signer, token,
 * expiry), so neither another host nor another signer can reuse the link.
 */
final class WithdrawalLinkService
{
    private const TOKEN_LENGTH = 40;

    /**
     * Opaque binding for exactly this signer and the address on file.
     */
    public function token(ContractSigner $signer): string
    {
        return substr(
            hash_hmac(
                'sha256',
                (string) $signer->getKey().'|'.Str::lower(trim((string) $signer->email)),
                (string) config('app.key'),
            ),
            0,
            self::TOKEN_LENGTH,
        );
    }

    /**
     * The mailed URL: the branded frontend route plus the signed API query.
     */
    public function url(Contract $contract, ContractSigner $signer, CarbonInterface $expiresAt): string
    {
        $base = rtrim(BrandRegistry::frontendUrl(BrandRegistry::resolveFromContract($contract)), '/');
        $contractId = (string) $contract->getKey();

        $apiUrl = URL::temporarySignedRoute('api.withdrawal.form.show', $expiresAt, [
            'contract' => $contractId,
            'signer' => (string) $signer->getKey(),
            'token' => $this->token($signer),
        ], false);

        return $base.WithdrawalInstructionService::FUNCTION_PATH.'/'.rawurlencode($contractId).'?'.Str::after($apiUrl, '?');
    }

    /**
     * Resolve the signer bound by the signed query. There is no fallback to a
     * first signer or to the billing address.
     *
     * @return array{contract: Contract, signer: ContractSigner}|null
     */
    public function resolve(Request $request, string $contractId): ?array
    {
        if (! Str::isUuid($contractId)) {
            return null;
        }

        $contract = Contract::query()->find($contractId);

        if ($contract === null || $contract->type !== 'contract') {
            return null;
        }

        if (! BrandRegistry::resourceMatchesBrand($contract->brand, BrandRegistry::currentIdOrNull())) {
            return null;
        }

        $classification = ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );

        if (! ContractLegalClassification::hasWithdrawalRight($classification)) {
            return null;
        }

        $signerId = trim((string) $request->query('signer', ''));
        $token = (string) $request->query('token', '');

        if ($signerId === '' || $token === '') {
            return null;
        }

        $signer = ContractSigner::query()
            ->whereKey($signerId)
            ->where('contract_id', $contract->getKey())
            ->first();

        if ($signer === null || ! hash_equals($this->token($signer), $token)) {
            return null;
        }

        return [
            'contract' => $contract,
            'signer' => $signer,
        ];
    }
}

import { t } from "@lingui/core/macro";
import {useState} from 'react';
import useSWR from 'swr';
import {useLocation} from 'react-router-dom';
import {completeActionDraft, fetchActionDraft, type ActionDraftDetailResponse} from '../api';

/** Query keys of the two links that open the contract editor prefilled. */
export const CONTRACT_QUERY_PARAM = 'contract';
export const CLOSE_DRAFT_QUERY_PARAM = 'closeDraft';
/** Key inside `action_drafts.payload` for a `contract_close` action. */
export const CONTRACT_ID_PAYLOAD_KEY = 'contract_id';

/** Contract and draft keys are UUIDs; anything else is not followed. */
const ENTITY_ID = /^[0-9a-fA-F-]{8,64}$/;

const isEntityId = (value: string | null): value is string => value !== null && ENTITY_ID.test(value);

const hasStatus = (error: unknown, status: number): boolean =>
    typeof error === 'object' && error !== null && 'status' in error && error.status === status;

/**
 * Resolve a portal link to the contract the editor should open.
 *
 * `?contract=` names a contract directly (the `portal_url` from contract
 * serialization); `?closeDraft=` names an action draft whose payload carries
 * the contract. The human still performs the close in the editor; this hook
 * only marks the draft completed afterwards and reports a 409 as a hint.
 */
export function useContractPrefill() {
    const {search} = useLocation();
    const params = new URLSearchParams(search);
    const directParam = params.get(CONTRACT_QUERY_PARAM);
    const closeDraftParam = params.get(CLOSE_DRAFT_QUERY_PARAM);
    const directContractId = isEntityId(directParam) ? directParam : null;
    const draftId = isEntityId(closeDraftParam) ? closeDraftParam : null;

    const [completionConflict, setCompletionConflict] = useState(false);
    const fetchDraft = draftId !== null ? () => fetchActionDraft(draftId) : null;
    const {data, error: loadError, isLoading} = useSWR<ActionDraftDetailResponse>(
        draftId !== null ? `contract-close-draft:${draftId}` : null,
        fetchDraft,
    );

    const payloadId = data?.draft.payload?.[CONTRACT_ID_PAYLOAD_KEY];
    const payloadContractId = typeof payloadId === 'string' ? payloadId : null;
    const draftContractId = isEntityId(payloadContractId) ? payloadContractId : null;

    const completeDraft = async (): Promise<void> => {
        if (draftId === null) return;
        try {
            await completeActionDraft(draftId);
        } catch (error: unknown) {
            if (hasStatus(error, 409)) {
                setCompletionConflict(true);
                return;
            }
            throw error;
        }
    };

    const invalidParamError = (directParam !== null && directContractId === null)
        || (closeDraftParam !== null && draftId === null)
        ? t`Der Link enthält keine gültige Vertrags- oder Entwurfskennung.`
        : null;

    const error = completionConflict
        ? t`Der Aktions-Entwurf wurde bereits abgeschlossen oder parallel bearbeitet.`
        : loadError !== undefined && loadError !== null
            ? t`Der Aktions-Entwurf konnte nicht geladen werden.`
            : draftId !== null && !isLoading && draftContractId === null
                ? t`Der Aktions-Entwurf enthält keinen gültigen Vertrag.`
                : invalidParamError;

    return {
        targetContractId: draftId !== null ? draftContractId : directContractId,
        draftId,
        completeDraft,
        error,
        isLoadingDraft: draftId !== null && isLoading,
    };
}

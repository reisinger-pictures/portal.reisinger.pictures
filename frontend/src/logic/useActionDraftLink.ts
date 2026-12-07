import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Query parameters the backend puts on its `confirmation_url` values. */
// `closeDraft` is deliberately absent: it opens the prefilled contract editor
// and is consumed by `useContractPrefill` there.
// `mailDraft` and `inviteDraft` are consumed by `useActionDraftPrefill` in the
// target domain view instead: they open the prefilled mail/invite surface and
// are completed there by a human.
export const DRAFT_QUERY_PARAMS = ['draft', 'collectiveInvoiceDraft'] as const;

/** A draft id is a UUID; anything else is not followed. */
const DRAFT_ID = /^[0-9a-fA-F-]{8,64}$/;

/**
 * Consumption path for the MCP confirmation links.
 *
 * `confirmation_url` opens an existing domain page with `?draft=<id>` (and the
 * per-action variants). The review surface for a pre-filled action is the draft
 * detail page, so the parameter is not ignored: it redirects there, where the
 * human sees the full payload, reaches the domain action and records the
 * confirmation. Without this the link would land on a list and the id would be
 * lost.
 */
export function useActionDraftLink(): void {
    const navigate = useNavigate();
    const { pathname, search } = useLocation();

    useEffect(() => {
        const params = new URLSearchParams(search);
        for (const name of DRAFT_QUERY_PARAMS) {
            const id = params.get(name);
            if (id !== null && DRAFT_ID.test(id)) {
                navigate(`/aktionen/${encodeURIComponent(id)}`, { replace: true });
                return;
            }
        }
    }, [navigate, pathname, search]);
}

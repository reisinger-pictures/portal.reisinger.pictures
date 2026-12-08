import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    completeActionDraft,
    fetchActionDraft,
    type ActionDraftDetail,
    type ApiError,
} from '../api';

/** Domain surfaces that consume their confirmation-link parameter themselves. */
export type DraftPrefillParam = 'mailDraft' | 'inviteDraft' | 'draft' | 'collectiveInvoiceDraft';

const DRAFT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDraftUuid(value: string): boolean {
    return DRAFT_UUID.test(value);
}

function prefillError(cause: unknown, fallback: string): Error {
    const status = (cause as ApiError).status;
    if (status === 404) return new Error('Entwurf nicht gefunden.');
    if (status === 409) {
        return new Error('Der Entwurf wurde bereits abgeschlossen. Die Aktion wurde nicht erneut ausgeführt.');
    }
    return new Error(cause instanceof Error && cause.message !== '' ? cause.message : fallback);
}

/**
 * One load result, tagged with the draft id it belongs to. Tagging lets the
 * hook derive `draft`, `error` and `isLoading` during render instead of setting
 * them synchronously inside the effect, which React's lint rules reject
 * ("calling setState in an effect body causes cascading renders").
 */
interface PrefillState {
    /** Draft id this result belongs to; `''` while nothing was loaded. */
    id: string;
    draft: ActionDraftDetail | null;
    error: Error | null;
    /** A message that must survive `clearParam` (a tolerated completion 409). */
    hint: Error | null;
}

const NO_RESULT: PrefillState = { id: '', draft: null, error: null, hint: null };

/**
 * Loads the draft named by `?<param>=<uuid>` so a domain view can prefill its
 * own action UI. Loading and completing stay separate from the action itself:
 * `completeDraft` only records the human confirmation (409 is tolerated) and
 * removes the query parameter so a refresh cannot fire the same action twice.
 */
export function useActionDraftPrefill(paramName: DraftPrefillParam) {
    const [searchParams, setSearchParams] = useSearchParams();
    const rawId = searchParams.get(paramName) ?? '';
    const id = isDraftUuid(rawId) ? rawId : '';

    const [result, setResult] = useState<PrefillState>(NO_RESULT);

    const loaded = id !== '' && result.id === id;
    const invalidId = rawId !== '' && id === '' ? new Error('Ungültige Entwurfskennung.') : null;
    const draft = loaded ? result.draft : null;
    // A tolerated completion hint belongs to the link it consumed: it stays
    // visible while no link parameter is set and disappears as soon as a new
    // draft link arrives, so a stale 409 never overlaps the next draft.
    const error = loaded ? result.error : (invalidId ?? (rawId === '' ? result.hint : null));
    const isLoading = id !== '' && !loaded;

    /**
     * No `requestedId` ref guard here: StrictMode runs a mount effect twice, and
     * a "already requested" flag makes the second run return before it clears
     * the first run's cancelled flag. The first response would then be dropped
     * and never replaced — the draft stays `null` and the surface silently does
     * nothing. `[id]` is the only reason to fetch again, so the dependency
     * array alone prevents duplicate requests in normal operation.
     */
    useEffect(() => {
        if (id === '') return;
        let cancelled = false;
        void fetchActionDraft(id)
            .then(response => {
                if (!cancelled) setResult({ id, draft: response.draft, error: null, hint: null });
            })
            .catch((cause: unknown) => {
                if (!cancelled) {
                    setResult({
                        id,
                        draft: null,
                        error: prefillError(cause, 'Entwurf konnte nicht geladen werden.'),
                        hint: null,
                    });
                }
            });

        return () => {
            cancelled = true;
        };
    }, [id]);

    const removeParam = () => {
        setSearchParams(previous => {
            if (!previous.has(paramName)) return previous;
            const next = new URLSearchParams(previous);
            next.delete(paramName);
            return next;
        }, { replace: true });
    };

    const clearParam = () => {
        // The domain views derive their hint from `draft` and `error`, so
        // removing only the URL parameter would leave an unclosable alert.
        setResult(NO_RESULT);
        removeParam();
    };

    const completeDraft = async (): Promise<boolean> => {
        if (id === '') return false;
        try {
            await completeActionDraft(id);
            // A completed draft must stop driving the surface: the domain
            // modal closes because `prefillActive` is derived from this state.
            clearParam();
            return true;
        } catch (cause) {
            // A competing transition (or an already completed draft) is not a
            // failure of the human action: keep the domain result, show a hint
            // and still consume the link.
            const status = (cause as ApiError).status;
            const failure = prefillError(cause, 'Der Entwurf konnte nicht abgeschlossen werden.');
            if (status === 409) {
                // The hint is stored next to the cleared result, not after it:
                // consuming the link also clears `error`, and the 409 message
                // must stay visible until dismissed.
                setResult({ ...NO_RESULT, hint: failure });
                removeParam();
                return false;
            }
            setResult(previous => ({ ...previous, error: failure, hint: null }));
            return false;
        }
    };

    return {
        draft,
        payload: draft?.payload ?? {},
        error,
        isLoading,
        completeDraft,
        clearParam,
    };
}

import { useEffect, useRef, useState } from 'react';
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
 * Loads the draft named by `?<param>=<uuid>` so a domain view can prefill its
 * own action UI. Loading and completing stay separate from the action itself:
 * `completeDraft` only records the human confirmation (409 is tolerated) and
 * removes the query parameter so a refresh cannot fire the same action twice.
 */
export function useActionDraftPrefill(paramName: DraftPrefillParam) {
    const [searchParams, setSearchParams] = useSearchParams();
    const rawId = searchParams.get(paramName) ?? '';
    const id = isDraftUuid(rawId) ? rawId : '';

    const [draft, setDraft] = useState<ActionDraftDetail | null>(null);
    const [error, setError] = useState<Error | null>(
        () => rawId !== '' && id === '' ? new Error('Ungültige Entwurfskennung.') : null,
    );
    const [isLoading, setIsLoading] = useState(id !== '');
    const requestedId = useRef('');

    useEffect(() => {
        if (id === '' || requestedId.current === id) return;
        requestedId.current = id;
        let cancelled = false;
        setIsLoading(true);
        setError(null);
        void fetchActionDraft(id)
            .then(response => {
                if (!cancelled) setDraft(response.draft);
            })
            .catch((cause: unknown) => {
                if (!cancelled) setError(prefillError(cause, 'Entwurf konnte nicht geladen werden.'));
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [id]);

    const clearParam = () => {
        // The domain views derive their hint from `draft` and `error`, so
        // removing only the URL parameter would leave an unclosable alert.
        setDraft(null);
        setError(null);
        setSearchParams(previous => {
            if (!previous.has(paramName)) return previous;
            const next = new URLSearchParams(previous);
            next.delete(paramName);
            return next;
        }, { replace: true });
    };

    const completeDraft = async (): Promise<boolean> => {
        if (id === '') return false;
        try {
            await completeActionDraft(id);
            // A completed draft must stop driving the surface: the domain
            // modal closes because `prefillActive` is derived from this state.
            setDraft(null);
            clearParam();
            return true;
        } catch (cause) {
            // A competing transition (or an already completed draft) is not a
            // failure of the human action: keep the domain result, show a hint
            // and still consume the link.
            const status = (cause as ApiError).status;
            if (status === 409) {
                setDraft(null);
                clearParam();
            }
            // Set the hint after clearParam: clearing the parameter also clears
            // `error`, but the 409 message must stay visible until dismissed.
            setError(prefillError(cause, 'Der Entwurf konnte nicht abgeschlossen werden.'));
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

import {Trans} from '@lingui/react/macro';

/**
 * #308: the full-viewport drop hint. It lives inside `<main>` so E2E locators
 * stay scoped to that landmark, and it never intercepts the drop itself.
 * `!my-0` cancels the parent's `space-y-6` margin on this fixed child — without
 * it the overlay is 24 px short on every viewport.
 */
export default function EaFullPageDropOverlay({isDragging}: {isDragging: boolean}) {
    if (!isDragging) return null;

    return (
        <div role="status" data-testid="ea-fullpage-drop-overlay"
             className="fixed inset-0 z-50 !my-0 flex items-center justify-center bg-base-100/80 backdrop-blur-sm pointer-events-none">
            <div className="rounded-box border-4 border-dashed border-primary bg-base-100 p-6 text-center text-primary md:p-10">
                <span className="iconify mdi--upload text-6xl mb-2" aria-hidden="true"/>
                <h2 className="text-2xl font-bold"><Trans>Datei hier ablegen</Trans></h2>
                <p><Trans>Die Datei wird zuerst geprüft und als Vorschau gezeigt — sie wird noch nicht hochgeladen oder gebucht.</Trans></p>
            </div>
        </div>
    );
}

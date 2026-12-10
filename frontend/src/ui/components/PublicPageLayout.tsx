import type { ReactNode } from 'react';
import { Trans } from "@lingui/react/macro";

/**
 * Reduced public layout for the token-based contract pages (join/sign).
 *
 * VT-15: signers arrive via a personal link without an account, so the
 * pages must not render the internal portal chrome (sidebar, global search,
 * menu button) that `PageLayout`/`DashboardLayout` provide for logged-in
 * staff. Only a slim brand header and the `<main>` landmark remain — the
 * landmark stays so every `<main>`-scoped locator keeps working.
 */
export default function PublicPageLayout({ children }: { children: ReactNode }) {
    return (
        <main className="min-h-dvh bg-base-200 flex flex-col">
            <header className="border-b border-base-300 bg-base-100">
                <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 p-4">
                    <span className="flex items-center gap-2 font-bold">
                        <span className="iconify mdi--file-sign text-primary text-xl" aria-hidden="true"></span>
                        <Trans>Vertrag</Trans>
                    </span>
                    <a href="/" className="link link-primary inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold"><Trans>Zur Startseite</Trans></a>
                </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>
    );
}

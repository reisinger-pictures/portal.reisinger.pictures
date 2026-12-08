/**
 * Narrow rule for the optional "Ausweisdokument" hint in the contract editor.
 *
 * The shooting categories `akt` and `boudoir` live in the encrypted
 * `ModelProfile.answers` and are not part of `ContractFormData`. The editor
 * therefore never infers a category from roles, terms, birthdate or an email
 * match: it can only show the hint when a caller supplies an explicit category
 * list. An absent, empty or unknown category keeps the hint hidden (Issue #343,
 * owner decision 2026-12-07).
 */
const HINT_CATEGORIES = new Set(['akt', 'boudoir']);

export function needsIdentityDocumentHint(categories: readonly string[] | null | undefined): boolean {
    if (!Array.isArray(categories)) return false;

    return categories.some(category =>
        typeof category === 'string' && HINT_CATEGORIES.has(category.trim().toLowerCase()));
}

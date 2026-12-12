import { describe, expect, it } from 'vitest';
// The action-row grid contract lives in exactly one stylesheet, so it is
// asserted exactly once here — the same pattern ModalShell uses for the
// dialog-height rules that jsdom cannot lay out.
import indexCss from '../../index.css?raw';

/**
 * D-134 / #307: dialog and form action rows all come from the shared
 * `form-actions*` utilities. Each utility cuts the same responsive break at
 * 40rem and makes every child fill its cell, so no caller needs per-button
 * `w-full`. The stylesheet is the contract; a class-name assertion in a
 * component test only proves the class was emitted, not what it does.
 */
describe('form-actions grid contract', () => {
    const utilityBody = (name: string): string =>
        new RegExp(`@utility ${name} \\{([\\s\\S]*?)\\n\\}`).exec(indexCss)?.[1] ?? '';

    it.each([
        ['form-actions', 2],
        ['form-actions-3', 3],
        ['form-actions-5', 5],
        // #391: sechs Intake-Aktionen; die sechs Spalten greifen erst ab 64rem.
        ['form-actions-6', 6],
    ] as const)('%s fills its cell and uses %i columns from 40rem', (name, columns) => {
        const rule = utilityBody(name);

        expect(rule).toContain('display: grid;');
        expect(rule).toContain('& > * {');
        expect(rule).toContain('width: 100%;');
        expect(rule).toContain('@media (min-width: 40rem) {');
        expect(rule).toContain(`grid-template-columns: repeat(${columns}, minmax(0, 1fr));`);
    });

    // #468: a single action in the two-column `form-actions` row spans the
    // full row (no half-width save button); two actions keep their halves
    // because `:only-child` does not match then.
    it('form-actions lets a lone child span the full row (#468)', () => {
        const rule = utilityBody('form-actions');

        expect(rule).toContain('& > :only-child {');
        expect(rule).toContain('grid-column: 1 / -1;');
    });

    it('does not keep an unused four-column utility (#307)', () => {
        expect(indexCss).not.toContain('@utility form-actions-4 {');
        expect(indexCss).not.toContain('repeat(4, minmax(0, 1fr))');
    });
});

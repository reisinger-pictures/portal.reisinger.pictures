/**
 * #314 — jsdom has no layout, so the width contract is pinned at its source.
 *
 * The stylesheet, not a component, owns the rule: a `.select` inside a
 * `.form-control` should fill its cell like the sibling `.input`, while a
 * select that asks for its own width (`w-24`, `max-w-24`, `flex-1` in table
 * rows) keeps it. That is why the rule is scoped and has zero specificity.
 * It sits in `utilities` because daisyUI's own `.select` width is layered
 * earlier — a `base` rule measures 320px instead of the cell's 352px.
 */
import { describe, expect, it } from 'vitest';
import indexCss from '../index.css?raw';

describe('form-control select width (#314)', () => {
    it('fills the cell for a select that is a direct child of .form-control', () => {
        const utilities = /@layer utilities \{([\s\S]*?)\n\}/.exec(indexCss);
        expect(utilities, 'index.css must have a utilities layer').not.toBeNull();
        expect(utilities![1]).toMatch(/:where\(\.form-control > select\.select\) \{\s*@apply w-full;\s*\}/);
    });

    // RT-09: browser printing must drop the app shell, release the viewport-
    // sized dashboard wrappers and un-clip main so legal pages print in full.
    it('hides the app shell and releases dashboard clipping for print (RT-09)', () => {
        const printBlock = /@media print \{([\s\S]*?)\n\}/.exec(indexCss);
        expect(printBlock, 'index.css must have a print block').not.toBeNull();
        expect(printBlock![1]).toMatch(/aside,\s*header,\s*nav\s*\{[^}]*display:\s*none/);
        expect(printBlock![1]).toMatch(/html,[\s\S]*?#root,[\s\S]*?\.h-screen > \.flex-1\s*\{[^}]*height:\s*auto/);
        expect(printBlock![1]).toMatch(/\.overflow-hidden,[\s\S]*?\.overflow-y-auto\s*\{[^}]*overflow:\s*visible/);
        expect(printBlock![1]).toMatch(/main\s*\{[^}]*flex:\s*initial[^}]*overflow:\s*visible/);
    });

    it('does not make every .select full width', () => {
        // An unscoped rule would take the narrow selects with it, so the
        // width default must stay limited to the `.form-control` cell.
        const unscoped = indexCss.split('\n')
            .filter((line) => /^\s*\.select\s*\{\s*@apply\s+w-full;/.test(line));
        expect(unscoped).toEqual([]);
    });
});

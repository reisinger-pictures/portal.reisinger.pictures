import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    EA_MONTH_OWNERS,
    EA_STATE_SHARD_SPECS,
    isStateShardSpec,
} from '../../../tests/e2e/admin/ea/ea-month-ownership';

/**
 * #432 — the build goes red when two state-shard specs claim the same
 * `(year, month)`.
 *
 * The registry is the source of truth. This guard checks it in both directions
 * (every registered month is in its spec, every month literal in that spec is
 * registered), verifies the matrix entry and its `--grep-invert` exclusions,
 * and rejects duplicates. It needs no server and no database.
 *
 * Blind spot, named: months computed from the current date (travel booking,
 * upload intake) are not literals and live outside the registry — those specs
 * declare the matching `ea-month-<current>` lock themselves. This guard covers
 * the registry specs' literals and lock names, not dynamic months.
 */
const EA_DIR = path.resolve(process.cwd(), 'tests/e2e/admin/ea');
const CI_FILE = path.resolve(process.cwd(), '../.github/workflows/ci.yml');

const stripComments = (source: string): string => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const MONTH_PATTERNS = [
    // `month = 9`, `month: 6`, `SCOPE_MONTH = 9`, `readMonth = 12`, …
    /\b\w*[Mm]onth\w*\s*[:=]\s*(\d{1,2})\b/gi,
    // Lock names are month claims too (`ea-month-2026-12`).
    /ea-month-\d{4}-(\d{2})\b/g,
    /[?&]monat=(\d{1,2})\b/gi,
];

/** All numeric month literals in a spec, deduplicated and sorted. */
function monthLiterals(source: string): number[] {
    const months = new Set<number>();
    const stripped = stripComments(source);

    for (const pattern of MONTH_PATTERNS) {
        for (const match of stripped.matchAll(pattern)) {
            const month = Number(match[1]);
            if (Number.isInteger(month) && month >= 1 && month <= 12) months.add(month);
        }
    }

    return [...months].sort((left, right) => left - right);
}

function specFiles(): string[] {
    return readdirSync(EA_DIR).filter(name => name.endsWith('.spec.ts')).sort();
}

function matrixArgs(entryName: string): string {
    const line = readFileSync(CI_FILE, 'utf8')
        .split('\n')
        .find(candidate => candidate.includes(`name: '${entryName}'`));

    expect(line, `matrix entry ${entryName} is missing from ci.yml`).toBeDefined();

    const match = /args: '([^']+)'/.exec(line ?? '');
    expect(match, `matrix entry ${entryName} has no args`).not.toBeNull();

    return (match as RegExpExecArray)[1];
}

describe('EA month ownership registry', () => {
    it('registers only existing specs and every state-shard spec from the matrix', () => {
        const files = specFiles();

        for (const owner of EA_MONTH_OWNERS) {
            expect(files, `${owner.spec} is registered but missing`).toContain(owner.spec);
        }

        const grep = /--grep "([^"]+)"/.exec(matrixArgs('EA (Monatszustand)'));
        expect(grep, 'the state shard matrix entry has no --grep').not.toBeNull();

        const matrixSpecs = (grep as RegExpExecArray)[1]
            .split('|')
            .map(name => `${name}.spec.ts`)
            .sort();

        expect(matrixSpecs, 'matrix state shard and registry disagree')
            .toEqual([...EA_STATE_SHARD_SPECS].sort());

        for (const file of files) {
            const matchesStateShard = matrixSpecs.includes(file);
            expect(isStateShardSpec(file), `${file} must be registered in ea-month-ownership.ts`)
                .toBe(matchesStateShard);
        }
    });

    it('excludes every state-shard spec from both parallel EA/Public entries', () => {
        for (const entry of ['Desktop (EA/Public) 1/4', 'Desktop (EA/Public) 2/4',
            'Desktop (EA/Public) 3/4', 'Desktop (EA/Public) 4/4',
            'Mobile (EA/Public) 1/4', 'Mobile (EA/Public) 2/4',
            'Mobile (EA/Public) 3/4', 'Mobile (EA/Public) 4/4']) {
            const args = matrixArgs(entry);
            const invert = /--grep-invert "([^"]+)"/.exec(args);
            expect(invert, `${entry} has no --grep-invert`).not.toBeNull();

            for (const spec of EA_STATE_SHARD_SPECS) {
                expect((invert as RegExpExecArray)[1], `${entry} does not invert ${spec}`)
                    .toContain(spec.replace(/\.spec\.ts$/, ''));
            }
        }
    });

    it('matches the registry against the spec contents in both directions', () => {
        for (const owner of EA_MONTH_OWNERS) {
            const source = readFileSync(path.join(EA_DIR, owner.spec), 'utf8');
            const expected = [...new Set([...owner.months, ...(owner.readMonths ?? [])])]
                .sort((left, right) => left - right);
            expect(monthLiterals(source), `${owner.spec} month literals`)
                .toEqual(expected);
        }
    });

    it('has no duplicate (year, month) owner and no empty reason', () => {
        const seen = new Map<string, string>();

        for (const owner of EA_MONTH_OWNERS) {
            expect(owner.reason.trim(), `${owner.spec} needs a reason`).not.toBe('');

            for (const month of owner.months) {
                const key = `${owner.year}-${month}`;
                const previous = seen.get(key);
                expect(previous, `${owner.spec} and ${previous ?? '?'} both own ${key}`)
                    .toBeUndefined();
                seen.set(key, owner.spec);
            }
        }
    });
});

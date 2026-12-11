/**
 * Exclusive month ownership for the `EA (Monatszustand)` shard (#432).
 *
 * A month is a shared, irreversible server resource. These specs are allowed
 * to close/sign a month and therefore run in their own CI job with its own
 * database at `--workers=2`; concurrency inside the job is serialized by the
 * named `lock: 'ea-month-<year>-<MM>'` mutex, not by a serial lane. The
 * registry is the single source of truth for which `(year, month)` each of
 * them owns; `e2eMonthOwnership.test.ts` compares it with the spec contents
 * and the matrix entry in both directions and fails on a duplicate.
 *
 * Parallel EA specs may touch the same calendar month because every matrix job
 * has its own database, and locally repeated state is addressed by the
 * `/api/test/ea/reset-month` helper. This registry deliberately covers the
 * irreversible owners — the set whose collision actually poisons a later run.
 */
export interface EaMonthOwner {
    /** File name inside `frontend/tests/e2e/admin/ea/`. */
    spec: string;
    year: number;
    /** Every month the spec explicitly owns. Empty for a year-only spec. */
    months: readonly number[];
    /**
     * Months the spec only reads (and locks against their owner) without
     * owning them — e.g. the default month a cockpit view opens on.
     */
    readMonths?: readonly number[];
    reason: string;
}

export const EA_MONTH_OWNERS: readonly EaMonthOwner[] = [
    {
        spec: 'ea-closing-preparation.spec.ts',
        year: 2026,
        months: [5],
        readMonths: [12],
        reason: 'assigns the year-wide NE number series and creates a month fixture; the year preparation also writes the December series',
    },
    {
        spec: 'ea-month-close.spec.ts',
        year: 2026,
        months: [2],
        reason: 'closes and signs a month, then makes it dirty',
    },
    {
        spec: 'ea-monthly-signature-upload.spec.ts',
        year: 2026,
        months: [1, 3, 7, 8, 10],
        reason: 'uploads signed monthly PDFs and closes those months',
    },
    {
        spec: 'ea-signature-upload.spec.ts',
        year: 2026,
        months: [9],
        reason: 'expects an untouched month and signs/closes it',
    },
    {
        spec: 'ea-export.spec.ts',
        year: 2026,
        months: [11],
        readMonths: [12],
        reason: 'closes November and reads the default December month under its owner lock',
    },
    {
        spec: 'ea-year-pdf.spec.ts',
        year: 2026,
        months: [],
        reason: 'signs the year-only PDF; no month ownership',
    },
    {
        spec: 'ea-month-close-receipts.spec.ts',
        year: 2026,
        months: [4, 6],
        reason: 'blocks and then closes the receipt-gated months, one per test',
    },
    {
        spec: 'ea-year-report-link.spec.ts',
        year: 2026,
        months: [],
        readMonths: [12],
        reason: 'triggers the year-wide closing preparation (December series included) and reads the year PDF',
    },
    {
        spec: 'ea-month-irreversibility.spec.ts',
        year: 2026,
        months: [12],
        reason: 'the explicit serial suite for booking → close → lock/dirty',
    },
];

/** Spec file names that must run in the state shard, in matrix order. */
export const EA_STATE_SHARD_SPECS: readonly string[] = EA_MONTH_OWNERS.map(owner => owner.spec);

export function isStateShardSpec(fileName: string): boolean {
    return EA_STATE_SHARD_SPECS.includes(fileName);
}

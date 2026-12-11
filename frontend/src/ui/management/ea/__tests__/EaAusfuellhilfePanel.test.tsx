import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { useEaAusfuellhilfe, type EaAusfuellhilfe } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaAusfuellhilfePanel from '../EaAusfuellhilfePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaAusfuellhilfe: vi.fn()};
});

const payload: EaAusfuellhilfe = {
    year: 2026,
    units: {money: 'cents', time: 'minutes', rate: 'per-10000'},
    notice: 'D-91: Die Steuererklärung wird manuell in FinanzOnline eingetragen; das Portal liefert Werte, keine elektronische Übermittlung.',
    empty_is_null: true,
    sections: [
        {
            id: 'e1a',
            title_de: 'E1A-Kennzahlen',
            fields: [
                {
                    order: 2,
                    sheet: 'E1A',
                    cell: 'C40',
                    kz: 'E40',
                    label_de: 'Arbeitsplatzpauschale',
                    value_cents: 40000,
                    value_text: null,
                    unit: 'cents',
                    source: 'EaTaxStatementService',
                    deviations: [{code: 'D-79', text_de: 'Das Portal verwendet den FSVG-Mindestsockel.'}],
                },
                {
                    order: 1,
                    sheet: 'E1A',
                    cell: 'C39',
                    kz: '9216',
                    label_de: 'Ergonomisches Mobiliar',
                    value_cents: null,
                    value_text: null,
                    unit: 'cents',
                    source: 'EaTaxStatementService',
                    deviations: [],
                },
                {
                    order: 3,
                    sheet: 'Ü',
                    cell: 'U11',
                    kz: '245',
                    label_de: 'Nichtselbständige Einkünfte',
                    value_cents: null,
                    value_text: '8:30',
                    unit: 'minutes',
                    source: 'EaHoursService',
                    deviations: [],
                },
            ],
        },
    ],
};

function swrResult(data: unknown, overrides: {error?: unknown; isLoading?: boolean} = {}) {
    return {data, error: undefined, isLoading: false, isValidating: false, mutate: vi.fn(), ...overrides};
}

function mockPayload(value: unknown) {
    vi.mocked(useEaAusfuellhilfe).mockReturnValue(
        swrResult(value) as unknown as ReturnType<typeof useEaAusfuellhilfe>,
    );
}

/** #150: the API serves E1A!C6 as a text field with the stored ÖNACE code or null. */
function payloadWithC6(valueText: string | null): EaAusfuellhilfe {
    return {
        ...payload,
        sections: payload.sections.map((section) => section.id === 'e1a'
            ? {
                ...section,
                fields: [
                    {
                        order: 0,
                        sheet: 'E1A',
                        cell: 'C6',
                        kz: null,
                        label_de: 'Branchenkennzahl',
                        value_cents: null,
                        value_text: valueText,
                        unit: 'TEXT',
                        source: 'settings.branchenkennzahl',
                        deviations: [],
                    },
                    ...section.fields,
                ],
            }
            : section),
    };
}

function c6Row(): HTMLElement {
    const section = screen.getByRole('heading', {name: 'E1A-Kennzahlen'}).closest('section');
    expect(section).not.toBeNull();
    const row = within(section as HTMLElement).getAllByRole('row')[1];
    expect(within(row).getByText('E1A!C6')).toBeVisible();
    return row;
}

describe('EaAusfuellhilfePanel', () => {
    it('shows the D-91 boundary notice and a downloadable PDF link', () => {
        mockPayload(payload);
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        expect(screen.getByRole('status')).toHaveTextContent('D-91: Die Steuererklärung wird manuell in FinanzOnline eingetragen');
        const link = screen.getByRole('link', {name: 'Ausfüllhilfe als PDF herunterladen'});
        expect(link).toHaveAttribute('href', '/api/management/ea/pdf/ausfuellhilfe?year=2026');
        expect(link).toHaveAttribute('download');
    });

    it('renders fields in ODS order with KZ badges, Euro values and empty values', () => {
        mockPayload(payload);
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        const section = screen.getByRole('heading', {name: 'E1A-Kennzahlen'}).closest('section');
        expect(section).not.toBeNull();
        const rows = within(section as HTMLElement).getAllByRole('row');
        expect(rows[1]).toHaveTextContent('Ergonomisches Mobiliar');
        expect(rows[1]).toHaveTextContent('—');
        expect(rows[2]).toHaveTextContent('Arbeitsplatzpauschale');
        expect(rows[2]).toHaveTextContent('400,00');
        expect(rows[3]).toHaveTextContent('Nichtselbständige Einkünfte');
        // AW-18: die Dauer steht ausgeschrieben statt „8:30 Min.“.
        expect(rows[3]).toHaveTextContent('8 Std. 30 Min.');

        expect(within(rows[1]).getByText('9216')).toHaveClass('badge', 'badge-outline');
        expect(within(rows[2]).getByText('E1A!C40')).toBeVisible();
    });

    it('marks deviations with a warning code and explains them in German', () => {
        mockPayload(payload);
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        const summary = screen.getByText(/⚠ D-79/);
        expect(summary).toHaveClass('min-h-11');
        expect(summary).toHaveAttribute('title', 'Das Portal verwendet den FSVG-Mindestsockel.');
        expect(summary.closest('details')).toHaveTextContent('Das Portal verwendet den FSVG-Mindestsockel.');
    });

    it('reports a load error instead of showing an empty table', () => {
        vi.mocked(useEaAusfuellhilfe).mockReturnValue(
            swrResult(undefined, {error: new Error('offline')}) as unknown as ReturnType<typeof useEaAusfuellhilfe>,
        );
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        expect(screen.getByRole('alert')).toHaveTextContent('Die Ausfüllhilfe konnte nicht geladen werden.');
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    // AW-18: ohne Abschnitte steht ein deutscher Leerzustand mit nächstem Schritt.
    it('shows a German empty state when there are no sections yet (AW-18)', () => {
        mockPayload({...payload, sections: []});
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        expect(screen.getByText(/Noch keine Werte für 2026/)).toBeVisible();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('shows E1A!C6 with the saved Branchenkennzahl without recalculating it', () => {
        mockPayload(payloadWithC6('742'));
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        const row = c6Row();
        expect(row).toHaveTextContent('C6 – Branchenkennzahl');
        // AW-18: die interne Quelle steht nicht mehr in der Tabelle.
        expect(row).not.toHaveTextContent('settings.branchenkennzahl');
        const valueCell = within(row).getAllByRole('cell')[4];
        expect(valueCell).toHaveTextContent('742');
        expect(valueCell).not.toHaveTextContent('€');
    });

    it('shows an empty marker when the E1A!C6 Branchenkennzahl is null', () => {
        mockPayload(payloadWithC6(null));
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        const row = c6Row();
        expect(row).toHaveTextContent('C6 – Branchenkennzahl');
        const valueCell = within(row).getAllByRole('cell')[4];
        expect(valueCell).toHaveTextContent('—');
        expect(valueCell).not.toHaveTextContent('€');
    });

    /** #196: the rental result row shows KZ 9414 and the pinned cell labels. */
    it('shows the E1B rental result with its Kennzahl 9414 and artifact labels', () => {
        mockPayload({
            ...payload,
            sections: [
                ...payload.sections,
                {
                    id: 'E1B',
                    title_de: 'E1B Vermietung und Verpachtung',
                    fields: [
                        {
                            order: 1,
                            sheet: 'E1B',
                            cell: 'C18',
                            kz: '9414',
                            label_de: 'Kennzahl Vermietungsergebnis',
                            value_cents: null,
                            value_text: '9414.0',
                            unit: 'TEXT',
                            source: 'e1b.9414',
                            deviations: [],
                        },
                        {
                            order: 2,
                            sheet: 'E1B',
                            cell: 'E18',
                            kz: '9414',
                            label_de: 'Vermietungsergebnis',
                            value_cents: 91600,
                            value_text: null,
                            unit: 'EUR',
                            source: 'e1b.E18',
                            deviations: [],
                        },
                        {
                            order: 3,
                            sheet: 'E1B',
                            cell: 'E7',
                            kz: '9460',
                            label_de: 'Mieteinnahmen',
                            value_cents: 100000,
                            value_text: null,
                            unit: 'EUR',
                            source: 'e1b.9460',
                            deviations: [],
                        },
                    ],
                },
            ],
        });
        renderWithProviders(<EaAusfuellhilfePanel year={2026}/>);

        const section = screen.getByRole('heading', {name: 'E1B Vermietung und Verpachtung'}).closest('section');
        expect(section).not.toBeNull();
        const rows = within(section as HTMLElement).getAllByRole('row');
        expect(rows[1]).toHaveTextContent('E1B!C18');
        expect(rows[1]).toHaveTextContent('9414');
        expect(within(rows[1]).getAllByRole('cell')[4]).toHaveTextContent('9414.0');
        expect(rows[2]).toHaveTextContent('Vermietungsergebnis');
        expect(within(rows[2]).getAllByRole('cell')[4]).toHaveTextContent('916,00');
        expect(rows[3]).toHaveTextContent('Mieteinnahmen');
        expect(rows[3]).not.toHaveTextContent('Werbungskosten laut E');
    });
});

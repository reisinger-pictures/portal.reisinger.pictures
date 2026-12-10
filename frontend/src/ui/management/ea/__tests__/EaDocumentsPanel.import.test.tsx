import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { importEaEntries, revalidateEa, useEaAssetGroups, useEaDocuments } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaDocumentsPanel from '../EaDocumentsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaDocuments: vi.fn(),
        useEaAssetGroups: vi.fn(),
        uploadEaDocument: vi.fn(),
        deleteEaDocument: vi.fn(),
        importEaEntries: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups: []}));
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function renderPanel() {
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    return renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
}

async function importFile() {
    await userEvent.upload(screen.getByLabelText('CSV-Datei auswählen'),
        new File(['x'], 'buchungen.csv', {type: 'text/csv'}));
    await userEvent.click(screen.getByRole('button', {name: 'CSV importieren'}));
}

describe('EaDocumentsPanel CSV import', () => {
    it('offers a German-labelled CSV file input and imports into the selected month', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 4, skipped: 1, duplicates: 0, errors: [], duplicate_rows: [],
        });
        renderPanel();

        const input = screen.getByLabelText('CSV-Datei auswählen');
        expect(input).toHaveAttribute('type', 'file');
        expect(input).toHaveAttribute('accept', '.csv,text/csv');
        expect(screen.getByText('Keine CSV-Datei ausgewählt')).toBeVisible();

        const file = new File(['Amount;Share\n100;100'], 'buchungen.csv', {type: 'text/csv'});
        await userEvent.upload(input, file);
        await userEvent.click(screen.getByRole('button', {name: 'CSV importieren'}));

        expect(importEaEntries).toHaveBeenCalledWith({file, year: 2026, month: 3});
        expect(screen.getByRole('status'))
            .toHaveTextContent('Import abgeschlossen: 4 angelegt, 1 übersprungen, davon 0 Duplikate.');
    });

    it('übernimmt eine per Drag & Drop abgelegte CSV in denselben Import', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 1, skipped: 0, duplicates: 0, errors: [], duplicate_rows: [],
        });
        renderPanel();

        const file = new File(['Amount;Share\n100;100'], 'buchungen-drop.csv', {type: 'text/csv'});
        fireEvent.drop(screen.getByTestId('ea-csv-upload-dropzone'), {
            dataTransfer: {files: [file]},
        });
        await userEvent.click(screen.getByRole('button', {name: 'CSV importieren'}));

        expect(importEaEntries).toHaveBeenCalledWith({file, year: 2026, month: 3});
    });

    it('revalidates the journal and the summary, not only the document list', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 1, skipped: 0, duplicates: 0, errors: [], duplicate_rows: [],
        });
        renderPanel();

        await importFile();

        // revalidateEa() refreshes every `/api/management/ea/` SWR key, which
        // includes the month journal, the summary and the document list.
        expect(revalidateEa).toHaveBeenCalledTimes(1);
    });

    it('names the duplicate subset in the summary and lists the duplicate lines', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 2,
            skipped: 2,
            duplicates: 1,
            errors: [],
            duplicate_rows: [{
                line: 3,
                receipt_no: 'R-1',
                message: 'Beleg R-1 ist für 2026-03 bereits mit dieser Richtung und diesem Betrag gebucht.',
            }],
        });
        renderPanel();

        await importFile();

        expect(screen.getByRole('status'))
            .toHaveTextContent('Import abgeschlossen: 2 angelegt, 2 übersprungen, davon 1 Duplikat.');
        expect(screen.getByLabelText('Übersprungene Duplikate'))
            .toHaveTextContent('Zeile 3: Beleg R-1 ist für 2026-03 bereits mit dieser Richtung und diesem Betrag gebucht.');
    });

    it('shows import errors in German when the request fails', async () => {
        vi.mocked(importEaEntries).mockRejectedValue(new Error('boom'));
        renderPanel();

        await importFile();

        expect(screen.getByRole('alert')).toHaveTextContent(/Der CSV-Import ist fehlgeschlagen/);
    });

    // BV-15: the server's German reason (Laravel `info.errors`) must reach
    // the user instead of the generic fallback sentence.
    it('zeigt die deutschen Feldfehler des Servers aus info.errors', async () => {
        vi.mocked(importEaEntries).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {errors: {file: ['Die CSV-Datei enthält keine gültigen Buchungszeilen.']}},
        }));
        renderPanel();

        await importFile();

        expect(screen.getByRole('alert')).toHaveTextContent('Die CSV-Datei enthält keine gültigen Buchungszeilen.');
        expect(screen.getByRole('alert')).not.toHaveTextContent('Der CSV-Import ist fehlgeschlagen');
    });

    // BV-01: the CSV import stays single-file — extra dropped files are named.
    it('benennt bei einem Mehrfach-Drop die nicht verarbeitete CSV-Datei', () => {
        renderPanel();

        fireEvent.drop(screen.getByTestId('ea-csv-upload-dropzone'), {
            dataTransfer: {files: [
                new File(['a'], 'erste.csv', {type: 'text/csv'}),
                new File(['b'], 'zweite.csv', {type: 'text/csv'}),
            ]},
        });

        expect(screen.getByText('erste.csv')).toBeVisible();
        expect(screen.getByTestId('ea-csv-upload-ignored-files'))
            .toHaveTextContent('Nicht verarbeitet: zweite.csv');
    });

    it('lists row-level errors returned by the import', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 0,
            skipped: 1,
            duplicates: 0,
            errors: [{line: 2, message: 'ungültiger Betrag'}],
            duplicate_rows: [],
        });
        renderPanel();

        await importFile();

        expect(screen.getByLabelText('Importfehler')).toHaveTextContent('Zeile 2: ungültiger Betrag');
    });

    // SB-11/SB-12: Überschrift benennt Buchungen; der Zielmonat und das
    // erwartete Format stehen über der Auswahl.
    it('benennt Zielmonat und CSV-Format am Import (SB-11/SB-12)', () => {
        renderPanel();

        expect(screen.getByRole('heading', {name: 'Buchungen importieren (CSV)'})).toBeVisible();
        expect(screen.getByText(/Buchungen für März 2026 importieren/)).toBeVisible();
        expect(screen.getByText(/Kopfzeile/)).toBeVisible();
        expect(screen.getByText(/Betrag deutsch wie 1\.234,56/)).toBeVisible();
    });

    // SB-14: während des Imports zeigt der Knopf den Arbeitszustand.
    it('zeigt während des Imports „Import läuft …“ am Knopf (SB-14)', async () => {
        let resolveImport: (value: {created: number; skipped: number; duplicates: number; errors: []; duplicate_rows: []}) => void = () => undefined;
        vi.mocked(importEaEntries).mockReturnValue(new Promise((resolve) => { resolveImport = resolve; }));
        renderPanel();

        await userEvent.upload(screen.getByLabelText('CSV-Datei auswählen'),
            new File(['x'], 'buchungen.csv', {type: 'text/csv'}));
        await userEvent.click(screen.getByRole('button', {name: 'CSV importieren'}));

        const running = screen.getByRole('button', {name: /Import läuft/});
        expect(running).toBeDisabled();
        expect(running).toHaveAttribute('aria-busy', 'true');

        resolveImport({created: 0, skipped: 0, duplicates: 0, errors: [], duplicate_rows: []});
        expect(await screen.findByRole('button', {name: 'CSV importieren'})).toBeVisible();
    });

    // SB-14: große Ergebnislisten werden begrenzt und zusammengefasst.
    it('begrenzt lange Fehlerlisten und zählt den Rest zusammen (SB-14)', async () => {
        vi.mocked(importEaEntries).mockResolvedValue({
            created: 0,
            skipped: 25,
            duplicates: 0,
            errors: Array.from({length: 25}, (_, index) => ({line: index + 2, message: 'ungültiger Betrag'})),
            duplicate_rows: [],
        });
        renderPanel();

        await importFile();

        const list = screen.getByLabelText('Importfehler');
        expect(list).toHaveTextContent('Zeile 2: ungültiger Betrag');
        expect(list).toHaveTextContent('und weitere 5 Zeilen');
        expect(list.querySelectorAll('li')).toHaveLength(21);
    });
});

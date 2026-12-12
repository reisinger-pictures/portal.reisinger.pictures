import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaCorrectionDocument,
    deleteEaDocument,
    ocrEaDocument,
    prepareEaClosing,
    revalidateEa,
    setEaDocumentGroup,
    uploadEaDocument,
    uploadSignedEaDocument,
    useEaAssetGroups,
    useEaAssets,
    useEaDocuments,
    type EaAsset,
    type EaAssetGroup,
    type EaDocument,
    type EaOcrAnalysis,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaDocumentsPanel from '../EaDocumentsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaDocuments: vi.fn(),
        useEaAssetGroups: vi.fn(),
        useEaAssets: vi.fn(),
        createEaCorrectionDocument: vi.fn(),
        // #392-F4: die Vorbereitung läuft vor monthly/annual/assets.
        prepareEaClosing: vi.fn(),
        createEaDocumentPositions: vi.fn(),
        deleteEaDocument: vi.fn(),
        deleteEaDocumentPosition: vi.fn(),
        setEaDocumentGroup: vi.fn(),
        ocrEaDocument: vi.fn(),
        revalidateEa: vi.fn(),
        uploadEaDocument: vi.fn(),
        uploadSignedEaDocument: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function emptyDocuments() {
    return swrResult<ReturnType<typeof useEaDocuments>>({documents: []});
}

const unsignedDocument: EaDocument = {
    id: 42,
    year: 2026,
    month: 1,
    receipt_no: null,
    original_name: 'korrektur-2026-01.pdf',
    mime_type: 'application/pdf',
    size_bytes: 2048,
    status: 'unsigned',
    sha256: 'original-hash',
    signed_at: null,
    signed_sha256: null,
    signed_storage_path: null,
    signed_size_bytes: null,
    linked_entry_ids: [],
    total_cents: null,
    allocated_cents: 0,
    remaining_cents: null,
    positions: [],
    ocr: null,
};

const okAnalysis: EaOcrAnalysis = {
    status: 'ok',
    reason_code: null,
    reason: null,
    text: 'Gesamt 1.234,56 €',
    external_receipt_no: 'R-2026-42',
    date: '2026-05-15',
    amount_cents: 123456,
    expected_amount_cents: 123456,
    expected_date: null,
    candidates: [],
    checked_at: '2026-11-29T10:00:00+00:00',
};

function documentsWithUnsigned() {
    return swrResult<ReturnType<typeof useEaDocuments>>({documents: [unsignedDocument]});
}

const groupFixture = (overrides: Partial<EaAssetGroup> = {}): EaAssetGroup => ({
    id: 1,
    name: 'Kamera-Set',
    business_share: 100,
    scope: 'business',
    asset_ids: [],
    assets: [],
    years: [],
    ...overrides,
});

function setGroups(groups: EaAssetGroup[]) {
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups}));
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups: []}));
    vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets: []}));
});

describe('EaDocumentsPanel upload control', () => {
    it('shows a German-labelled file control without browser-default English strings', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        expect(screen.getByText('Datei auswählen')).toBeVisible();
        expect(screen.getByText('Keine Datei ausgewählt')).toBeVisible();
        expect(screen.queryByText(/Choose File/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/No file chosen/i)).not.toBeInTheDocument();

        const input = screen.getByLabelText('Datei auswählen');
        expect(input).toHaveAttribute('type', 'file');
        expect(input).toBeRequired();
        // BV-03/owner decision: native accept mirror of the drop rules, and
        // several files can be picked for the sequential batch.
        expect(input.getAttribute('accept')).toContain('application/pdf');
        expect(input.getAttribute('accept')).toContain('image/png');
        expect(input.getAttribute('accept')).toContain('image/jpeg');
        expect(input).toHaveProperty('multiple', true);
    });

    it('shows the selected file name instead of the empty-state text after choosing a file', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        await userEvent.upload(screen.getByLabelText('Datei auswählen'),
            new File(['beleg'], 'beleg-2026.pdf', {type: 'application/pdf'}));

        expect(screen.getByText('beleg-2026.pdf')).toBeVisible();
        expect(screen.queryByText('Keine Datei ausgewählt')).not.toBeInTheDocument();
    });

    it('übernimmt einen per Drag & Drop abgelegten Beleg in dasselbe Formular', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        fireEvent.drop(screen.getByTestId('ea-document-upload-dropzone'), {
            dataTransfer: {files: [new File(['beleg'], 'beleg-drop.pdf', {type: 'application/pdf'})]},
        });

        expect(screen.getByText('beleg-drop.pdf')).toBeVisible();
        expect(screen.queryByText('Keine Datei ausgewählt')).not.toBeInTheDocument();
    });

    it('lehnt einen per Drop abgelegten CSV-Beleg mit deutschem Hinweis ab', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        fireEvent.drop(screen.getByTestId('ea-document-upload-dropzone'), {
            dataTransfer: {files: [new File(['x'], 'notizen.txt', {type: 'text/plain'})]},
        });

        expect(screen.getByText('Keine Datei ausgewählt')).toBeVisible();
        expect(screen.getByTestId('ea-document-upload-submit')).toBeDisabled();
    });

    // #399/R7: der Formular-Picker hatte weder accept noch Größenprüfung —
    // jetzt derselbe Guard wie die Drop-Zone, Meldung inline am Feld.
    it('weist eine unzulässige Datei am Formular-Picker inline ab (#399/R7)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        fireEvent.change(screen.getByLabelText('Datei auswählen'), {
            target: {files: [new File(['x'], 'notizen.txt', {type: 'text/plain'})]},
        });

        expect(await screen.findByText('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.')).toBeVisible();
        expect(screen.getByText('Keine Datei ausgewählt')).toBeVisible();
        expect(screen.getByTestId('ea-document-upload-submit')).toBeDisabled();
    });

    it('weist eine über 10 MiB große Datei am Formular-Picker inline ab (#399/R7)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const tooLarge = new File(['beleg'], 'gross.pdf', {type: 'application/pdf'});
        Object.defineProperty(tooLarge, 'size', {value: 10 * 1024 * 1024 + 1});
        fireEvent.change(screen.getByLabelText('Datei auswählen'), {target: {files: [tooLarge]}});

        expect(await screen.findByText('Die Datei ist zu groß. Maximal 10 MB erlaubt.')).toBeVisible();
        expect(screen.getByText('Keine Datei ausgewählt')).toBeVisible();
    });

    it('weist eine über 2 MiB große CSV am Picker inline ab (#399/R7)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const tooLarge = new File(['a;b'], 'import.csv', {type: 'text/csv'});
        Object.defineProperty(tooLarge, 'size', {value: 2 * 1024 * 1024 + 1});
        fireEvent.change(screen.getByLabelText('CSV-Datei auswählen'), {target: {files: [tooLarge]}});

        expect(await screen.findByText('Die Datei ist zu groß. Maximal 2 MB erlaubt.')).toBeVisible();
        expect(screen.getByText('Keine CSV-Datei ausgewählt')).toBeVisible();
    });
});

describe('EaDocumentsPanel Sammelbelege (#466)', () => {
    const collective = (overrides: Partial<EaDocument>): EaDocument => ({
        ...unsignedDocument,
        status: 'uploaded',
        month: 12,
        signed_sha256: null,
        ...overrides,
    });

    it('labels the two collective documents and leaves ordinary receipts unlabelled', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        const neCollective = collective({
            id: 101,
            receipt_no: 'NES-2026-001',
            original_name: 'Sammelbeleg-Nutzungseinlagen-2026.pdf',
        });
        const afaCollective = collective({
            id: 102,
            receipt_no: 'AFS-2026-001',
            original_name: 'Sammelbeleg-Abschreibungen-2026.pdf',
        });
        const ordinary = collective({
            id: 103,
            receipt_no: 'R-2026-011A',
            original_name: 'rechnung.pdf',
        });

        renderWithProviders(
            <EaDocumentsPanel year={2026} month={12} visibleDocuments={[neCollective, afaCollective, ordinary]}/>,
        );

        expect(screen.getByTestId('ea-document-collective-kind-101'))
            .toHaveTextContent('Sammelbeleg · Nutzungseinlagen 2026');
        expect(screen.getByTestId('ea-document-collective-kind-102'))
            .toHaveTextContent('Sammelbeleg · Abschreibungen 2026');
        expect(screen.queryByTestId('ea-document-collective-kind-103')).not.toBeInTheDocument();
        // Die Download-Aktion bleibt für alle Zeilen identisch.
        expect(screen.getByRole('link', {name: 'Dokument öffnen: Sammelbeleg-Nutzungseinlagen-2026.pdf'}))
            .toHaveAttribute('href', '/api/management/ea/documents/101/download');
    });
});

describe('EaDocumentsPanel Korrektur-PDF', () => {
    it('creates an unsigned correction document and offers its download link', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({
            document: {...unsignedDocument, id: 7},
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'monthly', year: 2026, month: 3});
        // #392-F4: erst die Monatsvorbereitung, dann das Korrektur-PDF.
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 3);
        const link = await screen.findByRole('link', {name: 'Unsigniertes Korrektur-PDF herunterladen'});
        expect(link).toHaveAttribute('href', '/api/management/ea/documents/7/download');
        // #232: every download link in this panel is marked as an external file.
        expect(link.querySelector('span.iconify.mdi--open-in-new')).toHaveAttribute('aria-hidden', 'true');
    });

    it('omits the month for an asset correction document', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({
            document: {...unsignedDocument, id: 8},
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'assets');
        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'assets', year: 2026});
        expect(prepareEaClosing).toHaveBeenCalledWith(2026);
    });

    it('omits the month for an annual report', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({
            document: {...unsignedDocument, id: 9},
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'annual');
        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'annual', year: 2026});
        expect(prepareEaClosing).toHaveBeenCalledWith(2026);
        const link = await screen.findByRole('link', {name: 'Unsigniertes Korrektur-PDF herunterladen'});
        expect(link).toHaveAttribute('href', '/api/management/ea/documents/9/download');
    });

    it('bietet die Berichtigung als fünfte Art mit deutschem Label an (#268)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        const select = screen.getByLabelText('Art des Korrektur-PDF');
        expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
            'Anlagenverzeichnis', 'Berichtigung', 'Interne Ausgabe', 'Jahresbericht', 'Monatsbericht',
        ]);
    });

    it('sendet den Monat für die Berichtigung und erklärt die Voraussetzung (#268)', async () => {
        // #451: Voraussetzungen erfüllt (signierte Monats-PDF + Änderungen).
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [],
            berichtigung_readiness: [{month: 3, signed_pdf: true, has_changes: true, allowed: true}],
        }));
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({
            document: {...unsignedDocument, id: 10},
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        const select = screen.getByLabelText('Art des Korrektur-PDF');
        await userEvent.selectOptions(select, 'berichtigung');

        expect(screen.getByTestId('ea-berichtigung-hint')).toHaveTextContent(
            'listet Änderungen an Buchungen nach der Signatur auf und setzt einen signierten Monatsbericht voraus');
        // #451: bei erfüllten Voraussetzungen ist der Knopf aktiv und grundlos.
        expect(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'})).toBeEnabled();
        expect(screen.queryByTestId('ea-berichtigung-disabled-reason')).not.toBeInTheDocument();
        const month = screen.getByLabelText('Monat des Korrektur-PDF');
        expect(month).toBeEnabled();
        expect(month).toBeRequired();
        expect(month).toHaveValue('3');

        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'berichtigung', year: 2026, month: 3});
        // #392-F4: die Berichtigung bleibt ohne Vorbereitung (NEÄ-Hook serverseitig).
        expect(prepareEaClosing).not.toHaveBeenCalled();
        expect(await screen.findByRole('link', {name: 'Unsigniertes Korrektur-PDF herunterladen'}))
            .toHaveAttribute('href', '/api/management/ea/documents/10/download');
    });

    // #451: ohne signierte Monats-PDF ist der Berichtigung-Knopf gesperrt und
    // nennt den Grund — statt erst der Server-Ablehnung beim Erstellen.
    it('sperrt die Berichtigung ohne signierte Monatsfassung mit sichtbarem Grund (#451)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [],
            berichtigung_readiness: [{month: 3, signed_pdf: false, has_changes: false, allowed: false}],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'berichtigung');

        const button = screen.getByRole('button', {name: 'Korrektur-PDF erstellen'});
        expect(button).toBeDisabled();
        const reason = screen.getByTestId('ea-berichtigung-disabled-reason');
        expect(reason).toHaveTextContent('fehlt die signierte Fassung des Monatsberichts');
        expect(button).toHaveAttribute('aria-describedby', reason.id);

        await userEvent.click(button);
        expect(createEaCorrectionDocument).not.toHaveBeenCalled();
    });

    // #451: ohne Änderungen seit der Signatur gilt dieselbe Sperrung mit dem
    // passenden Grund.
    it('sperrt die Berichtigung ohne Änderungen seit der Signatur mit sichtbarem Grund (#451)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [],
            berichtigung_readiness: [{month: 3, signed_pdf: true, has_changes: false, allowed: false}],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'berichtigung');

        const button = screen.getByRole('button', {name: 'Korrektur-PDF erstellen'});
        expect(button).toBeDisabled();
        expect(screen.getByTestId('ea-berichtigung-disabled-reason'))
            .toHaveTextContent('keine Änderungen an Buchungen von März 2026');

        await userEvent.click(button);
        expect(createEaCorrectionDocument).not.toHaveBeenCalled();
    });

    // #430: das Monatsfeld des Korrektur-PDF folgt dem Cockpit-Monat wie das
    // Upload-Feld (BV-02). Ohne den Abgleich blieb der beim Mounten gelesene
    // Monat stehen, sobald #430 den Cockpit-Monat erst nach dem Laden von
    // `closed_months` setzte — das erzeugte Dokument landete dann in einem
    // Monat, den die sichtbare Belegliste ausblendet (CI 48601226862).
    it('lässt das Korrektur-Monatsfeld dem Cockpit-Monat folgen (#430)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({
            document: {...unsignedDocument, id: 11},
        });

        const {rerender} = renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const month = screen.getByLabelText('Monat des Korrektur-PDF');
        expect(month).toHaveValue('1');

        // #430 löst den Cockpit-Monat erst nach `closed_months` auf: der
        // Januar-Platzhalter weicht dem tatsächlich offenen Monat.
        rerender(<EaDocumentsPanel year={2026} month={9}/>);
        expect(screen.getByLabelText('Monat des Korrektur-PDF')).toHaveValue('9');

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'interne_ausgabe');
        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'interne_ausgabe', year: 2026, month: 9});
    });

    it('begründet das deaktivierte Monatsfeld bei Jahresdokumenten (#223)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        const month = screen.getByLabelText('Monat des Korrektur-PDF');
        expect(month).toBeEnabled();
        expect(screen.queryByText('Jahresdokumente haben keinen Monat.')).not.toBeInTheDocument();

        for (const kind of ['assets', 'annual']) {
            await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), kind);

            expect(month).toBeDisabled();
            expect(screen.getByText('Jahresdokumente haben keinen Monat.')).toBeVisible();
            expect(month.parentElement).toHaveTextContent('Jahresdokumente haben keinen Monat.');
        }

        await userEvent.selectOptions(screen.getByLabelText('Art des Korrektur-PDF'), 'monthly');

        expect(month).toBeEnabled();
        expect(screen.queryByText('Jahresdokumente haben keinen Monat.')).not.toBeInTheDocument();
    });

    // #402/Item 10: schlägt die Vorbereitung vor dem Korrektur-PDF fehl
    // (#392-F4), entsteht kein Dokument und die deutsche Servermeldung
    // steht am Formular statt eines Download-Links.
    it('erstellt kein Korrektur-PDF, wenn die Vorbereitung fehlschlägt (#402)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Request failed'),
            {
                status: 409,
                info: {error: 'Der Monat ist bereits signiert und kann nicht vorbereitet werden.'},
            },
        ));

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);

        await userEvent.click(screen.getByRole('button', {name: 'Korrektur-PDF erstellen'}));

        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 3);
        expect(await screen.findByText('Der Monat ist bereits signiert und kann nicht vorbereitet werden.'))
            .toBeVisible();
        expect(createEaCorrectionDocument).not.toHaveBeenCalled();
        expect(screen.queryByRole('link', {name: 'Unsigniertes Korrektur-PDF herunterladen'}))
            .not.toBeInTheDocument();
    });
});

describe('EaDocumentsPanel signed upload', () => {
    it('uploads the signed PDF and shows its download link', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        vi.mocked(uploadSignedEaDocument).mockResolvedValue({
            document: {
                ...unsignedDocument,
                status: 'signed',
                signed_at: '2026-11-22T10:00:00Z',
                signed_sha256: 'signed-hash',
                signed_storage_path: 'private/signed.pdf',
                signed_size_bytes: 4096,
            },
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        const uploadCard = screen.getByTestId('ea-signed-upload-card-42');
        expect(row.contains(uploadCard)).toBe(false);
        expect(uploadCard.closest('table')).toBeNull();
        const chosen = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});
        await userEvent.upload(within(uploadCard).getByLabelText('Signiertes PDF hochladen für korrektur-2026-01.pdf'), chosen);

        expect(uploadSignedEaDocument).toHaveBeenCalledWith(42, chosen);
        // D-135: der Upload schließt den Monat, daher muss die Monatsansicht
        // neu laden und den Download statt des Signier-Knopfs anbieten.
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        const link = await within(row).findByRole('link', {name: 'Signiertes PDF herunterladen'});
        expect(link).toHaveAttribute('href', '/api/management/ea/documents/42/signed/download');
        // #232: the same external-link marking as the row's "Öffnen" action.
        expect(link.querySelector('span.iconify.mdi--open-in-new')).toHaveAttribute('aria-hidden', 'true');
        expect(within(row).queryByRole('alert')).not.toBeInTheDocument();
        // #282: the successful content check is a durable, textual status,
        // separated from the non-QES note.
        expect(within(row).getByTestId('ea-signed-content-check-42')).toHaveTextContent(
            'Inhaltsprüfung erfolgreich: Die signierte Fassung entspricht dem aus dem Portal heruntergeladenen Original.');
        expect(within(row).getByText('Beleg korrektur-2026-01.pdf')).toBeVisible();
        expect(within(row).getByText('Geprüft am 22.11.2026')).toBeVisible();
        expect(within(row).getByText(
            'Keine qualifizierte elektronische Signatur; gerenderter Inhalt und Vertrauenskette werden nicht geprüft.')).toBeVisible();
    });

    it('names the upload rules before the first attempt and refuses more than 10 MB locally (#279)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const uploadCard = screen.getByTestId('ea-signed-upload-card-42');
        expect(within(uploadCard).getByText(
            'PDF, max. 10 MB, exakt die heruntergeladene Datei. Die Signatur ist eine inkrementelle Änderung – den Marker nicht entfernen.')).toBeVisible();

        const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'zu-gross.pdf', {type: 'application/pdf'});
        await userEvent.upload(within(uploadCard).getByLabelText('Signiertes PDF hochladen für korrektur-2026-01.pdf'), oversized);

        const alert = await within(uploadCard).findByRole('alert');
        expect(alert).toHaveTextContent('Die Datei ist größer als 10 MB.');
        expect(uploadSignedEaDocument).not.toHaveBeenCalled();
    });

    it('marks a plain uploaded receipt as "nicht erforderlich" instead of a dash (#275)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [{
                ...unsignedDocument,
                id: 77,
                status: 'uploaded',
                original_name: 'rechnung.pdf',
                receipt_no: 'R-77',
            }],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        expect(screen.getByRole('columnheader', {name: 'Signatur (Berichtigungs-PDF)'})).toBeVisible();
        const row = screen.getByRole('row', {name: /rechnung\.pdf/});
        expect(within(row).getByText('nicht erforderlich')).toBeVisible();
        expect(screen.queryByTestId('ea-signed-upload-card-77')).not.toBeInTheDocument();
    });

    it('explains the three real checks without claiming a rendered-content or trust check (#281)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        expect(screen.getByText('Die Inhaltsprüfung belegt genau drei Dinge:')).toBeVisible();
        expect(screen.getByText('Der Inhalt vor dem Marker ist byte-identisch mit unserem Original-PDF, inklusive des unsichtbaren Inhaltsmarkers.')).toBeVisible();
        expect(screen.getByText('Der Inhaltsmarker bindet den SHA-256-Hash der Ursprungsbytes sowie Belegart, Brand, Jahr und Monat.')).toBeVisible();
        expect(screen.getByText('Eine kryptografisch gültige Signatur deckt genau diese Bytes ab.')).toBeVisible();
        expect(screen.getByText(
            'Nicht geprüft werden der gerenderte Inhalt und eine Vertrauens- oder Zertifikatskette. Es ist keine qualifizierte elektronische Signatur.')).toBeVisible();
        expect(screen.queryByText(/vergleicht den SHA-256-Hash der hochgeladenen Datei/)).not.toBeInTheDocument();
    });

    it('shows the German error and action from a 422 response', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        const rejected = Object.assign(new Error('Die Inhaltsprüfung ist fehlgeschlagen.'), {
            status: 422,
            info: {
                error: 'Die hochgeladene Datei ist nicht die signierte Version unseres PDFs.',
                action: 'Signieren Sie unser Original-PDF erneut und laden Sie es hier hoch.',
            },
        });
        vi.mocked(uploadSignedEaDocument).mockRejectedValue(rejected);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        const uploadCard = screen.getByTestId('ea-signed-upload-card-42');
        await userEvent.upload(within(uploadCard).getByLabelText('Signiertes PDF hochladen für korrektur-2026-01.pdf'),
            new File(['falsch'], 'falsch.pdf', {type: 'application/pdf'}));

        const alert = await within(uploadCard).findByRole('alert');
        expect(alert).toHaveTextContent('Die hochgeladene Datei ist nicht die signierte Version unseres PDFs.');
        expect(alert).toHaveTextContent('Signieren Sie unser Original-PDF erneut und laden Sie es hier hoch.');
        expect(within(row).queryByRole('link', {name: 'Signiertes PDF herunterladen'})).not.toBeInTheDocument();
    });

    it('allows selecting the same signed PDF again after a failed upload', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        vi.mocked(uploadSignedEaDocument).mockRejectedValue(new Error('Upload failed'));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const input = within(screen.getByTestId('ea-signed-upload-card-42'))
            .getByLabelText('Signiertes PDF hochladen für korrektur-2026-01.pdf');
        const chosen = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});

        await userEvent.upload(input, chosen);
        await screen.findByRole('alert');
        await waitFor(() => expect(uploadSignedEaDocument).toHaveBeenCalledTimes(1));

        await userEvent.upload(input, chosen);
        await waitFor(() => expect(uploadSignedEaDocument).toHaveBeenCalledTimes(2));
        expect(uploadSignedEaDocument).toHaveBeenNthCalledWith(2, 42, chosen);
    });

    it('zeigt die gespeicherte OCR-Analyse und macht daraus keine Buchung (#183)', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        vi.mocked(ocrEaDocument).mockResolvedValue({document: unsignedDocument, ocr: okAnalysis});

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        await user.click(within(row).getByRole('button', {name: /^OCR-Hinweise:/}));

        expect(ocrEaDocument).toHaveBeenCalledWith(42);
        // #228: the click answers with a visible dialog, not only an inline cell.
        const dialog = screen.getByRole('dialog', {name: 'OCR-Hinweise: korrektur-2026-01.pdf'});
        expect(within(dialog).getByRole('status')).toHaveTextContent('OCR-Analyse abgeschlossen.');
        const analysis = within(row).getByTestId('ea-document-ocr-42');
        expect(analysis).toHaveTextContent('Betrag bestätigt');
        expect(analysis).toHaveTextContent('Belegnummer im Beleg: R-2026-42');
        expect(analysis).toHaveTextContent('Datum: 2026-05-15');
        expect(analysis).toHaveTextContent('Erkannt: 1.234,56');
        expect(analysis).toHaveTextContent('Erwartet: 1.234,56');
        expect(within(row).queryByRole('button', {name: /Buchen/})).not.toBeInTheDocument();
    });

    it('rendert die Listenform der Analyse ohne OCR-Text (#187)', () => {
        // Listen-Antworten lassen `text` weg; die Zeile zeigt nur Badge und
        // Kennzahlen und darf daran nicht scheitern.
        const listAnalysis: EaOcrAnalysis = {
            status: 'ok',
            reason_code: null,
            reason: null,
            external_receipt_no: 'R-LISTE',
            date: '2026-05-15',
            amount_cents: 123456,
            expected_amount_cents: 123456,
            expected_date: null,
            candidates: [],
            checked_at: '2026-11-29T10:00:00+00:00',
        };
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [{...unsignedDocument, ocr: listAnalysis}],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        expect(within(row).getByTestId('ea-document-ocr-42')).toHaveTextContent('Betrag bestätigt');
        expect(within(row).queryByTestId('ea-ocr-text')).not.toBeInTheDocument();
    });

    it('zeigt eine gespeicherte Abweichung ohne Buchung (#183)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [{
                ...unsignedDocument,
                ocr: {...okAnalysis, status: 'deviation', amount_cents: 9900, expected_amount_cents: 48192, reason: null},
            }],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        const analysis = within(row).getByTestId('ea-document-ocr-42');
        expect(analysis).toHaveTextContent('Abweichung zum Entwurf');
        expect(analysis).toHaveTextContent('Erkannt: 99,00');
        expect(analysis).toHaveTextContent('Erwartet: 481,92');
    });

    it('zeigt bei einem nicht möglichen OCR den deutschen Grund (#183)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [{
                ...unsignedDocument,
                ocr: {
                    ...okAnalysis,
                    status: 'unsupported',
                    reason_code: 'no_text',
                    reason: 'Der Beleg enthält keinen erkennbaren Text.',
                    amount_cents: null,
                    external_receipt_no: null,
                },
            }],
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        const analysis = within(row).getByTestId('ea-document-ocr-42');
        expect(analysis).toHaveTextContent('OCR nicht möglich');
        expect(analysis).toHaveTextContent('Der Beleg enthält keinen erkennbaren Text.');
    });

    it('öffnet sofort einen Dialog mit Lade- und Erfolgszustand (#228)', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        let resolveOcr: (value: {document: EaDocument; ocr: EaOcrAnalysis}) => void = () => undefined;
        vi.mocked(ocrEaDocument).mockReturnValue(new Promise<{document: EaDocument; ocr: EaOcrAnalysis}>((resolve) => {
            resolveOcr = resolve;
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        await user.click(within(row).getByRole('button', {name: /^OCR-Hinweise:/}));

        const dialog = screen.getByRole('dialog', {name: 'OCR-Hinweise: korrektur-2026-01.pdf'});
        expect(dialog).toBeVisible();
        expect(within(dialog).getByRole('status')).toHaveTextContent('OCR-Analyse wird geladen …');

        await act(async () => {
            resolveOcr({document: unsignedDocument, ocr: okAnalysis});
        });

        expect(within(dialog).getByRole('status')).toHaveTextContent('OCR-Analyse abgeschlossen.');
        const panel = within(dialog).getByTestId('ea-document-ocr-panel');
        expect(panel).toHaveTextContent('Betrag bestätigt');
        expect(within(panel).getByTestId('ea-ocr-text')).toHaveTextContent('Gesamt 1.234,56 €');
        expect(within(dialog).queryByTestId('ea-document-ocr-loading')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Schließen'}));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('zeigt einen fehlgeschlagenen OCR-Aufruf sichtbar im Dialog (#228)', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        vi.mocked(ocrEaDocument).mockRejectedValue(new Error('netzwerk'));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        await user.click(within(row).getByRole('button', {name: /^OCR-Hinweise:/}));

        const dialog = screen.getByRole('dialog', {name: 'OCR-Hinweise: korrektur-2026-01.pdf'});
        const alert = await within(dialog).findByRole('alert');
        expect(alert).toHaveTextContent('OCR konnte nicht ausgeführt werden.');
        expect(within(dialog).queryByTestId('ea-document-ocr-panel')).not.toBeInTheDocument();
        expect(within(dialog).queryByTestId('ea-document-ocr-loading')).not.toBeInTheDocument();
    });
});

/** #229: a cut-off action column needs a standing, visible scroll affordance. */
describe('EaDocumentsPanel Scroll-Affordanz (#229)', () => {
    it('zeigt den horizontalen Scroll-Hinweis nur mit Belegen', () => {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        const empty = renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        expect(screen.queryByTestId('ea-documents-scroll-hint')).not.toBeInTheDocument();
        empty.unmount();

        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        expect(screen.getByTestId('ea-documents-scroll-hint'))
            .toHaveTextContent('Tabelle horizontal scrollen, um alle Aktionen zu sehen.');
        expect(screen.getByTestId('ea-documents-table-scroll')).toHaveClass('overflow-x-auto');
    });
});

const linkedDocument: EaDocument = {...unsignedDocument, linked_entry_ids: [7, 8]};

function renderLinkedDocument() {
    vi.mocked(useEaDocuments).mockReturnValue(
        swrResult<ReturnType<typeof useEaDocuments>>({documents: [linkedDocument]}),
    );
    renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

    return screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
}

describe('EaDocumentsPanel delete confirmation', () => {
    it('names the linked booking count and the consequence, and does not delete on the first click', async () => {
        const row = renderLinkedDocument();

        await userEvent.click(within(row).getByRole('button', {name: /^Löschen:/}));

        const dialog = screen.getByRole('dialog', {name: 'Beleg löschen?'});
        expect(dialog).toHaveTextContent('Dieser Beleg ist mit 2 Buchungen verknüpft.');
        expect(dialog).toHaveTextContent('Nach dem Löschen fehlt diesen Buchungen der Nachweis; Signatur und Monatsbericht des Monats können deshalb abgelehnt werden.');
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });

    it('cancelling the dialog does not delete the document', async () => {
        const row = renderLinkedDocument();
        await userEvent.click(within(row).getByRole('button', {name: /^Löschen:/}));

        const dialog = screen.getByRole('dialog', {name: 'Beleg löschen?'});
        await userEvent.click(within(dialog).getByRole('button', {name: 'Abbrechen'}));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(deleteEaDocument).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    it('deletes only after confirmation and then revalidates the bookkeeping', async () => {
        vi.mocked(deleteEaDocument).mockResolvedValue(undefined);
        const row = renderLinkedDocument();
        await userEvent.click(within(row).getByRole('button', {name: /^Löschen:/}));

        await userEvent.click(within(screen.getByRole('dialog', {name: 'Beleg löschen?'}))
            .getByRole('button', {name: 'Beleg löschen'}));

        await waitFor(() => expect(deleteEaDocument).toHaveBeenCalledWith(42));
        expect(deleteEaDocument).toHaveBeenCalledTimes(1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    // BV-07: same dialog pattern as its siblings — focus trap, Escape, close.
    it('traps focus inside the dialog, closes on Escape and via its close button', async () => {
        const user = userEvent.setup();
        const row = renderLinkedDocument();
        await user.click(within(row).getByRole('button', {name: /^Löschen:/}));

        const dialog = screen.getByRole('dialog', {name: 'Beleg löschen?'});
        expect(dialog.contains(document.activeElement)).toBe(true);

        await user.keyboard('{Escape}');
        expect(screen.queryByRole('dialog', {name: 'Beleg löschen?'})).not.toBeInTheDocument();
        expect(deleteEaDocument).not.toHaveBeenCalled();

        await user.click(within(row).getByRole('button', {name: /^Löschen:/}));
        const reopened = screen.getByRole('dialog', {name: 'Beleg löschen?'});
        await user.click(within(reopened).getByRole('button', {name: 'Schließen'}));
        expect(screen.queryByRole('dialog', {name: 'Beleg löschen?'})).not.toBeInTheDocument();
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });

    it('renders the German 422 message instead of raw JSON and keeps the dialog open', async () => {
        vi.mocked(deleteEaDocument).mockRejectedValue(Object.assign(new Error('unprocessable'), {
            status: 422,
            info: {
                error: 'Ein Beleg mit signierter Fassung kann nicht gelöscht werden.',
                action: 'Die signierte Datei ist der Nachweis des Monats. Behalten Sie den Beleg.',
            },
        }));
        const row = renderLinkedDocument();
        await userEvent.click(within(row).getByRole('button', {name: /^Löschen:/}));

        await userEvent.click(within(screen.getByRole('dialog', {name: 'Beleg löschen?'}))
            .getByRole('button', {name: 'Beleg löschen'}));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Ein Beleg mit signierter Fassung kann nicht gelöscht werden.');
        expect(alert).toHaveTextContent('Die signierte Datei ist der Nachweis des Monats. Behalten Sie den Beleg.');
        expect(screen.getByRole('dialog', {name: 'Beleg löschen?'})).toBeVisible();
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    // #457: für einen signierten Beleg wird „Löschen“ gar nicht angeboten —
    // der Knopf ist gesperrt und nennt den deutschen Grund, statt erst die
    // API-422 abzuwarten.
    it('bietet Löschen für einen signierten Beleg nicht an und nennt den Grund (#457)', async () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{...unsignedDocument, status: 'signed', signed_storage_path: 'ea/rp/signed/42/x.pdf'}],
            }),
        );
        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByTestId('ea-document-row-42');
        const remove = within(row).getByRole('button', {name: /^Löschen:/});
        expect(remove).toBeDisabled();
        expect(screen.getByTestId('ea-document-signed-delete-reason-42'))
            .toHaveTextContent('Ein Beleg mit signierter Fassung kann nicht gelöscht werden.');

        await userEvent.click(remove);
        expect(screen.queryByRole('dialog', {name: 'Beleg löschen?'})).not.toBeInTheDocument();
        expect(deleteEaDocument).not.toHaveBeenCalled();
    });
});

/** #173: the Belege table keeps a long receipt number on one line. */
describe('EaDocumentsPanel Belegnummer (#173)', () => {
    it('rendert die Belegnummer der Belegzeile ohne Umbruch im Token', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{...unsignedDocument, receipt_no: 'KERSCHI-2026-05-ABCDEF'}],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const cell = screen.getByTestId('ea-document-receipt');
        expect(cell).toHaveTextContent('KERSCHI-2026-05-ABCDEF');
        expect(cell).toHaveClass('whitespace-nowrap');
    });
});

/** #172: the receipt list shows a linked booking's own number separately. */
describe('EaDocumentsPanel eigene Belegnummer (#172)', () => {
    it('zeigt die eigene Nummer der verknüpften Buchung in einer eigenen Spalte', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{
                    ...linkedDocument,
                    receipt_no: 'EB-2026-042',
                    linked_own_receipt_nos: ['PAP-2026-42'],
                }],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        expect(within(row).getByTestId('ea-document-own-receipt')).toHaveTextContent('PAP-2026-42');
        expect(screen.getByRole('columnheader', {name: 'Eigene Nr.'})).toBeVisible();
    });

    it('zeigt einen Strich, wenn keine eigene Nummer verknüpft ist', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({documents: [linkedDocument]}),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByRole('row', {name: /korrektur-2026-01\.pdf/});
        expect(within(row).getByTestId('ea-document-own-receipt')).toHaveTextContent('—');
    });
});

/**
 * #260: the allocation column falls back to the booking amount when the
 * receipt itself carries no total, and says "nicht zugeordnet" instead of
 * "verteilt 0,00 € · offen —" when neither source knows an amount.
 */
describe('EaDocumentsPanel Aufteilung (#260)', () => {
    it('zeigt den Betrag der verknüpften Buchung als Belegbetrag', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{
                    ...linkedDocument,
                    total_cents: null,
                    linked_total_cents: 3885,
                }],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByTestId('ea-document-row-42');
        expect(row).toHaveTextContent('Beleg 38,85 € (aus Buchung) · verteilt 0,00 € · offen 38,85 €');
        expect(row).not.toHaveTextContent('nicht zugeordnet');
    });

    it('übernimmt den gespeicherten Belegbetrag ohne Buchungszusatz', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{
                    ...linkedDocument,
                    total_cents: 50000,
                    allocated_cents: 30000,
                    remaining_cents: 20000,
                    linked_total_cents: 3885,
                }],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByTestId('ea-document-row-42');
        expect(row).toHaveTextContent('Beleg 500,00 € · verteilt 300,00 € · offen 200,00 €');
        expect(row).not.toHaveTextContent('aus Buchung');
    });

    it('zeigt auch einen negativen Buchungsbetrag (Korrektur) als Belegbetrag', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{...unsignedDocument, linked_total_cents: -7000}],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByTestId('ea-document-row-42');
        expect(row).toHaveTextContent('Beleg -70,00 € (aus Buchung) · verteilt 0,00 € · offen -70,00 €');
        expect(row).not.toHaveTextContent('nicht zugeordnet');
    });

    it('kennzeichnet einen Beleg ohne Betrag als "nicht zugeordnet"', () => {
        vi.mocked(useEaDocuments).mockReturnValue(
            swrResult<ReturnType<typeof useEaDocuments>>({
                documents: [{...unsignedDocument, linked_total_cents: 0}],
            }),
        );

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const row = screen.getByTestId('ea-document-row-42');
        expect(row).toHaveTextContent('Beleg — · nicht zugeordnet');
        expect(row).not.toHaveTextContent('verteilt 0,00 €');
    });
});

/** #259: „Gruppe lösen“ ist nur mit einer tatsächlichen Zuordnung sinnvoll. */
describe('EaDocumentsPanel Gruppe lösen (#259)', () => {
    async function openPositionsDialog() {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const row = screen.getByTestId('ea-document-row-42');
        await userEvent.click(within(row).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));
        return within(screen.getByRole('dialog', {name: 'Auf Anlagegüter aufteilen: korrektur-2026-01.pdf'}));
    }

    beforeEach(() => {
        vi.mocked(setEaDocumentGroup).mockResolvedValue({group: groupFixture()});
    });

    it('deaktiviert „Gruppe lösen“ ohne Gruppe und sendet keine Anfrage', async () => {
        setGroups([groupFixture()]);

        const dialog = await openPositionsDialog();
        // BV-06: without a group the dialog says so instead of hiding it.
        expect(dialog.getByTestId('ea-document-current-group')).toHaveTextContent('Keine Gruppe zugeordnet.');
        const detach = dialog.getByRole('button', {name: 'Gruppe lösen'});
        expect(detach).toBeDisabled();
        await userEvent.click(detach);

        expect(setEaDocumentGroup).not.toHaveBeenCalled();
        expect(dialog.queryByTestId('ea-document-positions-status')).not.toBeInTheDocument();
    });

    it('erlaubt das Lösen, wenn der Beleg in den Gruppendaten geführt wird', async () => {
        setGroups([groupFixture({document_ids: [42]})]);

        const dialog = await openPositionsDialog();
        expect(dialog.getByRole('button', {name: 'Gruppe lösen'})).toBeEnabled();
        // BV-06: the current group is named and marked in the select.
        expect(dialog.getByTestId('ea-document-current-group')).toHaveTextContent('Aktuelle Gruppe: Kamera-Set');
        const select = dialog.getByRole('combobox', {name: 'Beleg einer Gruppe zuordnen'});
        expect(within(select).getByRole('option', {name: 'Kamera-Set (aktuell)'})).toBeVisible();
        await userEvent.selectOptions(select, '1');
        expect(dialog.getByRole('button', {name: 'Zuordnen'})).toBeDisabled();
    });

    it('meldet Zuordnung und Lösung nur nach einem tatsächlichen Wechsel', async () => {
        setGroups([groupFixture()]);

        const dialog = await openPositionsDialog();
        const detach = dialog.getByRole('button', {name: 'Gruppe lösen'});
        expect(detach).toBeDisabled();

        await userEvent.selectOptions(
            dialog.getByRole('combobox', {name: 'Beleg einer Gruppe zuordnen'}), '1',
        );
        await userEvent.click(dialog.getByRole('button', {name: 'Zuordnen'}));

        expect(setEaDocumentGroup).toHaveBeenCalledWith(42, 1);
        expect(dialog.getByTestId('ea-document-positions-status'))
            .toHaveTextContent('Der Beleg wurde der Gruppe zugeordnet.');
        expect(detach).toBeEnabled();

        await userEvent.click(detach);

        expect(setEaDocumentGroup).toHaveBeenLastCalledWith(42, null);
        expect(setEaDocumentGroup).toHaveBeenCalledTimes(2);
        expect(dialog.getByTestId('ea-document-positions-status'))
            .toHaveTextContent('Der Beleg wurde aus der Gruppe gelöst.');
        expect(detach).toBeDisabled();
    });

    it('gibt die optimistische Zuordnung auf, sobald frische Gruppendaten sie nicht führen', async () => {
        setGroups([groupFixture()]);
        const {rerender} = renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const row = screen.getByTestId('ea-document-row-42');
        await userEvent.click(within(row).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));
        const dialog = within(screen.getByRole('dialog', {name: 'Auf Anlagegüter aufteilen: korrektur-2026-01.pdf'}));

        await userEvent.selectOptions(
            dialog.getByRole('combobox', {name: 'Beleg einer Gruppe zuordnen'}), '1',
        );
        await userEvent.click(dialog.getByRole('button', {name: 'Zuordnen'}));
        expect(dialog.getByRole('button', {name: 'Gruppe lösen'})).toBeEnabled();

        // Eine frische Antwort ohne die Mitgliedschaft (etwa aus einer anderen
        // Sitzung) ist die Wahrheit — der lokale Schreibzustand verfällt.
        setGroups([groupFixture()]);
        rerender(<EaDocumentsPanel year={2026} month={1}/>);
        expect(screen.getByRole('button', {name: 'Gruppe lösen'})).toBeDisabled();
    });
});

/** #458: gebuchte Gruppen/Güter sind in den Auswahlboxen nicht wählbar. */
describe('EaDocumentsPanel gebuchte Gruppen und Güter (#458)', () => {
    const freeAsset = {
        id: 11, name: 'Freie Kamera', cost_cents: 50000, years: [],
    } as unknown as EaAsset;
    const bookedAsset = {
        id: 12, name: 'Gebuchte Kamera', cost_cents: 30000, years: [{status: 'booked'}],
    } as unknown as EaAsset;
    const bookedGroup = groupFixture({
        id: 2,
        name: 'Gebuchte Gruppe',
        years: [{
            year: 2026,
            nutzungseinlage_beleg_no: null,
            nutzungseinlage_beleg_cents: null,
            usage_percent: null,
            ea_entry_id: 99,
            status: 'booked',
        }],
    });
    const memberBookedGroup = groupFixture({id: 3, name: 'Gruppe mit gebuchtem Gut', asset_ids: [12]});

    function setAssets(assets: EaAsset[]) {
        vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets}));
    }

    async function openPositionsDialog() {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);
        const row = screen.getByTestId('ea-document-row-42');
        await userEvent.click(within(row).getByRole('button', {name: 'Auf Anlagegüter aufteilen'}));
        return within(screen.getByRole('dialog', {name: 'Auf Anlagegüter aufteilen: korrektur-2026-01.pdf'}));
    }

    it('markiert gebuchte Gruppen im Gruppen-Selektor als nicht wählbar', async () => {
        setGroups([groupFixture(), bookedGroup, memberBookedGroup]);
        setAssets([freeAsset, bookedAsset]);

        const dialog = await openPositionsDialog();
        const select = dialog.getByRole('combobox', {name: 'Beleg einer Gruppe zuordnen'});
        expect(within(select).getByRole('option', {name: 'Kamera-Set'})).toBeEnabled();
        expect(within(select).getByRole('option', {name: 'Gebuchte Gruppe (gebucht)'})).toBeDisabled();
        expect(within(select).getByRole('option', {name: 'Gruppe mit gebuchtem Gut (gebucht)'})).toBeDisabled();
        const groupHint = dialog.getByTestId('ea-document-group-booked-hint');
        expect(groupHint)
            .toHaveTextContent('Gebuchte Gruppen sind mit „gebucht“ markiert und nicht auswählbar.');
        expect(groupHint.id).not.toBe('');
        expect(select).toHaveAttribute('aria-describedby', groupHint.id);
    });

    it('markiert Güter mit gebuchtem Jahr im Split-Formular als nicht wählbar', async () => {
        setGroups([]);
        setAssets([freeAsset, bookedAsset]);

        const dialog = await openPositionsDialog();
        const select = dialog.getByRole('combobox', {name: 'Bestehendes Anlagegut'});
        expect(within(select).getByRole('option', {name: /Freie Kamera/})).toBeEnabled();
        expect(within(select).getByRole('option', {name: /Gebuchte Kamera.*gebucht/})).toBeDisabled();
        const positionHint = dialog.getByTestId('ea-document-position-0-booked-hint');
        expect(positionHint)
            .toHaveTextContent('Gebuchte Anlagegüter sind mit „gebucht“ markiert und nicht auswählbar.');
        expect(positionHint.id).not.toBe('');
        expect(select).toHaveAttribute('aria-describedby', positionHint.id);
    });

    it('markiert gebuchte Gruppen auch in der Batch-Auswahl als nicht wählbar', () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        setGroups([groupFixture(), bookedGroup]);
        setAssets([freeAsset]);

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const select = screen.getByTestId('ea-documents-group-batch-select');
        expect(within(select).getByRole('option', {name: 'Kamera-Set'})).toBeEnabled();
        expect(within(select).getByRole('option', {name: 'Gebuchte Gruppe (gebucht)'})).toBeDisabled();
        const bookedHint = screen.getByTestId('ea-documents-group-batch-booked-hint');
        expect(bookedHint).toBeVisible();
        expect(bookedHint.id).not.toBe('');
        expect(select).toHaveAttribute('aria-describedby', bookedHint.id);
    });

    it('deaktiviert die Batch-Auswahl, solange die Anlagedaten fehlen (#458 fail closed)', () => {
        vi.mocked(useEaDocuments).mockReturnValue(documentsWithUnsigned());
        setGroups([groupFixture(), bookedGroup]);
        vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>(undefined));

        renderWithProviders(<EaDocumentsPanel year={2026} month={1}/>);

        const select = screen.getByTestId('ea-documents-group-batch-select');
        expect(select).toBeDisabled();
        const assetsHint = screen.getByTestId('ea-documents-group-batch-assets-hint');
        expect(assetsHint).toBeVisible();
        expect(assetsHint.id).not.toBe('');
        expect(select.getAttribute('aria-describedby')).toContain(assetsHint.id);
        const bookedHint = screen.getByTestId('ea-documents-group-batch-booked-hint');
        expect(select.getAttribute('aria-describedby')).toContain(bookedHint.id);
    });
});

/** #264: the cockpit supplies the filtered list and names the active scope. */
describe('EaDocumentsPanel Monats- und Jahresumfang (#264)', () => {
    const september: EaDocument = {
        ...unsignedDocument, id: 43, month: 9, original_name: 'beleg-september.pdf',
    };
    const jahresBeleg: EaDocument = {
        ...unsignedDocument, id: 44, month: null, original_name: 'beleg-jahr.pdf',
    };

    function renderScoped(documents: EaDocument[], scopeLabel: string, isYearScope: boolean, onScopeChange: (isYear: boolean) => void) {
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        return renderWithProviders(
            <EaDocumentsPanel
                year={2026}
                month={9}
                visibleDocuments={documents}
                scopeLabel={scopeLabel}
                isYearScope={isYearScope}
                onScopeChange={onScopeChange}
            />,
        );
    }

    it('zeigt im Monatsumfang nur die übergebenen Belege und nennt den Monat', () => {
        renderScoped([september], 'September 2026', false, () => {});

        expect(screen.getByTestId('ea-documents-scope')).toHaveTextContent('Belege · September 2026');
        expect(screen.getByTestId('ea-documents-table')).toHaveTextContent('beleg-september.pdf');
        expect(screen.queryByText('beleg-jahr.pdf')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-documents-scope').parentElement).toHaveTextContent('1 Beleg');
    });

    it('zeigt im Jahresumfang auch Jahresbelege ohne Monat und nennt das Jahr', () => {
        renderScoped([september, jahresBeleg], 'Jahr 2026', true, () => {});

        expect(screen.getByTestId('ea-documents-scope')).toHaveTextContent('Belege · Jahr 2026');
        expect(screen.getByTestId('ea-documents-table')).toHaveTextContent('beleg-september.pdf');
        expect(screen.getByTestId('ea-documents-table')).toHaveTextContent('beleg-jahr.pdf');
        expect(screen.getByTestId('ea-documents-scope').parentElement).toHaveTextContent('2 Belege');
    });

    it('bietet einen beschrifteten „Ganzes Jahr“-Schalter und meldet den Wechsel', async () => {
        const onScopeChange = vi.fn();
        renderScoped([september], 'September 2026', false, onScopeChange);

        const toggle = screen.getByRole('checkbox', {name: 'Ganzes Jahr'});
        expect(toggle).not.toBeChecked();
        await userEvent.click(toggle);
        expect(onScopeChange).toHaveBeenCalledWith(true);
    });

    // BV-10: leerer Monat bei vollem Jahr — der Leertext nennt den Scope und
    // bietet die Jahresansicht an, statt zum erneuten Upload einzuladen.
    it('nennt im leeren Monatsumfang den Scope und bietet das ganze Jahr an (BV-10)', async () => {
        const onScopeChange = vi.fn();
        vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({
            documents: [september, jahresBeleg],
        }));

        renderWithProviders(
            <EaDocumentsPanel
                year={2026} month={9} visibleDocuments={[]} scopeLabel="September 2026"
                isYearScope={false} onScopeChange={onScopeChange}/>,
        );

        expect(screen.getByText('Keine Belege in September 2026.')).toBeVisible();
        expect(screen.getByText(/Jahresbelege ohne Monat sind in der Jahresansicht sichtbar\./)).toBeVisible();
        expect(screen.queryByText(/Noch keine Belege hinterlegt/)).not.toBeInTheDocument();

        await userEvent.click(screen.getByTestId('ea-documents-empty-show-year'));
        expect(onScopeChange).toHaveBeenCalledWith(true);
    });

    // BV-10/BV-16: Suche filtert die Anzeige; die Monatsspalte nennt den Monat.
    it('filtert die Belege über die Suche und zeigt Monatsnamen (BV-10/BV-16)', async () => {
        const user = userEvent.setup();
        renderScoped([september, jahresBeleg], 'Jahr 2026', true, () => {});

        const table = screen.getByTestId('ea-documents-table');
        expect(table).toHaveTextContent('September');

        await user.type(screen.getByTestId('ea-documents-search'), 'september');
        expect(screen.getByTestId('ea-documents-table')).toHaveTextContent('beleg-september.pdf');
        expect(screen.queryByText('beleg-jahr.pdf')).not.toBeInTheDocument();

        await user.clear(screen.getByTestId('ea-documents-search'));
        await user.type(screen.getByTestId('ea-documents-search'), 'gibt-es-nicht');
        expect(screen.getByTestId('ea-documents-search-empty')).toBeVisible();
    });

    it('springt nicht zurück, während der Router die neue Adresse noch nicht geliefert hat (#264)', async () => {
        const onScopeChange = vi.fn();
        renderScoped([september], 'September 2026', false, onScopeChange);

        const toggle = screen.getByRole('checkbox', {name: 'Ganzes Jahr'});
        await userEvent.click(toggle);

        // The router commits `zeitraum=jahr` in a transition; until it lands the
        // prop is still `false`. A controlled input would undo the click here.
        expect(onScopeChange).toHaveBeenCalledWith(true);
        expect(toggle).toBeChecked();
    });
});

/** BV-02/owner decision 2026-12-10: per-file success with month; BV-03: `info.errors`. */
describe('EaDocumentsPanel Beleg-Upload mit Ergebnisliste (BV-02/BV-03)', () => {
    function uploadOk(id: number, name: string, month: number) {
        return {
            document: {...unsignedDocument, id, original_name: name, month},
            ocr: okAnalysis,
        };
    }

    async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>, receiptNo = 'R-2026-7') {
        await user.type(screen.getByRole('textbox', {name: 'Belegnummer'}), receiptNo);
        await user.click(screen.getByTestId('ea-document-upload-submit'));
    }

    it('meldet den gespeicherten Beleg mit Namen und Monat', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(uploadEaDocument).mockResolvedValue(uploadOk(77, 'beleg-2026.pdf', 3));

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
        await user.upload(screen.getByLabelText('Datei auswählen'),
            new File(['beleg'], 'beleg-2026.pdf', {type: 'application/pdf'}));
        await fillAndSubmit(user);

        const result = await screen.findByTestId('ea-document-upload-result-0');
        expect(result).toHaveTextContent('Beleg „beleg-2026.pdf“ wurde für März 2026 gespeichert.');
        expect(result).not.toHaveTextContent('nicht sichtbar');
        expect(screen.queryByTestId('ea-document-upload-show-year')).not.toBeInTheDocument();
    });

    it('sagt bei einem anderen Monat als im Scope, dass der Beleg hier nicht sichtbar ist — und bietet das ganze Jahr an', async () => {
        const user = userEvent.setup();
        const onScopeChange = vi.fn();
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(uploadEaDocument).mockResolvedValue(uploadOk(78, 'anderer-monat.pdf', 3));

        renderWithProviders(
            <EaDocumentsPanel
                year={2026} month={1} visibleDocuments={[]} scopeLabel="Jänner 2026"
                isYearScope={false} onScopeChange={onScopeChange}
            />,
        );

        // The form month can differ from the cockpit month and must stick.
        const monthSelect = screen.getByRole('combobox', {name: 'Monat'});
        await user.selectOptions(monthSelect, '3');
        expect(monthSelect).toHaveValue('3');

        await user.upload(screen.getByLabelText('Datei auswählen'),
            new File(['beleg'], 'anderer-monat.pdf', {type: 'application/pdf'}));
        await fillAndSubmit(user);

        const result = await screen.findByTestId('ea-document-upload-result-0');
        expect(result).toHaveTextContent('wurde für März 2026 gespeichert.');
        expect(result).toHaveTextContent('Aktuell angezeigt: Jänner 2026. Der Beleg ist in dieser Ansicht nicht sichtbar.');

        await user.click(screen.getByTestId('ea-document-upload-show-year'));
        expect(onScopeChange).toHaveBeenCalledWith(true);
    });

    it('verarbeitet zwei abgelegte Dateien nacheinander mit je einem Ergebnis', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(uploadEaDocument).mockImplementation(async ({file}) => {
            if (file.name === 'zweite.pdf') {
                throw Object.assign(new Error('422'), {
                    status: 422,
                    info: {errors: {receipt_no: ['Die Belegnummer wurde vom Server abgelehnt.']}},
                });
            }
            return uploadOk(79, file.name, 3);
        });

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
        fireEvent.drop(screen.getByTestId('ea-document-upload-dropzone'), {
            dataTransfer: {files: [
                new File(['a'], 'erste.pdf', {type: 'application/pdf'}),
                new File(['b'], 'zweite.pdf', {type: 'application/pdf'}),
            ]},
        });
        await fillAndSubmit(user);

        const second = await screen.findByTestId('ea-document-upload-result-1');
        expect(vi.mocked(uploadEaDocument).mock.calls.map(([input]) => input.file.name))
            .toEqual(['erste.pdf', 'zweite.pdf']);
        expect(screen.getByTestId('ea-document-upload-result-0'))
            .toHaveTextContent('Beleg „erste.pdf“ wurde für März 2026 gespeichert.');
        expect(second).toHaveTextContent('zweite.pdf');
        expect(second).toHaveTextContent('März 2026');
        expect(second).toHaveTextContent('Die Belegnummer wurde vom Server abgelehnt.');
    });

    it('zeigt die deutschen Feldfehler eines 422 aus info.errors je Datei (BV-03)', async () => {
        const user = userEvent.setup();
        vi.mocked(useEaDocuments).mockReturnValue(emptyDocuments());
        vi.mocked(uploadEaDocument).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {errors: {file: ['Die Datei wurde vom Server wegen ihres Formats abgelehnt.']}},
        }));

        renderWithProviders(<EaDocumentsPanel year={2026} month={3}/>);
        await user.upload(screen.getByLabelText('Datei auswählen'),
            new File(['beleg'], 'format.pdf', {type: 'application/pdf'}));
        await fillAndSubmit(user);

        const result = await screen.findByTestId('ea-document-upload-result-0');
        expect(result).toHaveTextContent('format.pdf');
        expect(result).toHaveTextContent('Die Datei wurde vom Server wegen ihres Formats abgelehnt.');
        expect(result).not.toHaveTextContent('Prüfen Sie die Datei und die Belegnummer');
    });
});

import {beforeEach, describe, expect, it, vi} from 'vitest';
import {createEvent, fireEvent, screen} from '@testing-library/react';
import {renderWithProviders} from '../../../../test-setup';
import {UIContext, type UIContextType} from '../../../components/UIContext';
import DocumentDropZone from '../DocumentDropZone';

const showToast = vi.fn();
const uiValue = {
    confirm: vi.fn(),
    showToast,
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
} satisfies UIContextType;

interface ZoneOptions {
    maxBytes?: number;
    disabled?: boolean;
    rejectMessage?: string;
}

function renderZone(onFile: (file: File) => void, options: ZoneOptions = {}) {
    return renderWithProviders(
        <UIContext.Provider value={uiValue}>
            <DocumentDropZone
                testId="document-dropzone"
                accept={['application/pdf', '.pdf']}
                onFile={onFile}
                maxBytes={options.maxBytes}
                disabled={options.disabled}
                rejectMessage={options.rejectMessage}
                hint={<span>PDF, max. 10 MB</span>}
            />
        </UIContext.Provider>,
    );
}

const zone = () => screen.getByTestId('document-dropzone');

const drop = (file: File) => fireEvent.drop(zone(), {dataTransfer: {files: [file]}});
const dropFiles = (files: File[]) => fireEvent.drop(zone(), {dataTransfer: {files}});

beforeEach(() => vi.clearAllMocks());

describe('DocumentDropZone · gemeinsamer Upload-Drop (#297)', () => {
    // RE-17: dragleave in ein Kind-Element löscht den Drag-Zustand nicht;
    // erst das Verlassen der Zone selbst tut es.
    it('flackert beim Wechsel auf Kind-Elemente nicht (RE-17)', () => {
        renderZone(vi.fn());
        const el = zone();

        fireEvent.dragOver(el);
        expect(el).toHaveClass('border-primary');

        const leaveToChild = createEvent.dragLeave(el);
        Object.defineProperty(leaveToChild, 'relatedTarget', {value: el.querySelector('p')});
        fireEvent(el, leaveToChild);
        expect(el).toHaveClass('border-primary');

        const leaveZone = createEvent.dragLeave(el);
        Object.defineProperty(leaveZone, 'relatedTarget', {value: null});
        fireEvent(el, leaveZone);
        expect(el).not.toHaveClass('border-primary');
    });

    // BE-18/SB-22/BV-17: die Zone trägt eine note-Rolle statt einer
    // bedeutungslosen aria-Beschriftung am generischen div.
    it('ist als note gekennzeichnet statt mit aria-label am div (BE-18)', () => {
        renderZone(vi.fn());

        expect(screen.getByRole('note')).toBe(zone());
        expect(zone()).not.toHaveAttribute('aria-label');
    });

    it('übergibt die erste gültige Datei und zeigt keinen Fehler', () => {
        const onFile = vi.fn();
        renderZone(onFile);
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

        drop(file);

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(file);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('lehnt einen anderen Typ mit dem deutschen Hinweis ab', () => {
        const onFile = vi.fn();
        renderZone(onFile);

        drop(new File(['hello'], 'notizen.txt', {type: 'text/plain'}));

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Bitte laden Sie eine gültige Datei hoch.');
    });

    it('verwendet einen flow-spezifischen Ablehnungshinweis', () => {
        renderZone(vi.fn(), {rejectMessage: 'Bitte laden Sie eine PDF-Datei hoch.'});

        drop(new File(['hello'], 'notizen.txt', {type: 'text/plain'}));

        expect(showToast).toHaveBeenCalledWith('error', 'Bitte laden Sie eine PDF-Datei hoch.');
    });

    it('lehnt eine zu große Datei vor dem Callback ab', () => {
        const onFile = vi.fn();
        renderZone(onFile, {maxBytes: 1024});

        drop(new File([new Uint8Array(1025)], 'gross.pdf', {type: 'application/pdf'}));

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 1 kB erlaubt.');
    });

    it('erkennt den Typ bei leerem MIME aus der Dateiendung', () => {
        const onFile = vi.fn();
        renderZone(onFile);

        drop(new File(['%PDF-1.4'], 'rechnung.pdf', {type: ''}));

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('zeigt die Ziehe-Zustand-Klasse und setzt sie beim Verlassen zurück', () => {
        renderZone(vi.fn());

        expect(zone().className).toContain('border-base-300');
        fireEvent.dragOver(zone());
        expect(zone().className).toContain('border-primary');
        fireEvent.dragLeave(zone());
        expect(zone().className).toContain('border-base-300');
    });

    it('nimmt bei disabled keine Datei an', () => {
        const onFile = vi.fn();
        renderZone(onFile, {disabled: true});

        drop(new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'}));

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).not.toHaveBeenCalled();
    });

    // BV-01 (single-file surface): files 2..n are named, never silently dropped.
    it('benennt die ignorierten Dateien eines Mehrfach-Drops ausdrücklich', () => {
        const onFile = vi.fn();
        renderZone(onFile);
        const first = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});
        const second = new File(['%PDF-1.4'], 'zweite.pdf', {type: 'application/pdf'});
        const third = new File(['%PDF-1.4'], 'dritte.pdf', {type: 'application/pdf'});

        dropFiles([first, second, third]);

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(first);
        expect(showToast).toHaveBeenCalledWith(
            'info',
            'Es wurde nur „rechnung.pdf“ übernommen. 2 weitere Dateien wurden nicht verarbeitet: zweite.pdf, dritte.pdf. Bitte legen Sie jede Datei einzeln ab.',
        );
    });

    // Owner decision 2026-12-10: multi-file surfaces receive every file.
    it('übergibt bei onFiles alle abgelegten Dateien an den Aufrufer', () => {
        const onFiles = vi.fn();
        renderWithProviders(
            <UIContext.Provider value={uiValue}>
                <DocumentDropZone
                    testId="document-dropzone"
                    accept={['application/pdf', '.pdf']}
                    onFiles={onFiles}
                />
            </UIContext.Provider>,
        );
        const first = new File(['%PDF-1.4'], 'eins.pdf', {type: 'application/pdf'});
        const second = new File(['%PDF-1.4'], 'zwei.pdf', {type: 'application/pdf'});

        dropFiles([first, second]);

        expect(onFiles).toHaveBeenCalledWith([first, second]);
        expect(showToast).not.toHaveBeenCalled();
    });
});

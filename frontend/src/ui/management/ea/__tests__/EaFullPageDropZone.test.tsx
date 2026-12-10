import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, screen} from '@testing-library/react';
import {renderWithProviders} from '../../../../test-setup';
import {useEaFullPageDrop} from '../../../../logic/useEaFullPageDrop';
import {EA_DOCUMENT_MAX_BYTES} from '../../../../logic/useEaDocumentIntake';
import {UIContext, type UIContextType} from '../../../components/UIContext';
import DocumentDropZone from '../../components/DocumentDropZone';
import EaFullPageDropOverlay from '../EaFullPageDropOverlay';

const showToast = vi.fn();
const uiValue = {
    confirm: vi.fn(),
    showToast,
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
} satisfies UIContextType;

function View({onFile, children}: {onFile: (file: File) => void; children?: ReactNode}) {
    const {isDragging, onDragEnter, onDragOver, onDragLeave, onDrop} = useEaFullPageDrop(onFile);
    return (
        <div data-testid="ea-fullpage-dropzone"
             onDragEnter={onDragEnter} onDragOver={onDragOver}
             onDragLeave={onDragLeave} onDrop={onDrop}>
            <header data-testid="ea-view-header">Buchhaltung</header>
            <main aria-label="Buchhaltung">
                <EaFullPageDropOverlay isDragging={isDragging}/>
                {children}
            </main>
        </div>
    );
}

const root = () => screen.getByTestId('ea-fullpage-dropzone');
const overlay = () => screen.queryByTestId('ea-fullpage-drop-overlay');
const drop = (target: Element, file: File) =>
    fireEvent.drop(target, {dataTransfer: {files: [file]}});
const pdf = (name = 'rechnung.pdf') =>
    new File(['%PDF-1.4'], name, {type: 'application/pdf'});

beforeEach(() => vi.clearAllMocks());

describe('EA Fullpage-Drop (#308)', () => {
    it('zeigt beim Ziehen ein Overlay über der Ansicht und blendet es beim Verlassen aus', () => {
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={vi.fn()}/></UIContext.Provider>);

        expect(overlay()).not.toBeInTheDocument();
        fireEvent.dragOver(root());
        expect(overlay()).toBeVisible();
        expect(overlay()).toHaveTextContent('Datei hier ablegen');
        // BV-04: the overlay must not promise an upload that never happens —
        // the intake only inspects the file into a preview.
        expect(overlay()).toHaveTextContent('Die Datei wird zuerst geprüft und als Vorschau gezeigt — sie wird noch nicht hochgeladen oder gebucht.');
        expect(overlay()).not.toHaveTextContent('automatisch erkannt und hochgeladen');
        expect(overlay()?.className).toContain('pointer-events-none');

        fireEvent.dragLeave(root());
        expect(overlay()).not.toBeInTheDocument();
    });

    it('behält das Overlay beim Wechsel zwischen Kindern der Ansicht', () => {
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={vi.fn()}/></UIContext.Provider>);
        const header = screen.getByTestId('ea-view-header');

        fireEvent.dragEnter(root());
        fireEvent.dragEnter(header);
        fireEvent.dragLeave(root());
        expect(overlay()).toBeVisible();

        fireEvent.dragLeave(header);
        expect(overlay()).not.toBeInTheDocument();
    });

    it('startet den Intake beim Drop direkt und ohne weiteren Klick', () => {
        const onFile = vi.fn();
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={onFile}/></UIContext.Provider>);
        const file = pdf();

        drop(root(), file);

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(file);
        expect(showToast).not.toHaveBeenCalled();
        expect(overlay()).not.toBeInTheDocument();
    });

    it.each([
        ['application/pdf', 'rechnung.pdf'],
        ['image/png', 'beleg.png'],
        ['image/jpeg', 'beleg.jpg'],
    ])('übernimmt %s per Drop', (mime, name) => {
        const onFile = vi.fn();
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={onFile}/></UIContext.Provider>);
        const file = new File(['%PDF-1.4'], name, {type: mime});

        drop(root(), file);

        expect(onFile).toHaveBeenCalledWith(file);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('lehnt einen fremden Typ mit dem deutschen Hinweis ab', () => {
        const onFile = vi.fn();
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={onFile}/></UIContext.Provider>);

        drop(root(), new File(['hello'], 'notizen.txt', {type: 'text/plain'}));

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
    });

    it('lehnt eine Datei über 10 MiB vor dem Intake ab', () => {
        const onFile = vi.fn();
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={onFile}/></UIContext.Provider>);
        const file = pdf('gross.pdf');
        Object.defineProperty(file, 'size', {value: EA_DOCUMENT_MAX_BYTES + 1});

        drop(root(), file);

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 10 MB erlaubt.');
    });

    it('lässt eine innere Drop-Zone genau einmal zuständig sein', () => {
        const onFile = vi.fn();
        const innerOnFile = vi.fn();
        renderWithProviders(
            <UIContext.Provider value={uiValue}>
                <View onFile={onFile}>
                    <DocumentDropZone
                        testId="inner-dropzone"
                        accept={['application/pdf', '.pdf']}
                        onFile={innerOnFile}
                        maxBytes={EA_DOCUMENT_MAX_BYTES}
                    />
                </View>
            </UIContext.Provider>,
        );

        drop(screen.getByTestId('inner-dropzone'), pdf());

        expect(innerOnFile).toHaveBeenCalledTimes(1);
        expect(onFile).not.toHaveBeenCalled();
    });

    // BV-01: the full-page intake is single-file — extra files are named.
    it('benennt die ignorierten Dateien eines Mehrfach-Drops ausdrücklich', () => {
        const onFile = vi.fn();
        renderWithProviders(<UIContext.Provider value={uiValue}><View onFile={onFile}/></UIContext.Provider>);
        const first = pdf('rechnung.pdf');
        const second = pdf('zweite.pdf');

        fireEvent.drop(root(), {dataTransfer: {files: [first, second]}});

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(first);
        expect(showToast).toHaveBeenCalledWith(
            'info',
            'Es wurde nur „rechnung.pdf“ übernommen. Die Datei „zweite.pdf“ wurde nicht verarbeitet. Bitte legen Sie jede Datei einzeln ab.',
        );
    });

    it('startet keinen Intake für einen Drop innerhalb eines offenen Dialogs', () => {
        const onFile = vi.fn();
        renderWithProviders(
            <UIContext.Provider value={uiValue}>
                <View onFile={onFile}>
                    <div role="dialog"><button type="button" data-testid="dialog-child">Im Dialog</button></div>
                </View>
            </UIContext.Provider>,
        );

        fireEvent.dragOver(screen.getByTestId('dialog-child'));
        expect(overlay()).not.toBeInTheDocument();
        drop(screen.getByTestId('dialog-child'), pdf());

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).not.toHaveBeenCalled();
    });
});

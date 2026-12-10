import {beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, screen} from '@testing-library/react';
import {renderWithProviders} from '../../../../test-setup';
import {UIContext, type UIContextType} from '../../../components/UIContext';
import EaUploadDropZone from '../EaUploadDropZone';

const showToast = vi.fn();
const uiValue = {
    confirm: vi.fn(),
    showToast,
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
} satisfies UIContextType;

function renderZone(onFile: (file: File) => void, disabled = false) {
    return renderWithProviders(
        <UIContext.Provider value={uiValue}>
            <EaUploadDropZone onFile={onFile} disabled={disabled}/>
        </UIContext.Provider>,
    );
}

const drop = (file: File) => fireEvent.drop(screen.getByTestId('ea-upload-dropzone'), {
    dataTransfer: {files: [file]},
});

beforeEach(() => vi.clearAllMocks());

describe('EaUploadDropZone · Upload-Typen (#290)', () => {
    it.each([
        ['application/pdf', 'rechnung.pdf'],
        ['image/png', 'beleg.png'],
        ['image/jpeg', 'beleg.jpg'],
    ])('übernimmt %s per Drag & Drop', (mime, name) => {
        const onFile = vi.fn();
        renderZone(onFile);
        const file = new File(['%PDF-1.4'], name, {type: mime});

        drop(file);

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(file);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('lehnt andere Typen mit einem deutschen Hinweis ab', () => {
        const onFile = vi.fn();
        renderZone(onFile);

        drop(new File(['hello'], 'notizen.txt', {type: 'text/plain'}));

        expect(onFile).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
    });

    it('nimmt aus einer leeren Datei-Endung den Typ aus dem Dateinamen', () => {
        const onFile = vi.fn();
        renderZone(onFile);
        const file = new File(['%PDF-1.4'], 'rechnung.pdf', {type: ''});

        drop(file);

        expect(onFile).toHaveBeenCalledWith(file);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('nimmt bei disabled keine Datei an', () => {
        const onFile = vi.fn();
        renderZone(onFile, true);

        drop(new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'}));

        expect(onFile).not.toHaveBeenCalled();
    });

    // BV-01: the intake stays single-file — extra files are named inline.
    it('benennt bei einem Mehrfach-Drop die nicht verarbeiteten Dateien inline', () => {
        const onFile = vi.fn();
        renderZone(onFile);
        const first = new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});
        const second = new File(['%PDF-1.4'], 'zweite.pdf', {type: 'application/pdf'});

        fireEvent.drop(screen.getByTestId('ea-upload-dropzone'), {
            dataTransfer: {files: [first, second]},
        });

        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onFile).toHaveBeenCalledWith(first);
        expect(screen.getByTestId('ea-upload-ignored-files'))
            .toHaveTextContent('Nicht verarbeitet: zweite.pdf');
        expect(showToast).not.toHaveBeenCalled();
    });
});

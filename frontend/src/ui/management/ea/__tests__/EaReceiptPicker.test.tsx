import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { renderWithProviders } from '../../../../test-setup';
import { EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES } from '../../../../logic/eaUpload';
import EaReceiptPicker from '../EaReceiptPicker';

type PickerProps = Partial<ComponentProps<typeof EaReceiptPicker>>;

const fileWithSize = (name: string, type: string, size: number): File => {
    const file = new File(['beleg'], name, { type });
    Object.defineProperty(file, 'size', { value: size });

    return file;
};

function renderPicker(overrides: PickerProps = {}) {
    const onSelect = vi.fn();
    const view = renderWithProviders(
        <EaReceiptPicker
            file={null}
            previewUrl=""
            inputId="receipt-input"
            dropTestId="receipt-drop"
            onSelect={onSelect}
            hint="PDF, PNG oder JPEG"
            {...overrides}
        />,
    );

    return { onSelect, ...view };
}

const pick = (file: File) => userEvent.upload(screen.getByLabelText('Beleg auswählen'), file);

// userEvent.upload honours the input's accept attribute and silently drops a
// mismatching file before any change event. The picker's own guard is what is
// under test here, so the file is handed to the input directly.
const forcePick = (file: File) =>
    fireEvent.change(screen.getByLabelText('Beleg auswählen'), { target: { files: [file] } });

/**
 * #298/#399-R7: the native picker is a second way into the same upload, so it
 * must enforce the same accept list and the same 10-MiB limit as the drop
 * zone, show the German rejection inline, and offer a real reset.
 */
describe('EaReceiptPicker', () => {
    it('declares the shared accept list on the native input', () => {
        renderPicker();

        expect(screen.getByLabelText('Beleg auswählen'))
            .toHaveAttribute('accept', EA_DOCUMENT_ACCEPT.join(','));
    });

    it.each([
        ['beleg.pdf', 'application/pdf'],
        ['scan.png', 'image/png'],
        ['foto.jpeg', 'image/jpeg'],
    ])('accepts %s through the native picker', async (name, type) => {
        const { onSelect } = renderPicker();

        await pick(fileWithSize(name, type, 1024));

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect.mock.calls[0][0]).toBeInstanceOf(File);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('rejects a wrong file type with the German message and no selection', () => {
        const { onSelect } = renderPicker();

        forcePick(fileWithSize('notizen.txt', 'text/plain', 1024));

        expect(onSelect).not.toHaveBeenCalled();
        expect(screen.getByRole('alert'))
            .toHaveTextContent('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
    });

    it('accepts exactly 10 MiB but rejects one byte more', async () => {
        const { onSelect } = renderPicker();
        const input = screen.getByLabelText('Beleg auswählen');

        await userEvent.upload(input, fileWithSize('genau.pdf', 'application/pdf', EA_DOCUMENT_MAX_BYTES));
        expect(onSelect).toHaveBeenCalledTimes(1);

        await userEvent.upload(input, fileWithSize('zu-gross.pdf', 'application/pdf', EA_DOCUMENT_MAX_BYTES + 1));
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('alert'))
            .toHaveTextContent('Die Datei ist zu groß. Maximal 10 MB erlaubt.');
    });

    it('clears the rejection message once a valid file is chosen', () => {
        const { onSelect } = renderPicker();

        forcePick(fileWithSize('notizen.txt', 'text/plain', 1024));
        expect(screen.getByRole('alert')).toBeInTheDocument();

        forcePick(fileWithSize('beleg.pdf', 'application/pdf', 1024));

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('removes the selection through onSelect(null) and drops the message', async () => {
        const user = userEvent.setup();
        const { onSelect } = renderPicker({
            file: fileWithSize('beleg.pdf', 'application/pdf', 1024),
            previewUrl: 'blob:beleg',
        });

        await user.click(screen.getByRole('button', {name: 'Auswahl entfernen'}));

        expect(onSelect).toHaveBeenCalledWith(null);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('lets an owning flow take over the reset through onRemove', async () => {
        const user = userEvent.setup();
        const onRemove = vi.fn();
        const { onSelect } = renderPicker({
            file: fileWithSize('beleg.pdf', 'application/pdf', 1024),
            onRemove,
        });

        await user.click(screen.getByRole('button', {name: 'Auswahl entfernen'}));

        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('shows a chosen PDF in an iframe with the caller-owned preview URL', () => {
        renderPicker({
            file: fileWithSize('beleg.pdf', 'application/pdf', 1024),
            previewUrl: 'blob:pdf-preview',
        });

        const frame = screen.getByTitle('Vorschau beleg.pdf');
        expect(frame.tagName).toBe('IFRAME');
        expect(frame).toHaveAttribute('src', 'blob:pdf-preview');
    });

    it('shows an image receipt as an image with the preview URL', () => {
        renderPicker({
            file: fileWithSize('scan.png', 'image/png', 1024),
            previewUrl: 'blob:png-preview',
            previewTestId: 'receipt-preview',
        });

        const image = screen.getByRole('img', {name: 'Vorschau scan.png'});
        expect(image).toHaveAttribute('src', 'blob:png-preview');
        expect(screen.getByTestId('receipt-preview')).toContainElement(image);
    });

    it('treats a .pdf name as PDF even when the browser reports no MIME type', () => {
        renderPicker({
            file: fileWithSize('beleg.pdf', '', 1024),
            previewUrl: 'blob:unnamed-pdf',
        });

        expect(screen.getByTitle('Vorschau beleg.pdf')).toHaveAttribute('src', 'blob:unnamed-pdf');
    });
});

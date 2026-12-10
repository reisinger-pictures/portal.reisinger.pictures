import {describe, expect, it, vi} from 'vitest';
import {fireEvent, screen} from '@testing-library/react';
import {renderWithProviders} from '../../../../test-setup';
import InvoiceDragDropZone from '../invoice/InvoiceDragDropZone';

// #400 inventory: this surface already had its visible picker entry — pinned
// here (44 px, same handler as the drop) instead of adding a second one.
describe('InvoiceDragDropZone · sichtbarer Angebots-Picker (#400)', () => {
    it('zeigt den 44-px-Button „Angebot importieren (.pdf)" und reicht die Datei an dieselbe Pipeline', () => {
        const onFileUpload = vi.fn();
        renderWithProviders(<InvoiceDragDropZone isDragging={false} isOffer={false} onFileUpload={onFileUpload}/>);

        const button = screen.getByText('Angebot importieren (.pdf)');
        expect(button).toBeVisible();
        expect(button.closest('label')?.className).toContain('min-h-11');

        const input = screen.getByLabelText(/Angebot importieren/);
        expect(input).toHaveAttribute('accept', 'application/pdf');
        fireEvent.change(input, {target: {files: [new File(['%PDF-1.4'], 'angebot.pdf', {type: 'application/pdf'})]}});

        expect(onFileUpload).toHaveBeenCalledTimes(1);
    });

    it('zeigt auf einem Angebot-Dokument selbst keinen Import-Einstieg (Drop dort ebenfalls gesperrt)', () => {
        renderWithProviders(<InvoiceDragDropZone isDragging={false} isOffer onFileUpload={vi.fn()}/>);

        expect(screen.queryByText('Angebot importieren (.pdf)')).not.toBeInTheDocument();
        expect(screen.getByText('Manuelles Angebot')).toBeInTheDocument();
    });
});

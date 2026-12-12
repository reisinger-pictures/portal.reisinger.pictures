import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import EaDialogHeader from '../EaDialogHeader';

describe('EaDialogHeader · Kopfzeile ohne Umbruch (#293/#468)', () => {
    it('hält Titel und Intro in der schmalen Spalte und die Icon-only-Schließen-Aktion rechts daneben (#468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(
            <EaDialogHeader
                titleId="ea-header-test-title"
                title="Rechnung vorbereiten"
                intro="Erfassen Sie die Rechnung mit Datum und Betrag."
                onClose={onClose}
            />,
        );

        const header = screen.getByTestId('ea-dialog-header');
        expect(header).toHaveClass('flex', 'items-start', 'justify-between', 'gap-3');
        expect(header).not.toHaveClass('flex-wrap');

        const titleColumn = header.querySelector('.min-w-0') as HTMLElement;
        expect(titleColumn).toHaveClass('min-w-0', 'flex-1');
        expect(within(titleColumn).getByRole('heading', {name: 'Rechnung vorbereiten'}))
            .toHaveAttribute('id', 'ea-header-test-title');
        expect(within(titleColumn).getByText('Erfassen Sie die Rechnung mit Datum und Betrag.'))
            .toBeVisible();

        const close = within(header).getByRole('button', {name: 'Schließen'});
        expect(close).toHaveAttribute('aria-label', 'Schließen');
        expect(close).toHaveClass('shrink-0');
        // #468: kein sichtbares „Schließen"-Label mehr — nur ✕ + aria-label.
        expect(within(close).queryByText('Schließen')).not.toBeInTheDocument();
        expect(close.textContent).toBe('');
        expect(close.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(within(close).queryByText('✕')).not.toBeInTheDocument();

        await user.click(close);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('vergibt selbst eine Titel-ID, wenn der Dialog keine vorgibt', () => {
        renderWithProviders(<EaDialogHeader title="Datei prüfen" onClose={vi.fn()}/>);

        const heading = screen.getByRole('heading', {name: 'Datei prüfen'});
        expect(heading.getAttribute('id')).toBeTruthy();
        expect(screen.getByTestId('ea-dialog-header')).not.toHaveClass('flex-wrap');
    });

    it('behält die h3- und card-title-Variante der Monatsdialoge', () => {
        renderWithProviders(
            <EaDialogHeader
                title="Vorschau: beleg.pdf"
                titleClassName="card-title text-primary"
                headingLevel="h3"
                onClose={vi.fn()}
            />,
        );

        expect(screen.getByRole('heading', {level: 3, name: 'Vorschau: beleg.pdf'}))
            .toHaveClass('card-title', 'text-primary');
        expect(screen.getByRole('button', {name: 'Schließen'})).toBeVisible();
    });
});

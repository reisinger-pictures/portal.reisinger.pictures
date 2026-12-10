import {describe, expect, it} from 'vitest';
import {fireEvent, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../../../test-setup';
import type {EaHelpText} from '../../../../logic/useEa';
import EaHelpPopover from '../EaHelpPopover';

const help = (kz: string): EaHelpText => ({
    kz,
    bezeichnung: `Kennzahl ${kz}`,
    hilfetext: `Hilfetext zu ${kz}`,
    portal_note: null,
});

/** NAV-06/AW-13: Singleton, Escape mit Fokus-Rückgabe, Außenklick schließt. */
describe('EaHelpPopover (NAV-06/AW-13)', () => {
    it('öffnet nur ein Popover zur Zeit und verbindet Knopf und Tooltip', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <>
                <EaHelpPopover help={help('245')}/>
                <EaHelpPopover help={help('260')}/>
            </>,
        );

        const first = screen.getByRole('button', {name: 'Hilfe zu Kennzahl 245'});
        const second = screen.getByRole('button', {name: 'Hilfe zu Kennzahl 260'});
        expect(first).toHaveClass('min-h-11', 'min-w-11');
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

        await user.click(first);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Hilfetext zu 245');
        expect(first).toHaveAttribute('aria-expanded', 'true');
        expect(first.getAttribute('aria-controls')).toBeTruthy();
        expect(screen.getByRole('tooltip').id).toBe(first.getAttribute('aria-controls'));

        await user.click(second);
        expect(screen.getAllByRole('tooltip')).toHaveLength(1);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Hilfetext zu 260');
        expect(first).toHaveAttribute('aria-expanded', 'false');
    });

    it('schließt per Escape und gibt den Fokus an den Knopf zurück', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaHelpPopover help={help('245')}/>);

        const button = screen.getByRole('button', {name: 'Hilfe zu Kennzahl 245'});
        await user.click(button);
        expect(screen.getByRole('tooltip')).toBeVisible();

        await user.keyboard('{Escape}');

        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        expect(button).toHaveFocus();
    });

    it('schließt bei Klick außerhalb', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <div>
                <EaHelpPopover help={help('245')}/>
                <button type="button">Außerhalb</button>
            </div>,
        );

        await user.click(screen.getByRole('button', {name: 'Hilfe zu Kennzahl 245'}));
        expect(screen.getByRole('tooltip')).toBeVisible();

        fireEvent.mouseDown(screen.getByRole('button', {name: 'Außerhalb'}));
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });
});

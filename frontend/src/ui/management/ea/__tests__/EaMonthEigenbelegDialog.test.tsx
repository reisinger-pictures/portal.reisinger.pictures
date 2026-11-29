import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import EaMonthEigenbelegDialog from '../EaMonthEigenbelegDialog';

const onClose = vi.fn();
const onCreated = vi.fn();

function renderDialog() {
    return renderWithProviders(
        <EaMonthEigenbelegDialog year={2026} month={11} onClose={onClose} onCreated={onCreated}/>,
    );
}

describe('EaMonthEigenbelegDialog · Schließen-Konvention (#176)', () => {
    // #176: der Ausweg saß als beschrifteter „Schließen"-Knopf in der Fußzeile
    // und war damit der einzige Dialog mit anderer Position. Jetzt sitzt er
    // wie in allen EA-Dialogen als Icon in der Ecke — genau einmal.
    it('bietet genau eine Schließen-Aktion und zwar als Icon im Kopf (#176)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByTestId('ea-month-eigenbeleg-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('btn-circle');
        expect(dismissals[0]).toHaveTextContent('✕');

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

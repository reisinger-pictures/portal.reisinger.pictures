import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaSignature, type EaSignature } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaSignatureDialog from '../EaSignatureDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaSignature: vi.fn()};
});

const signature = (overrides: Partial<EaSignature> = {}): EaSignature => ({
    id: 7,
    year: 2026,
    month: 5,
    ea_document_id: null,
    provider: 'signaturdienst',
    status: 'signed',
    signed_at: '2026-05-31T10:00:00+02:00',
    note: null,
    ...overrides,
});

function renderDialog(overrides: {
    onClose?: () => void;
    onSigned?: (isTest: boolean) => void;
    onOpenReceipts?: () => void;
    onOpenMonth?: () => void;
} = {}) {
    const onClose = overrides.onClose ?? vi.fn();
    const onSigned = overrides.onSigned ?? vi.fn();
    renderWithProviders(
        <EaSignatureDialog
            year={2026}
            month={5}
            documents={[]}
            onClose={onClose}
            onSigned={onSigned}
            onOpenReceipts={overrides.onOpenReceipts}
            onOpenMonth={overrides.onOpenMonth}
        />,
    );
    return {onClose, onSigned};
}

describe('EaSignatureDialog (#91)', () => {
    beforeEach(() => {
        vi.mocked(createEaSignature).mockReset();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature(), is_test: false});
    });

    it('nennt Monat und Jahr und beschreibt das Erfassen der vorhandenen Signatur', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        expect(dialog).toHaveTextContent(/Signatur für Mai 2026 erfassen/);
        expect(dialog).toHaveTextContent(/dokumentiert die vorhandene/);
        expect(screen.getByTestId('ea-signature-confirm')).toHaveTextContent(/Vorhandene Signatur erfassen/);
    });

    it('verlangt einen Anbieter, bevor gespeichert wird', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-signature-confirm'));

        expect(await screen.findByText('Bitte einen Anbieter wählen')).toBeVisible();
        expect(createEaSignature).not.toHaveBeenCalled();
    });

    it('erfasst die Signatur mit status signed und meldet den Erfolg nach oben', async () => {
        const user = userEvent.setup();
        const {onClose, onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.type(screen.getByLabelText(/Notiz/), 'Extern signiert');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(createEaSignature).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            ea_document_id: null,
            provider: 'signaturdienst',
            status: 'signed',
            note: 'Extern signiert',
        }));
        expect(onSigned).toHaveBeenCalledWith(false);
        expect(onClose).toHaveBeenCalled();
    });

    it('kennzeichnet einen Testanbieter sichtbar und reicht is_test weiter', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature({
            provider: 'test-signaturdienst',
        }), is_test: true});
        const {onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'test-signaturdienst');
        expect(screen.getByRole('status')).toHaveTextContent(/Testsignatur/);

        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(true));
    });

    it('zeigt bei unvollständiger Beleglage die inhaltliche 422-Meldung statt eines generischen Fehlers', async () => {
        const user = userEvent.setup();
        const message = 'Der Monat 05/2026 ist unvollständig: 1 Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch ein selbst erstellter Eigenbeleg zählt — vor der Signatur.';
        vi.mocked(createEaSignature).mockRejectedValue(Object.assign(new Error('Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.'), {
            status: 422,
            info: {
                message,
                error: 'Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.',
                missing_receipts: ['R-7'],
                count: 1,
            },
        }));
        const onOpenReceipts = vi.fn();
        const onOpenMonth = vi.fn();
        renderDialog({onOpenReceipts, onOpenMonth});

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(message);
        expect(alert).toHaveTextContent(/Fehlende Belege: R-7/);
        expect(alert).toHaveTextContent(/Eigenbeleg/);
        expect(alert).not.toHaveTextContent(/Die Signatur konnte nicht erfasst werden/);

        await user.click(screen.getByTestId('ea-signature-open-receipts'));
        expect(onOpenReceipts).toHaveBeenCalled();
        expect(onOpenMonth).not.toHaveBeenCalled();
    });
});

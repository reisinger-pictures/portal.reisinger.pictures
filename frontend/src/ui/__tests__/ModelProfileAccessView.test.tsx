import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import type { ModelProfileAccess } from '../../logic/modelRegistration';

// MD-11: the magic-link profile view had no unit coverage at all — the
// age-proof re-upload branch and the photo rows were unreachable in tests.
const state = vi.hoisted(() => ({
    profile: null as ModelProfileAccess | null,
    update: vi.fn(),
    confirm: vi.fn(),
    transfer: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
    useParams: () => ({ token: 'token-abc' }),
}));

vi.mock('../components/UIContext', async () => {
    const React = await import('react');
    return {
        UIContext: React.createContext(null),
        useUI: () => ({
            showToast: vi.fn(),
            confirm: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }),
    };
});

vi.mock('../../logic/useBrand', () => ({
    useBrand: () => ({
        logoSrc: '/brands/rp/android-chrome-192x192.png',
        portalName: 'Test Portal',
    }),
}));

vi.mock('../../logic/useModelProfileAccess', () => ({
    useModelProfileAccess: () => ({
        profile: state.profile,
        error: null,
        isLoading: false,
        update: state.update,
        confirm: state.confirm,
        transfer: state.transfer,
    }),
}));

import ModelProfileAccessView from '../ModelProfileAccessView';

function makeProfile(overrides: Partial<ModelProfileAccess> = {}): ModelProfileAccess {
    return {
        brand: 'rp',
        display_name: 'Anna Beispiel',
        email: 'anna@example.com',
        catalog_version: 'v1',
        current_catalog_version: 'v1',
        is_catalog_outdated: false,
        answers: [
            { scope: 'person', key: 'first_name', label: 'Vorname', type: 'text', value: 'Anna' },
        ],
        gender: null,
        age_proof_required: true,
        age_proof_uploaded_at: '2026-01-01T00:00:00+00:00',
        submitted_at: null,
        last_confirmed_at: null,
        lifecycle_status: 'active',
        categories: [],
        sections: {
            basisdaten: {
                key: 'basisdaten',
                label: 'Basisdaten',
                questions: [
                    { key: 'first_name', label: 'Vorname', type: 'text', required: true, scope: 'person' },
                ],
            },
        },
        acts: [],
        photos: [],
        expires_at: null,
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    state.update.mockResolvedValue({ success: true, catalog_version: 'v1', last_confirmed_at: '2026-12-10T00:00:00+00:00' });
    state.confirm.mockResolvedValue({ success: true, last_confirmed_at: '2026-12-10T00:00:00+00:00', lifecycle_status: 'active' });
    state.transfer.mockResolvedValue({ success: true, act: {} });
});

describe('ModelProfileAccessView', () => {
    // MD-06: photos are recognisable — thumbnail, slot number and original
    // filename instead of a bare MIME type the owner cannot tell apart.
    it('shows a thumbnail, slot and filename per photo (MD-06)', () => {
        state.profile = makeProfile({
            photos: [
                {
                    id: 'photo-1',
                    visibility: 'public',
                    is_primary: true,
                    mime_type: 'image/jpeg',
                    original_name: 'portrait.jpg',
                    position: 0,
                    thumbnail_url: '/api/model-profil/token-abc/photos/photo-1',
                },
                {
                    id: 'photo-2',
                    visibility: 'internal',
                    is_primary: false,
                    mime_type: 'image/jpeg',
                },
            ],
        });

        renderWithProviders(<ModelProfileAccessView />);

        const thumb = screen.getByTestId('profile-photo-thumb-photo-1');
        expect(thumb).toHaveAttribute('src', '/api/model-profil/token-abc/photos/photo-1');
        expect(thumb).toHaveAttribute('alt', 'portrait.jpg');
        expect(screen.getByText('Foto 1: portrait.jpg')).toBeInTheDocument();
        // Payload without thumbnail data degrades to slot + MIME, no broken img.
        expect(screen.queryByTestId('profile-photo-thumb-photo-2')).not.toBeInTheDocument();
        expect(screen.getByText('Foto 2 (image/jpeg)')).toBeInTheDocument();
        // MD-06: the no-new-upload limitation is said out loud in the UI.
        expect(screen.getByText(/Neue Fotos lassen sich über diesen Profil-Link nicht hochladen/)).toBeInTheDocument();
    });

    // MD-02/MD-11: the re-upload branch (no proof stored yet) guards the
    // native picker inline; only a valid file reaches the save call.
    it('rejects a HEIC age proof inline and saves only the valid replacement (MD-02)', async () => {
        const user = userEvent.setup();
        state.profile = makeProfile({ age_proof_uploaded_at: null });

        renderWithProviders(<ModelProfileAccessView />);

        const input = screen.getByLabelText(/Altersnachweis/);
        fireEvent.change(input, {
            target: { files: [new File(['x'], 'ausweis.heic', { type: 'image/heic' })] },
        });

        const error = await screen.findByTestId('profile-age-proof-file-error');
        expect(error).toHaveTextContent('HEIC');
        expect(screen.queryByText('ausweis.heic')).not.toBeInTheDocument();

        const valid = new File(['x'], 'ausweis.jpg', { type: 'image/jpeg' });
        fireEvent.change(input, { target: { files: [valid] } });
        expect(screen.queryByTestId('profile-age-proof-file-error')).not.toBeInTheDocument();
        expect(screen.getByText('ausweis.jpg')).toBeInTheDocument();

        await user.click(screen.getByTestId('model-profile-save'));
        expect(state.update).toHaveBeenCalledWith(
            expect.objectContaining({ first_name: 'Anna' }),
            [],
            valid,
        );
    });

    it('hides the age-proof re-upload once a proof is stored', () => {
        state.profile = makeProfile();

        renderWithProviders(<ModelProfileAccessView />);

        expect(screen.queryByTestId('profile-age-proof')).not.toBeInTheDocument();
    });
});

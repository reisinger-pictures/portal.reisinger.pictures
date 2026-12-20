import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import UserProfileView from '../UserProfileView';
import { useAuth } from '../../logic/useAuth';

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('../management/components/ProfileSettingsCard', () => ({
    default: () => <div>Profil-Einstellungen</div>,
}));

vi.mock('../components/LightroomCatalogsProfileCard', () => ({
    default: () => <div>Lightroom-Kataloge</div>,
}));

vi.mock('../components/ApiTokensCard', () => ({
    default: () => <div>API-Token-Karte</div>,
}));

describe('UserProfileView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders the API token card for a registered user', () => {
        vi.mocked(useAuth).mockReturnValue({ user: { id: 'u1', guest_id: null } } as never);

        renderWithProviders(<UserProfileView />);

        expect(screen.getByText('API-Token-Karte')).toBeInTheDocument();
    });

    it('hides the API token card for a guest session', () => {
        vi.mocked(useAuth).mockReturnValue({ user: { id: 'g1', guest_id: 'g1' } } as never);

        renderWithProviders(<UserProfileView />);

        expect(screen.queryByText('API-Token-Karte')).not.toBeInTheDocument();
        expect(screen.getByText('Profil-Einstellungen')).toBeInTheDocument();
    });
});

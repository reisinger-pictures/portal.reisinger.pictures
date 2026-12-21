import { Trans } from "@lingui/react/macro";
import ProfileSettingsCard from './management/components/ProfileSettingsCard';
import LightroomCatalogsProfileCard from './components/LightroomCatalogsProfileCard';
import ApiTokensCard from './components/ApiTokensCard';
import PageLayout from './components/PageLayout';
import { useAuth } from '../logic/useAuth';
import { isRegisteredUser } from '../logic/identity';

export default function UserProfileView() {
    const { user } = useAuth();
    // Guests reach /profile with a `user` object whose `guest_id` is set. Their
    // token endpoints answer 403, so the API-token card is registered-user only.

    return (
        <PageLayout currentView="profile">
            <div className="p-4 md:p-10 max-w-4xl mx-auto w-full flex flex-col gap-8">
                <h1 className="text-4xl font-bold"><Trans>Mein Profil</Trans></h1>
                <ProfileSettingsCard />
                <LightroomCatalogsProfileCard />
                {isRegisteredUser(user) && <ApiTokensCard />}
            </div>
        </PageLayout>
    );
}

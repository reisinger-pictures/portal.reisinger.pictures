import { useState } from 'react';
import {Link} from 'react-router-dom';
import {useAuth} from '../../logic/useAuth';
import {useSearch} from '../../logic/useSearch';
import {Gallery} from '../../logic/useGalleries';
import Sidebar from '../components/Sidebar';
import SearchBarWithSuggestions from '../components/SearchBarWithSuggestions';
import MobileBrandLink from '../components/MobileBrandLink';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

export default function ClientDashboard() {
    const {user} = useAuth();
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const [isSearchFocused, setIsSearchFocused] = useState(false);
    const {results: discoveryFeed} = useSearch(''); // Öffentliche Galerien laden

    if (!user) {
        return (
            <main className="min-h-dvh bg-base-200 flex items-center justify-center p-4">
                <div role="alert" className="alert alert-info w-full max-w-xl bg-base-100 shadow-lg">
                    <div className="space-y-2">
                        <h1 className="text-xl font-bold"><Trans>Bitte melde dich an</Trans></h1>
                        <p><Trans>Melde dich an, um deine freigeschalteten Galerien und Bestellungen zu sehen.</Trans></p>
                        <div className="flex flex-wrap gap-3">
                            <Link to="/" className="btn btn-primary min-h-11"><Trans>Zur Anmeldung</Trans></Link>
                            <Link to="/search" className="btn btn-outline min-h-11"><Trans>Galerien entdecken</Trans></Link>
                        </div>
                    </div>
                </div>
            </main>
        );
    }

    const userName = user.name;
    return (
        <div className="flex h-screen bg-base-100 overflow-hidden relative">
            <div
                id="client-sidebar"
                className={`fixed inset-y-0 left-0 z-50 w-full md:w-72 2xl:w-80 transform transition-transform duration-300 ease-in-out md:relative md:translate-x-0 ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
                <Sidebar onCloseMobile={() => setIsSidebarOpen(false)}/>
            </div>

            <main className="flex-1 overflow-y-auto flex flex-col w-full relative bg-base-200">
                <header className="p-4 border-b border-base-300 bg-base-100 sticky top-0 z-30 flex items-center gap-3">
                    <button
                         type="button"
                         className={`btn btn-square btn-ghost md:hidden shrink-0 ${isSearchFocused ? 'hidden' : ''}`}
                         aria-label={t`Menü öffnen`}
                         aria-expanded={isSidebarOpen}
                         aria-controls="client-sidebar"
                         onClick={() => setIsSidebarOpen(true)}
                     >
                        <span className="iconify mdi--menu text-2xl" aria-hidden="true"></span>
                    </button>
                    <MobileBrandLink hidden={isSearchFocused} />

                    <SearchBarWithSuggestions clearOnSubmit onFocusChange={setIsSearchFocused} />
                </header>

                <div className="container mx-auto p-8 relative z-0">
                    <h1 className="text-3xl font-bold mb-8"><Trans>Willkommen zurück, {userName}!</Trans></h1>
                    {(user.my_galleries?.length ?? 0) > 0 ? (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                            {user.my_galleries?.map((g: Gallery) => (
                                // KK-07: the whole card is the link (stretched-link
                                // pattern) — keyboard/screen-reader reachable, no
                                // nested interactive element.
                                <Link key={g.id} to={'/' + g.full_path}
                                      className="card bg-base-100 shadow-xl hover:shadow-2xl transition-shadow border border-base-300 group">
                                    <div className="card-body">
                                        <h2 className="card-title text-primary">{g.name}</h2>
                                        <div className="card-actions justify-end mt-4">
                                            <span className="btn btn-primary btn-sm min-h-11 pointer-events-none"><Trans>Öffnen</Trans></span>
                                        </div>
                                    </div>
                                </Link>
                            ))}
                        </div>
                    ) : (
                        <div role="status" className="alert shadow-lg bg-base-100 border border-base-300">
                            <div>
                                <p><Trans>Aktuell sind keine privaten Galerien für dich freigeschaltet.</Trans></p>
                                <Link to="/search" className="btn btn-primary btn-sm min-h-11 mt-3">
                                    <Trans>Öffentliche Galerien entdecken</Trans>
                                </Link>
                            </div>
                        </div>
                    )}

                    {/* --- NEU: Öffentliche Galerien anzeigen --- */}
                    {discoveryFeed?.galleries && discoveryFeed.galleries.length > 0 && (
                        <div className="mt-12 border-t border-base-300 pt-8">
                            <h2 className="text-2xl font-bold mb-6 flex items-center gap-2">
                                <span className="iconify mdi--earth text-primary"></span> <Trans>Öffentliche Entdeckungen</Trans>
                            </h2>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                {discoveryFeed.galleries.map(g => (
                                    <Link key={g.id} to={'/' + g.full_path} className="card bg-base-100 shadow-xl hover:shadow-2xl transition-shadow border border-base-300">
                                        <div className="card-body">
                                            <h2 className="card-title text-primary">{g.name}</h2>
                                            <div className="card-actions justify-end mt-4">
                                                <span className="btn btn-outline btn-sm min-h-11 pointer-events-none"><Trans>Ansehen</Trans></span>
                                            </div>
                                        </div>
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
}

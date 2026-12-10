import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import PageLayout from './components/PageLayout';
import ResponsiveImage from './components/ResponsiveImage';
import ErrorMessage from './components/ErrorMessage';
import {Link, useSearchParams} from 'react-router-dom';
import {useSearch} from '../logic/useSearch';
import {useAuth} from '../logic/useAuth';
import HighlightText from './components/HighlightText';

function photoResultLabel(title: string | null | undefined, filename: string | undefined, galleryName: string | undefined) {
    const photoName = title || filename || t`Bild`;
    const gallery = galleryName || t`unbekannte Galerie`;
    return t`Foto ${photoName} aus Galerie ${gallery}`;
}

export default function SearchView() {
    const [searchParams, setSearchParams] = useSearchParams();
    const query = searchParams.get('q') || '';
    const {results, isLoading, isError, mutate} = useSearch(query);
    const {user} = useAuth();
    // FS-08: capped lists read "mind. n" — the count itself stays a plain
    // variable for the Lingui macro.
    const galleriesCount = results?.galleries.length ?? 0;
    const photosCount = results?.photos.length ?? 0;
    const galleriesCountLabel = results?.galleries_capped ? t`mind. ${galleriesCount}` : String(galleriesCount);
    const photosCountLabel = results?.photos_capped ? t`mind. ${photosCount}` : String(photosCount);

    return (
        <PageLayout currentView="search">
            <div className="container mx-auto max-w-7xl p-4 md:p-8">
                <h1 className="text-2xl md:text-3xl font-bold mb-8 text-center">
                    {query ? <><Trans>Suchergebnisse für</Trans> <span
                        className="text-primary">"{query}"</span></> : <Trans>Neueste Entdeckungen</Trans>}
                </h1>

                {isLoading && <div className="flex justify-center p-10" role="status"><span className="flex flex-col items-center gap-3"><span
                    className="loading loading-spinner loading-lg text-primary"></span><span><Trans>Suchergebnisse werden geladen …</Trans></span></span></div>}
                {isError && <ErrorMessage message={t`Fehler beim Laden der Ergebnisse.`} onRetry={() => void mutate()} />}

                {!isLoading && !isError && results && (
                    <div className="space-y-12">
                        <section>
                            <h2 className="text-xl font-bold mb-4 flex items-center gap-2 border-b border-base-300 pb-2">
                                <span className="iconify mdi--folder-multiple text-primary"></span> <Trans>Galerien</Trans>{' '}
                                ({galleriesCountLabel})
                            </h2>
                            {results.galleries.length > 0 ? (
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                    {results.galleries.map(g => (
                                        <Link key={g.id} to={'/' + g.full_path}
                                              className="card block bg-base-100 shadow-xl hover:shadow-2xl border border-base-300 transition-shadow transition-transform hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                                            <div className="card-body p-4 flex flex-row items-center">
                                                <div className="text-2xl mr-2"></div>
                                                <h3 className="card-title text-base text-primary truncate flex-1" title={g.name}><HighlightText text={g.name} highlight={query} /></h3>
                                                <span
                                                    className="iconify mdi--chevron-right text-xl opacity-50"></span>
                                            </div>
                                        </Link>
                                    ))}
                                </div>
                            ) : (
                                <div className="flex flex-wrap items-center gap-3">
                                    <p className="opacity-50"><Trans>Keine passenden Galerien gefunden.</Trans></p>
                                    {query && (
                                        <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={() => setSearchParams(prev => { prev.delete('q'); return prev; })}>
                                            <Trans>Suche zurücksetzen</Trans>
                                        </button>
                                    )}
                                </div>
                            )}
                        </section>

                        <section>
                            <h2 className="text-xl font-bold mb-4 flex items-center gap-2 border-b border-base-300 pb-2">
                                <span className="iconify mdi--image-multiple text-primary"></span> <Trans>Fotos</Trans>{' '}
                                ({photosCountLabel})
                            </h2>
                            {results.photos.length > 0 ? (
                                <div
                                    className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                                    {results.photos.map(p => (
                                        <Link key={p.id} to={`/photos/${p.id}`}
                                              aria-label={photoResultLabel(p.title, p.filename, p.gallery?.name)}
                                              className="block relative aspect-square bg-base-300 rounded overflow-hidden group shadow-md hover:shadow-xl transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                                            <ResponsiveImage src={p.thumb_url} srcSet={p.srcset} alt={p.title || p.filename || t`Bild`} containerClassName="absolute inset-0 w-full h-full" className="object-cover w-full h-full group-hover:scale-105 transition-transform" />
                                            
                                        </Link>
                                    ))}
                                </div>
                            ) : (
                                <div className="flex flex-wrap items-center gap-3">
                                    <p className="opacity-50"><Trans>Keine passenden Fotos gefunden.</Trans></p>
                                    {query && (
                                        <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={() => setSearchParams(prev => { prev.delete('q'); return prev; })}>
                                            <Trans>Suche zurücksetzen</Trans>
                                        </button>
                                    )}
                                </div>
                            )}
                        </section>

                        {/* RT-12: guests only see public results; an empty
                            result must explain that private galleries appear
                            after signing in instead of looking broken. */}
                        {!user && (
                            <p className="opacity-70">
                                <Trans>Private Galerien werden erst nach der Anmeldung angezeigt. Bitte melden Sie sich über das Menü an, um Ihre Galerien zu sehen.</Trans>{' '}
                                <Link to="/" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Zur Anmeldung</Trans></Link>
                            </p>
                        )}
                    </div>
                )}
            </div>
            {!user && (
                <nav aria-label={t`Weitere rechtliche Informationen:`} className="container mx-auto max-w-7xl p-4 md:hidden print:hidden">
                    <ul className="flex flex-wrap gap-x-4 gap-y-1 border-t border-base-300 pt-3">
                        <li><Link to="/privacy" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Datenschutzerklärung</Trans></Link></li>
                        <li><Link to="/license-terms" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>AGB &amp; Lizenzbedingungen</Trans></Link></li>
                        <li><Link to="/widerruf" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Widerrufsbelehrung</Trans></Link></li>
                        <li><Link to="/impressum" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Impressum</Trans></Link></li>
                    </ul>
                </nav>
            )}
        </PageLayout>
    );
}

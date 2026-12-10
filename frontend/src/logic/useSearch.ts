import useSWR from 'swr';
import {fetcher} from '../api';
import {Photo} from './useGallery';
import {Gallery} from './useGalleries';

export interface SearchResults {
    galleries: Gallery[];
    photos: Photo[];
    // FS-08: the server caps each list — when the cap is hit, the heading
    // must say "mind. n" instead of presenting the page size as the total.
    galleries_capped?: boolean;
    photos_capped?: boolean;
}

export function useSearch(query: string, personal: boolean = false, skipEmpty: boolean = false) {
    const shouldFetch = !(skipEmpty && query.trim() === '');
    const key = shouldFetch ? `/api/search?q=${encodeURIComponent(query)}${personal ? '&personal=true' : ''}` : null;

    const {data, error, isLoading, mutate} = useSWR<SearchResults>(
        key,
        fetcher,
        {
            revalidateOnFocus: false,
        }
    );

    return {results: shouldFetch ? data : undefined, isLoading: shouldFetch && isLoading, isError: shouldFetch ? error : undefined, mutate};
}

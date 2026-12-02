import { DEFAULT_PARAMS } from './constants';
import { Filters } from './types';

const FILTER_KEYS: (keyof Filters)[] = [
    'genre',
    'sort_by',
    'order_by',
    'minimum_rating',
    'query_term',
    'quality',
    'year_from',
    'year_to',
    'languages',
];

/** Whether a search or any filter narrows the movie list (page and page size don't count) */
export const hasActiveFilters = (filters: Partial<Filters>) =>
    FILTER_KEYS.some((key) => String(filters[key] ?? DEFAULT_PARAMS[key] ?? '') !== String(DEFAULT_PARAMS[key] ?? ''));

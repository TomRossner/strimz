import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { BsTrash } from 'react-icons/bs';
import { BiSearch } from 'react-icons/bi';
import { API_URL } from '@/utils/constants';
import { subtitleLanguageName as languageName } from '@/utils/languages';
import { parseSubtitleFile as parseFile, ParsedSubtitleFile as ParsedFile } from '@/utils/savedSubtitles';
import { resolveCountryCode } from '@/utils/detectLanguage';
import { formatBytes } from '@/utils/bytes';
import { forgetSubtitleFile } from '@/services/library';
import { forgetDownloadSubtitle } from '@/utils/downloadsCache';
import Button from './Button';
import ConfirmDialog from './ConfirmDialog';
import Flag from './Flag';
import LoadingIcon from './LoadingIcon';
import PosterPlaceholder from './PosterPlaceholder';
import WithTooltip from './WithTooltip';

type MovieGroup = { key: string; imdbCode?: string; nameTitle: string; year?: number; files: ParsedFile[] };

type MovieInfo = { title: string; year?: number; poster: string };

// Shared across mounts: the same movie isn't looked up again each time Settings opens
const movieInfoCache = new Map<string, Promise<MovieInfo | null>>();

/** A movie's proper title, year and poster by IMDb code (TMDB, through the server) */
const movieInfo = (imdbCode: string) => {
    const cached = movieInfoCache.get(imdbCode);
    if (cached) return cached;
    const lookup = axios.get<{ poster?: string; title?: string; year?: number }>(`${API_URL}/movies/poster`, { params: { imdb: imdbCode } })
        .then(({ data }) => (data?.title || data?.poster ? { title: data.title || '', year: data.year, poster: data.poster || '' } : null))
        .catch(() => {
            movieInfoCache.delete(imdbCode);
            return null;
        });
    movieInfoCache.set(imdbCode, lookup);
    return lookup;
};

interface SavedSubtitlesProps {
    /** The subtitles folder */
    folderPath: string;
}

/**
 * The subtitle files in the subtitles folder, by movie: find them, and delete the ones that are
 * wrong or out of sync (the next time that language is picked, a new one is downloaded).
 */
const SavedSubtitles = ({ folderPath }: SavedSubtitlesProps) => {
    const [files, setFiles] = useState<ParsedFile[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [query, setQuery] = useState('');
    const [infos, setInfos] = useState<Record<string, MovieInfo | null>>({});
    const [pendingDelete, setPendingDelete] = useState<{ file: ParsedFile; title: string } | null>(null);
    const [deleteError, setDeleteError] = useState('');

    const loadFiles = useCallback(async () => {
        if (!folderPath) {
            setFiles([]);
            return;
        }
        setIsLoading(true);
        try {
            const list = await window.electronAPI.listSubtitleFiles(folderPath);
            setFiles(list.map(parseFile));
        } catch (error) {
            console.error('Failed to list subtitles:', error);
            setFiles([]);
        } finally {
            setIsLoading(false);
        }
    }, [folderPath]);

    useEffect(() => {
        loadFiles();
    }, [loadFiles]);

    const groups = useMemo(() => {
        const byMovie = new Map<string, MovieGroup>();
        files.forEach((file) => {
            const key = file.imdbCode || `file:${file.name}`;
            const group = byMovie.get(key) ?? { key, imdbCode: file.imdbCode, nameTitle: file.nameTitle, year: file.year, files: [] };
            group.files.push(file);
            byMovie.set(key, group);
        });
        byMovie.forEach((group) => group.files.sort((a, b) => languageName(a.lang).localeCompare(languageName(b.lang))));
        return [...byMovie.values()];
    }, [files]);

    // Proper titles and posters for the movies, as they arrive
    useEffect(() => {
        let cancelled = false;
        groups.forEach((group) => {
            if (!group.imdbCode || group.imdbCode in infos) return;
            const imdbCode = group.imdbCode;
            movieInfo(imdbCode).then((info) => {
                if (!cancelled) setInfos((current) => ({ ...current, [imdbCode]: info }));
            });
        });
        return () => {
            cancelled = true;
        };
    }, [groups, infos]);

    const titleOf = useCallback((group: MovieGroup) => (
        (group.imdbCode && infos[group.imdbCode]?.title) || group.nameTitle
    ), [infos]);

    const visibleGroups = useMemo(() => {
        const wanted = query.trim().toLowerCase();
        const matching = wanted
            ? groups.filter((group) => (
                titleOf(group).toLowerCase().includes(wanted)
                || group.nameTitle.toLowerCase().includes(wanted)
                || group.files.some((file) => languageName(file.lang).toLowerCase().includes(wanted) || file.lang === wanted)
            ))
            : groups;
        return [...matching].sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    }, [groups, query, titleOf]);

    const totalSize = files.reduce((sum, file) => sum + file.size, 0);

    const confirmDelete = async () => {
        if (!pendingDelete) return;
        const { file } = pendingDelete;
        setPendingDelete(null);
        const deleted = await window.electronAPI.deleteSubtitleFile(file.path, folderPath).catch(() => false);
        if (!deleted) {
            setDeleteError(`Couldn't delete ${file.name}. It may be in use; try again after closing the player.`);
            return;
        }
        setDeleteError('');
        // Nothing should try to load it again: what was watched with it resumes without subtitles
        forgetSubtitleFile(file.name);
        forgetDownloadSubtitle(file.name);
        setFiles((current) => current.filter((entry) => entry.path !== file.path));
    };

    return (
        <div className='flex w-full flex-col gap-2'>
            <div className='flex w-full flex-wrap items-center justify-between gap-2'>
                <p className='flex items-center gap-2'>
                    Saved subtitles
                    {files.length > 0 && (
                        <span className='rounded-full bg-stone-800 px-2 py-0.5 text-xs text-stone-400'>
                            {files.length} {files.length === 1 ? 'file' : 'files'} · {formatBytes(totalSize)}
                        </span>
                    )}
                </p>
                {groups.length > 0 && (
                    <label className='relative flex items-center'>
                        <BiSearch className='pointer-events-none absolute left-2 text-stone-400' />
                        <input
                            type='search'
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder='Search by movie or language'
                            aria-label='Search saved subtitles'
                            className='w-60 rounded-sm bg-stone-800 py-1 pl-7 pr-2 text-sm text-white outline-none placeholder:text-stone-500 focus:ring-1 focus:ring-stone-500'
                        />
                    </label>
                )}
            </div>

            {deleteError && <p className='text-sm text-red-300'>{deleteError}</p>}

            {isLoading && files.length === 0 ? (
                <div className='flex items-center gap-2 py-2 text-sm text-stone-400'>
                    <LoadingIcon size={16} /> Loading subtitles...
                </div>
            ) : groups.length === 0 ? (
                <p className='py-2 text-sm italic text-stone-400'>No subtitles saved yet. They are saved here when you pick a language in the player or a movie's details.</p>
            ) : visibleGroups.length === 0 ? (
                <p className='py-2 text-sm italic text-stone-400'>No saved subtitles match "{query}".</p>
            ) : (
                <ul className='flex max-h-96 w-full flex-col divide-y divide-stone-800 overflow-y-auto rounded-sm border border-stone-800'>
                    {visibleGroups.map((group) => {
                        const info = group.imdbCode ? infos[group.imdbCode] : null;
                        const title = titleOf(group);
                        const year = info?.year || group.year;
                        return (
                            <li key={group.key} className='flex items-center gap-3 px-2 py-2'>
                                {info?.poster ? (
                                    <img src={info.poster} alt='' className='aspect-[2/3] w-9 shrink-0 rounded-sm object-cover' />
                                ) : (
                                    <PosterPlaceholder loading={!!group.imdbCode && !(group.imdbCode in infos)} className='w-9 shrink-0 text-xs' />
                                )}
                                <div className='flex min-w-0 grow flex-col gap-1'>
                                    <span className='truncate text-sm font-medium' title={title}>
                                        {title}
                                        {year ? <span className='font-normal text-stone-400'> ({year})</span> : null}
                                    </span>
                                    <div className='flex flex-wrap gap-1.5'>
                                        {group.files.map((file) => (
                                            <span
                                                key={file.path}
                                                className='group/file flex items-center gap-1.5 rounded-sm border border-stone-700 bg-stone-900 py-0.5 pl-1.5 pr-0.5 text-xs'
                                            >
                                                <Flag code={file.lang ? resolveCountryCode(file.lang) : null} className='h-3 w-[18px] rounded-[2px] object-cover' />
                                                <WithTooltip label={`${file.name} · ${formatBytes(file.size)}`}>
                                                    <span>{group.imdbCode ? languageName(file.lang) : file.name}</span>
                                                </WithTooltip>
                                                <Button
                                                    title={`Delete ${languageName(file.lang)} subtitles`}
                                                    aria-label={`Delete ${languageName(file.lang)} subtitles of ${title}`}
                                                    onClick={() => setPendingDelete({ file, title })}
                                                    className='h-5 w-5 bg-transparent p-0 text-stone-400 hover:bg-red-500/30 hover:text-red-300'
                                                >
                                                    <BsTrash className='text-[11px]' />
                                                </Button>
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            <ConfirmDialog
                isOpen={!!pendingDelete}
                title='Delete subtitles?'
                message={pendingDelete ? (
                    <span>
                        The {languageName(pendingDelete.file.lang)} subtitles of <b>{pendingDelete.title}</b> will be deleted.
                        Picking that language again downloads new ones.
                    </span>
                ) : ''}
                confirmLabel='Delete'
                destructive
                onConfirm={confirmDelete}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
};

export default SavedSubtitles;

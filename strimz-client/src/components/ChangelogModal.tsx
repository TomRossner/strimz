import React, { useCallback, useEffect, useState } from 'react';
import { FiExternalLink } from 'react-icons/fi';
import { MdNewReleases } from 'react-icons/md';
import { IoWarningOutline } from 'react-icons/io5';
import Dialog from './Dialog';
import CloseButton from './CloseButton';
import Button from './Button';
import LoadingIcon from './LoadingIcon';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectChangelogModal } from '@/store/modals/modals.selectors';
import { closeModal } from '@/store/modals/modals.slice';
import { compareVersions, getReleases, Release } from '@/services/releases';
import { version as currentVersion } from '../../package.json';

/** **bold** and `code` within a line; the rest stays plain text (never HTML) */
const renderInline = (text: string) =>
    text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
        if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i} className='font-semibold text-white'>{part.slice(2, -2)}</strong>;
        if (/^`[^`]+`$/.test(part)) return <code key={i} className='rounded bg-stone-800 px-1 text-[0.9em] text-amber-200'>{part.slice(1, -1)}</code>;
        // A link shows its text: links open on GitHub, from the button below
        return part.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    });

/**
 * The few Markdown forms the release notes use: headings, bullet lists, paragraphs. The release's
 * own "## Strimz vX.Y.Z" heading is left out: the card shows the version already.
 */
const ReleaseNotes = ({ notes }: { notes: string }) => {
    const blocks: React.ReactNode[] = [];
    let items: string[] = [];
    const flushList = () => {
        if (!items.length) return;
        blocks.push(
            <ul key={blocks.length} className='ml-5 list-disc space-y-1 text-stone-300 marker:text-stone-500'>
                {items.map((item, i) => <li key={i}>{renderInline(item)}</li>)}
            </ul>,
        );
        items = [];
    };

    for (const raw of notes.split('\n')) {
        const line = raw.trim();
        const bullet = line.match(/^[-*]\s+(.*)$/);
        if (bullet) {
            items.push(bullet[1]);
            continue;
        }
        flushList();
        if (!line || /^#{1,2}\s+Strimz v/i.test(line)) continue;
        const heading = line.match(/^(#{1,6})\s+(.*)$/);
        if (heading) {
            blocks.push(<h4 key={blocks.length} className='mt-3 text-base font-semibold text-white first:mt-0'>{renderInline(heading[2])}</h4>);
        } else {
            blocks.push(<p key={blocks.length} className='text-stone-300'>{renderInline(line)}</p>);
        }
    }
    flushList();

    return blocks.length
        ? <div className='flex flex-col gap-1.5 text-sm leading-relaxed'>{blocks}</div>
        : <p className='text-sm italic text-stone-500'>No notes for this version.</p>;
};

const formatDate = (iso: string) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

const ReleaseCard = ({ release }: { release: Release }) => {
    const order = compareVersions(release.version, currentVersion);
    return (
        <article className='rounded-sm border border-stone-700 bg-stone-950/60 px-4 py-3'>
            <header className='mb-2 flex items-center gap-2'>
                <h3 className='text-lg font-bold text-white'>v{release.version}</h3>
                {order === 0 && <span className='rounded-full bg-blue-500/20 px-2 py-0.5 text-xs font-medium text-blue-300'>Current</span>}
                {order > 0 && <span className='rounded-full bg-green-500/20 px-2 py-0.5 text-xs font-medium text-green-300'>New</span>}
                <time dateTime={release.publishedAt} className='ml-auto text-xs text-stone-500'>{formatDate(release.publishedAt)}</time>
            </header>
            <ReleaseNotes notes={release.notes} />
        </article>
    );
};

/** What changed in each version of the app, from its releases on GitHub, newest first */
const ChangelogModal = () => {
    const isOpen = useAppSelector(selectChangelogModal);
    const dispatch = useAppDispatch();
    const [releases, setReleases] = useState<Release[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);

    const handleClose = useCallback(() => dispatch(closeModal('changelog')), [dispatch]);

    const load = useCallback(() => {
        setIsLoading(true);
        setError(null);
        getReleases()
            .then(setReleases)
            .catch((err: unknown) => {
                const message = err instanceof Error && !/fetch/i.test(err.message) ? err.message : "Couldn't reach GitHub. Check your connection.";
                setError(message);
            })
            .finally(() => setIsLoading(false));
    }, []);

    useEffect(() => {
        if (isOpen && !releases) load();
    }, [isOpen, releases, load]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') handleClose(); };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, handleClose]);

    return (
        <Dialog isOpen={isOpen} size='medium' className='flex-col px-2 pb-2'>
            <CloseButton onClose={handleClose} className='md:flex absolute p-1 text-base' />
            <div className='flex items-center gap-2 px-2 py-1'>
                <MdNewReleases className='text-2xl text-orange-400' />
                <p className='text-2xl font-bold text-slate-100'>Changelog</p>
                {/* On the right, clear of the close button */}
                <span className='ml-auto mr-10 rounded-full border border-stone-600 bg-stone-800 px-2.5 py-0.5 text-xs text-stone-300'>
                    You're on <span className='font-semibold text-white'>v{currentVersion}</span>
                </span>
            </div>

            <div className='flex max-h-[70vh] min-h-40 w-full flex-col gap-3 overflow-y-auto px-2 py-2'>
                {isLoading && (
                    <div className='flex grow items-center justify-center gap-2 py-10 text-stone-400'>
                        <LoadingIcon size={18} />
                        Loading the release notes…
                    </div>
                )}
                {!isLoading && error && (
                    <div className='flex grow flex-col items-center justify-center gap-3 py-10 text-center'>
                        <IoWarningOutline className='text-3xl text-amber-400' />
                        <p className='text-stone-300'>{error}</p>
                        <Button onClick={load} className='bg-stone-700 px-3 hover:bg-stone-600'>Try again</Button>
                    </div>
                )}
                {!isLoading && !error && releases?.length === 0 && (
                    <p className='py-10 text-center text-stone-400'>No releases yet.</p>
                )}
                {!isLoading && !error && releases?.map((release) => <ReleaseCard key={release.version} release={release} />)}
            </div>

            <div className='flex justify-end px-2 pt-2'>
                <Button onClick={() => window.electronAPI.openChangelog()} className='gap-2 bg-transparent text-sm text-blue-400 hover:text-blue-300'>
                    View on GitHub
                    <FiExternalLink />
                </Button>
            </div>
        </Dialog>
    );
};

export default ChangelogModal;

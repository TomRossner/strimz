import BackButton from '@/components/BackButton';
import BackToTop from '@/components/BackToTop';
import Button from '@/components/Button';
import ConfirmDialog from '@/components/ConfirmDialog';
import Container from '@/components/Container';
import Page from '@/components/Page';
import PageDescription from '@/components/PageDescription';
import PageTitle from '@/components/PageTitle';
import QualityBadge from '@/components/QualityBadge';
import { resumeItem } from '@/utils/resumeWatch';
import { clearHistory, getLibrarySnapshot, isMostlyWatched, removeHistoryItem, subscribeLibrary, WatchHistoryItem } from '@/services/library';
import { useAppDispatch } from '@/store/hooks';
import { openModal } from '@/store/modals/modals.slice';
import { setSelectedMovie } from '@/store/movies/movies.slice';
import { posterForWatch } from '@/utils/downloadsCache';
import { releaseTitle } from '@/utils/downloadPoster';
import { formatTime } from '@/utils/formatTime';
import { watchedQuality } from '@/utils/qualities';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { BsArrowCounterclockwise, BsInfoCircle, BsPlayFill, BsTrash } from 'react-icons/bs';
import { BiMoviePlay } from 'react-icons/bi';
import { useNavigate } from 'react-router-dom';
import { useMissingPosters } from '@/components/useMissingPosters';
import WithTooltip from '@/components/WithTooltip';
import SubtitleBadge from '@/components/SubtitleBadge';
import YearBadge from '@/components/YearBadge';

/** The same columns as the library's movie grid */
const GRID_CLASS = 'grid grid-cols-3 xs:grid-cols-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 2xl:grid-cols-8 gap-3 w-full';

const displayTitleOf = (item: WatchHistoryItem) => (
    item.kind === 'episode'
        ? item.title
        : (item.movie?.title || releaseTitle(item.title).title || item.title)
);

type HistoryCardProps = {
    item: WatchHistoryItem;
    onPlay: (item: WatchHistoryItem, fromStart: boolean) => void;
    onDetails: (item: WatchHistoryItem) => void;
    onRemove: (item: WatchHistoryItem) => void;
};

const HistoryCard = ({ item, onPlay, onDetails, onRemove }: HistoryCardProps) => {
    const watched = isMostlyWatched(item);
    const isEpisode = item.kind === 'episode';
    const poster = posterForWatch(item);
    const quality = watchedQuality(item);
    const title = displayTitleOf(item);
    const progress = item.duration > 0 ? Math.min(100, (item.position / item.duration) * 100) : 0;
    const actionLabel = watched ? 'Watch again' : 'Resume';

    const subtitle = watched
        ? ['Watched', item.year].filter(Boolean).join(' · ')
        : item.duration > 0
            ? `${formatTime(item.position)} / ${formatTime(item.duration)}`
            : item.position > 0 ? `${formatTime(item.position)} in` : 'In progress';

    return (
        <div className={`group flex min-w-0 flex-col ${isEpisode ? 'col-span-2' : ''}`}>
            <div className={`relative isolate overflow-hidden rounded-sm bg-stone-800 transition-transform duration-150 group-hover:scale-[1.03] ${isEpisode ? 'aspect-video' : 'aspect-[2/3]'}`}>
                <button
                    type='button'
                    onClick={() => onPlay(item, watched)}
                    aria-label={`${actionLabel} ${title}`}
                    className='absolute inset-0 cursor-pointer'
                >
                    {poster ? (
                        <img src={poster} alt='' className='h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100' />
                    ) : (
                        <span className='flex h-full w-full items-center justify-center text-4xl text-stone-600'>
                            <BiMoviePlay />
                        </span>
                    )}
                    <span className='absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100'>
                        {/* The tooltip on the play button itself, not the whole poster */}
                        <WithTooltip label={`${actionLabel} ${title}`}>
                            <span className='flex h-12 w-12 items-center justify-center rounded-full bg-white text-black shadow-lg'>
                                {watched
                                    ? <BsArrowCounterclockwise className='text-2xl' />
                                    : <BsPlayFill className='ml-0.5 text-3xl' />}
                            </span>
                        </WithTooltip>
                    </span>
                </button>

                {quality && <QualityBadge quality={quality} className='pointer-events-none absolute z-10 top-1.5 right-1.5' />}
                {/* The release year (movies only), then the subtitles resuming brings back */}
                <span className='absolute z-10 bottom-2.5 left-1.5 flex items-center gap-1'>
                    {!isEpisode && <YearBadge year={item.year || item.movie?.year || releaseTitle(item.title).year} className='px-1 text-[10px]' />}
                    <SubtitleBadge subtitle={item.subtitle} className='static' />
                </span>
                {watched && (
                    <span className='pointer-events-none absolute z-10 top-1.5 left-1.5 select-none rounded-sm border border-green-400 bg-black/70 px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-wide text-green-300 backdrop-blur-sm'>
                        Watched
                    </span>
                )}

                {/* Always visible, out of the way of the badges */}
                <div className='absolute z-10 bottom-2 right-1.5 flex gap-1'>
                    {item.movie && (
                        <Button
                            onClick={() => onDetails(item)}
                            title='Details'
                            aria-label={`Details of ${title}`}
                            className='aspect-square h-7 w-7 bg-black/70 p-0 text-sm hover:bg-stone-700'
                        >
                            <BsInfoCircle />
                        </Button>
                    )}
                    <Button
                        onClick={() => onRemove(item)}
                        title='Remove from history'
                        aria-label={`Remove ${title} from history`}
                        className='aspect-square h-7 w-7 bg-black/70 p-0 text-sm hover:bg-red-500/30 hover:text-red-300'
                    >
                        <BsTrash />
                    </Button>
                </div>

                {!watched && item.duration > 0 && (
                    <span className='pointer-events-none absolute bottom-0 left-0 right-0 z-10 h-1 bg-black/60'>
                        <span className='block h-full bg-blue-500' style={{ width: `${progress}%` }} />
                    </span>
                )}
            </div>

            {/* Always two lines tall, so the cards in a row line up */}
            <p className='mt-1.5 min-h-10 text-sm leading-5 text-white line-clamp-2' title={title}>{title}</p>
            <p className='truncate text-xs text-stone-400'>
                {subtitle}
                {isEpisode ? ' · Episode' : ''}
            </p>
        </div>
    );
};

const HistoryPage = () => {
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const { history } = useSyncExternalStore(subscribeLibrary, getLibrarySnapshot);
    // Movies without a poster (from a magnet link or a file) get one looked up
    useMissingPosters(history);
    const [confirmClear, setConfirmClear] = useState(false);
    const [pendingRemove, setPendingRemove] = useState<WatchHistoryItem | null>(null);
    const [isBackToTopBtnVisible, setIsBackToTopBtnVisible] = useState(false);

    useEffect(() => {
        const handleScroll = () => setIsBackToTopBtnVisible(window.scrollY > (window.screenY + 800));
        window.addEventListener('scroll', handleScroll);
        return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    const closeConfirm = useCallback(() => {
        setConfirmClear(false);
        setPendingRemove(null);
    }, []);

    const play = (item: WatchHistoryItem, fromStart: boolean) => resumeItem(item, dispatch, navigate, { fromStart });

    const showDetails = (item: WatchHistoryItem) => {
        if (!item.movie) return;
        dispatch(setSelectedMovie(item.movie));
        dispatch(openModal('movie'));
    };

    const inProgress = history.filter((item) => !isMostlyWatched(item));
    const watched = history.filter((item) => isMostlyWatched(item));

    const section = (title: string, items: WatchHistoryItem[]) => items.length > 0 && (
        <section className='mb-6 w-full' aria-label={title}>
            <div className='mb-3 flex items-center gap-2'>
                <h2 className='text-xl font-semibold text-white'>{title}</h2>
                <span className='rounded-full bg-stone-800 px-2 py-0.5 text-xs text-stone-400'>{items.length}</span>
            </div>
            <div className={GRID_CLASS}>
                {items.map((item) => (
                    <HistoryCard
                        key={item.key}
                        item={item}
                        onPlay={play}
                        onDetails={showDetails}
                        onRemove={setPendingRemove}
                    />
                ))}
            </div>
        </section>
    );

    return (
        <Page>
            <Container id='historyPage' className='grow'>
                <PageTitle>
                    <BackButton cb={() => navigate(-1)} />
                    <span className='grow -mt-1'>History</span>
                    {history.length > 0 && (
                        <Button onClick={() => setConfirmClear(true)} className='gap-1.5 text-sm bg-stone-800'>
                            <BsTrash />
                            Clear history
                        </Button>
                    )}
                </PageTitle>
                <PageDescription>Movies and episodes you have started. Pick up where you left off, or watch a favorite again.</PageDescription>

                <BackToTop isVisible={isBackToTopBtnVisible} />

                {history.length === 0 ? (
                    <div className='flex w-full flex-col items-center gap-2 rounded-md border border-dashed border-stone-700 py-12 text-center'>
                        <BiMoviePlay className='text-3xl text-stone-600' />
                        <p className='font-medium text-stone-300'>Nothing played yet</p>
                        <p className='text-sm text-stone-500'>Movies you watch appear here, so you can come back to them.</p>
                    </div>
                ) : (
                    <>
                        {section('Continue watching', inProgress)}
                        {section('Watched', watched)}
                    </>
                )}
            </Container>

            <ConfirmDialog
                isOpen={confirmClear || pendingRemove !== null}
                title={confirmClear ? 'Clear history?' : 'Remove from history?'}
                message={confirmClear
                    ? 'Your whole watch history will be deleted.'
                    : <><span className='font-semibold'>{pendingRemove ? displayTitleOf(pendingRemove) : ''}</span> will be removed from your watch history.</>}
                confirmLabel={confirmClear ? 'Delete history' : 'Remove'}
                destructive
                onConfirm={() => {
                    if (confirmClear) clearHistory();
                    else if (pendingRemove) removeHistoryItem(pendingRemove.key);
                    closeConfirm();
                }}
                onCancel={closeConfirm}
            />
        </Page>
    );
};

export default HistoryPage;

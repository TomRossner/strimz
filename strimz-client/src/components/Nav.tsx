import React, { useCallback } from 'react';
import Search from './Search';
import { FaFilter } from 'react-icons/fa';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal, openModal } from '../store/modals/modals.slice';
import { selectMovieModal } from '../store/modals/modals.selectors';
import { twMerge } from 'tailwind-merge';
import { GiHamburgerMenu } from 'react-icons/gi';
import Logo from './Logo';
import Button from './Button';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MdOutlineBrowserUpdated } from 'react-icons/md';
import { selectUpdateProgress, selectUpdateStatus } from '@/store/updates/updates.selectors';
import { setHighlightInstall } from '@/store/updates/updates.slice';

interface NavProps {
  withSearchBar: boolean;
  className?: string;
}

const Nav = ({withSearchBar = true, className}: NavProps) => {
  const dispatch = useAppDispatch();
  const isMovieDialogOpen = useAppSelector(selectMovieModal);

  const {pathname} = useLocation();
  const navigate = useNavigate();

  const updateStatus = useAppSelector(selectUpdateStatus);
  const updateProgress = useAppSelector(selectUpdateProgress);
  const isUpdateReady = updateStatus === 'downloaded';
  const isSettingsPage = pathname.startsWith('/settings');
  // The button leads to Settings, where the update is installed: not needed once there
  const hasUpdate = (isUpdateReady || updateStatus === 'available') && !isSettingsPage;

  const handleUpdateClick = useCallback(() => {
    dispatch(setHighlightInstall(true));
    navigate('/settings');
  }, [dispatch, navigate]);

  const handleOpen = useCallback(() => {
    if (isMovieDialogOpen) {
      dispatch(closeModal('movie'));
    }

    dispatch(openModal('filters'));
  }, [dispatch, isMovieDialogOpen]);

  const menuItems = [
    {
      title: 'Library',
      link: '/',
    },
    {
      title: 'Favorites',
      link: '/favorites',
    },
    {
      title: 'Watch list',
      link: '/watch-list',
    },
    {
      title: 'Downloads',
      link: '/downloads',
    },
  ]

  const isPlayerPage = pathname.toLowerCase().startsWith('/stream/') || pathname.toLowerCase().startsWith('/watch-file');

  return (
    <nav
      hidden={isPlayerPage}
      className={twMerge(`
        sticky
        top-0
        left-0
        bg-stone-900
        md:pb-1
        md:pt-1
        md:px-1
        py-1.5
        px-2
        w-full
        flex
        z-10
        items-center
        gap-1
        flex-wrap
        md:flex-nowrap
        shadow-xl
        shadow-stone-950
        ${className}
      `)}
    >
      <Button onClick={() => dispatch(openModal('menu'))} className='text-xl text-stone-300 bg-stone-700 hover:bg-stone-600 py-2 absolute md:top-0 md:left-0.5 top-2 left-2 md:relative'>
        <GiHamburgerMenu />
      </Button>

      <Logo />

      <ul className='hidden items-center gap-1 grow lg:flex'>
        {
          menuItems.map(({title, link}, i) => {
            const isActive: boolean = pathname.endsWith(link);

            return (
              <Link
                key={i}
                to={link}
                className={twMerge(`whitespace-nowrap px-3 xl:px-4 py-1 hover:bg-stone-800 rounded-sm transition-colors duration-150 cursor-pointer text-stone-300 hover:text-stone-50 ${isActive && 'font-bold bg-stone-800 text-white'}`)}
              >
                {title}
              </Link>
            )
          })
        }
      </ul>

      <div className='grow' />

      {hasUpdate && (
        <Button
          title={isUpdateReady ? 'A new version is ready. Click to install it from Settings.' : 'A new version is downloading.'}
          onClick={handleUpdateClick}
          className={twMerge(`
            relative
            shrink-0
            overflow-visible
            whitespace-nowrap
            gap-2
            text-sm
            py-1.5
            px-3
            mr-1
            md:mr-0
            ml-auto
            md:ml-0
            ${isUpdateReady
              ? 'bg-green-700 hover:bg-green-600 text-white'
              : 'bg-stone-800 hover:bg-stone-700 text-blue-300'}
          `)}
        >
          <MdOutlineBrowserUpdated className='shrink-0 text-lg' />
          {isUpdateReady ? (
            <span>Update ready</span>
          ) : (
            <>
              {/* One line always: the words only where the nav has room, the tooltip says it otherwise */}
              <span className='tabular-nums'>
                <span className='hidden xl:inline'>Downloading update </span>
                {updateProgress !== null ? `${Math.floor(updateProgress)}%` : <span className='xl:hidden'>...</span>}
                {updateProgress === null && <span className='hidden xl:inline'>...</span>}
              </span>
              {updateProgress !== null && (
                <span className='pointer-events-none absolute inset-x-1.5 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-stone-700'>
                  <span className='block h-full bg-blue-400 transition-[width] duration-500' style={{ width: `${Math.min(100, updateProgress)}%` }} />
                </span>
              )}
            </>
          )}
          {isUpdateReady && (
            // Inset from the right edge: the ping grows to twice the dot's size, and past the
            // edge of the page it would make the page scroll sideways on every pulse
            <span className='pointer-events-none absolute -top-1 right-1 flex size-2.5'>
              <span className='absolute inline-flex h-full w-full animate-ping rounded-full bg-green-300 opacity-75' />
              <span className='relative inline-flex size-2.5 rounded-full bg-green-300' />
            </span>
          )}
        </Button>
      )}

      {withSearchBar && (
        <section id='searchSection' className='flex w-full md:w-fit items-center gap-2'>
          <Button
            title='Filters'
            onMouseDown={handleOpen}
            className='md:hover:bg-stone-600 active:bg-stone-600 active:text-white py-1.5 text-md'
          >
            <FaFilter/>
          </Button>
          
          <Search />
        </section>
      )}

    </nav>
  )
}

export default Nav;
import React, { useCallback } from 'react';
import Search from './Search';
import { FaFilter } from 'react-icons/fa';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal, openModal } from '../store/modals/modals.slice';
import { selectMovieModal } from '../store/modals/modals.selectors';
import { twMerge } from 'tailwind-merge';
import { GiHamburgerMenu } from 'react-icons/gi';
import Logo from './Logo';
import MagnetIcon from './MagnetIcon';
import UpdateDot from './UpdateDot';
import DownloadsCountBadge from './DownloadsCountBadge';
import Button from './Button';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { IoSettingsSharp } from 'react-icons/io5';
import { selectUpdateStatus } from '@/store/updates/updates.selectors';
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
  const isUpdateReady = updateStatus === 'downloaded';
  const isSettingsPage = pathname.startsWith('/settings');
  // An update waits: the Settings button also points out "Install update" there (not needed once on Settings)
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
      title: 'Watch later',
      link: '/watch-list',
    },
    {
      title: 'Downloads',
      link: '/downloads',
    },
    {
      title: 'History',
      link: '/history',
    },
  ]

  // Settings is a button, not a link in the row: always in reach, and where the update dot shows
  const settingsButton = (
    <Button
      title='Settings'
      aria-label='Settings'
      onClick={() => (hasUpdate ? handleUpdateClick() : navigate('/settings'))}
      className={twMerge(
        // 2px larger than the filter icon (the gear leaves more room around it), 1px less padding: the same size of button
        'relative mr-2 overflow-visible bg-stone-800 md:hover:bg-stone-700 active:bg-stone-700 active:text-white px-[7px] py-[5px] text-md',
        isSettingsPage && 'bg-stone-700 text-white'
      )}
    >
      <IoSettingsSharp className='size-[18px]' />
      <UpdateDot className='absolute -top-0.5 -right-0.5' />
    </Button>
  );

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
      <Button onClick={() => dispatch(openModal('menu'))} className='text-xl text-stone-300 bg-stone-700 hover:bg-stone-600 py-2 absolute md:top-0 md:left-0.5 top-2 left-2 md:relative overflow-visible'>
        <GiHamburgerMenu />
        <UpdateDot className='absolute -top-0.5 -right-0.5' />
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
                className={twMerge(`inline-flex items-center gap-1.5 whitespace-nowrap px-3 xl:px-4 py-1 hover:bg-stone-800 rounded-sm transition-colors duration-150 cursor-pointer text-stone-300 hover:text-stone-50 ${isActive && 'font-bold bg-stone-800 text-white'}`)}
              >
                {title}
                {link === '/downloads' && <DownloadsCountBadge />}
              </Link>
            )
          })
        }
      </ul>

      <div className='grow' />


      {withSearchBar && (
        <section id='searchSection' className='flex min-w-0 shrink w-full md:w-fit items-center gap-2'>
          <Button
            title='Filters'
            onMouseDown={handleOpen}
            className='bg-stone-800 md:hover:bg-stone-700 active:bg-stone-700 active:text-white py-1.5 text-md'
          >
            <FaFilter/>
          </Button>
          
          <Search />

          <Button
            title='Play from magnet link'
            onClick={() => dispatch(openModal('playFromMagnet'))}
            className='bg-stone-800 md:hover:bg-stone-700 active:bg-stone-700 px-1 py-0.5 text-md'
          >
            <MagnetIcon width='1.5em' height='1.5em' />
          </Button>

          {settingsButton}
        </section>
      )}

      {/* Pages without the search bar: on its own at the right */}
      {!withSearchBar && settingsButton}

    </nav>
  )
}

export default Nav;
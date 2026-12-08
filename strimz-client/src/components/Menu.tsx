import { AnimatePresence, motion } from 'framer-motion';
import React from 'react';
import CloseButton from './CloseButton';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal, openModal } from '../store/modals/modals.slice';
import { selectMenu } from '../store/modals/modals.selectors';
import { BsStarFill } from 'react-icons/bs';
import MagnetPullLabel from './MagnetPullLabel';
import HoverAnimatedIcon from './HoverAnimatedIcon';
import WalkingBugLabel from './WalkingBugLabel';
import UpdateDot from './UpdateDot';
import DownloadsCountBadge from './DownloadsCountBadge';
import { MdWatchLater } from 'react-icons/md';
import { IoSettingsSharp } from 'react-icons/io5';
import Logo from './Logo';
import Footer from './Footer';
import { Link, useLocation } from 'react-router-dom';
import { twMerge } from 'tailwind-merge';
import { GoHomeFill } from 'react-icons/go';
import Button from './Button';
import { BiSolidDownload } from 'react-icons/bi';
import { MdHistory } from 'react-icons/md';
import { HiOutlineQueueList } from 'react-icons/hi2';
import { MdNewReleases } from 'react-icons/md';
import { openPopcornGame } from '@/utils/popcornGame';
import PoppingPopcornIcon from './popcorn/PoppingPopcornIcon';


const Menu = () => {
    const dispatch = useAppDispatch();
    const handleClose = () => dispatch(closeModal('menu'));
    const { pathname } = useLocation();
    
    const menuItems = [
        // {
        //     text: "Downloads",
        //     icon: <BsDownload />
        // },
        {
            text: "Library",
            icon: <HoverAnimatedIcon animation='hop'><GoHomeFill className='text-sky-400' /></HoverAnimatedIcon>
        },
        {
            text: "Favorites",
            icon: <HoverAnimatedIcon animation='twinkle'><BsStarFill className='text-yellow-400' /></HoverAnimatedIcon>
        },
        {
            text: "Watch later",
            icon: <HoverAnimatedIcon animation='ring'><MdWatchLater className='text-blue-400' /></HoverAnimatedIcon>
        },
        {
            text: "Downloads",
            icon: <HoverAnimatedIcon animation='drop'><BiSolidDownload className='text-green-400' /></HoverAnimatedIcon>
        },
        {
            text: "History",
            icon: <HoverAnimatedIcon animation='rewind'><MdHistory className='text-violet-400' /></HoverAnimatedIcon>
        },
        {
            text: "Lists",
            icon: <HoverAnimatedIcon animation='nudge'><HiOutlineQueueList className='text-teal-400' /></HoverAnimatedIcon>
        },
        {
            text: "Settings",
            icon: <HoverAnimatedIcon animation='spin'><IoSettingsSharp className='text-stone-400' /></HoverAnimatedIcon>
        },
        {
            text: "Report a bug",
            // Its bug walks about the row: behind the letters, now and then over them
            label: <WalkingBugLabel text='Report a bug' iconClassName='text-red-400' />,
        },
    ]
    
    const isMenuOpen = useAppSelector(selectMenu);

    const features: { text: string; icon?: React.ReactNode; content?: React.ReactNode; onClick: () => void; className: string }[] = [
        {
            text: "Play from magnet link",
            // The magnet pulls its label in on hover
            content: <MagnetPullLabel text='Play from magnet link' />,
            onClick: () => dispatch(openModal('playFromMagnet')),
            className: 'text-blue-500 hover:text-blue-400',
        },
        {
            text: "Play Popcorn Catch",
            // The same 🍿 as the "Play while you wait" button, popping on hover
            icon: <PoppingPopcornIcon />,
            onClick: () => openPopcornGame('menu'),
            className: 'text-amber-400 hover:text-amber-300',
        },
    ]

    const setLink = (text: string): string => {
        switch (text.toLowerCase()) {
            case 'library':
                return '';
            case 'report a bug':
                return 'reports';
            case 'watch later':
                return 'watch-list';
            
                default:
                return text.toLowerCase();
        }
    }

  return (
    <AnimatePresence>
        {isMenuOpen && (
            <motion.ul
                initial={{left: '-100%'}}
                animate={{left: 0, transition: {duration: 0.2}}}
                exit={{left: '-100%', transition: {duration: 0.4}}}
                className='w-56 h-[100vh] fixed top-0 flex flex-col gap-1 bg-stone-950 z-50'
            >
                <div className='w-full relative flex gap-1 h-fit py-1 items-center justify-between mb-4'>
                    <Link to={"/"} onClick={() => dispatch(closeModal('menu'))}><Logo className='text-3xl' /></Link>
                    <CloseButton onClose={handleClose} className='z-40 md:flex w-fit text-xl p-1 relative mr-1' />
                </div>

                {menuItems.map(item => {
                    // The page you're on
                    // Absolute: a relative link would resolve from the current page (/downloads/history)
                    const to = `/${setLink(item.text)}`;
                    const isCurrent = pathname === to;
                    return (
                    <Link
                        to={to}
                        onClick={() => dispatch(closeModal('menu'))}
                        key={item.text}
                        aria-current={isCurrent ? 'page' : undefined}
                        className={twMerge(
                            'w-full text-lg flex items-center gap-2 cursor-pointer hover:bg-stone-800 transition-all text-white px-2 py-1 text-start',
                            isCurrent && 'bg-stone-800 font-semibold'
                        )}
                    >
                        {item.label ?? <>{item.icon}{item.text}</>}
                        {/* A new version: it is installed from Settings */}
                        {item.text === 'Settings' && <UpdateDot className='relative ml-auto mr-1' />}
                        {item.text === 'Downloads' && <DownloadsCountBadge className='ml-auto' />}
                    </Link>
                    );
                })}

                <hr className='my-5 w-[90%] mx-auto' />

                {features.map(f => (
                    <Button
                        key={f.text}
                        onClick={() => {
                            f.onClick();
                            handleClose();
                        }}
                        className={twMerge('bg-transparent gap-2 w-full justify-start', f.className)}
                    >
                        {f.content ?? <>{f.icon}{f.text}</>}
                    </Button>
                ))}
                <div className='grow' />

                {/* What changed in each version, from the releases on GitHub */}
                <button
                    type='button'
                    onClick={() => {
                        dispatch(openModal('changelog'));
                        handleClose();
                    }}
                    className='w-full text-lg flex items-center gap-2 cursor-pointer hover:bg-stone-800 transition-all text-white px-2 py-1 text-start'
                >
                    <HoverAnimatedIcon animation='pulse'><MdNewReleases className='text-orange-400' /></HoverAnimatedIcon>
                    Changelog
                </button>

                <Footer />
            </motion.ul>
        )}
    </AnimatePresence>
  )
}

export default Menu;
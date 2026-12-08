import { AnimatePresence, motion } from 'framer-motion';
import React from 'react';
import CloseButton from './CloseButton';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal, openModal } from '../store/modals/modals.slice';
import { selectMenu } from '../store/modals/modals.selectors';
import { BsStarFill } from 'react-icons/bs';
import MagnetIcon from './MagnetIcon';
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
import { MdBugReport, MdHistory } from 'react-icons/md';
import { HiOutlineQueueList } from 'react-icons/hi2';
import { openPopcornGame } from '@/utils/popcornGame';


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
            icon: <GoHomeFill className='text-sky-400' />
        },
        {
            text: "Favorites",
            icon: <BsStarFill className='text-yellow-400' />
        },
        {
            text: "Watch later",
            icon: <MdWatchLater className='text-blue-400' />
        },
        {
            text: "Downloads",
            icon: <BiSolidDownload className='text-green-400' />
        },
        {
            text: "History",
            icon: <MdHistory className='text-violet-400' />
        },
        {
            text: "Lists",
            icon: <HiOutlineQueueList className='text-teal-400' />
        },
        {
            text: "Settings",
            icon: <IoSettingsSharp className='text-stone-400' />
        },
        {
            text: "Report a bug",
            icon: <MdBugReport className='text-red-400' />
        },
    ]
    
    const isMenuOpen = useAppSelector(selectMenu);

    const features = [
        {
            text: "Play from magnet link",
            icon: <MagnetIcon width='1.5em' height='1.5em' />,
            onClick: () => dispatch(openModal('playFromMagnet')),
            className: 'text-blue-500 hover:text-blue-400',
        },
        {
            text: "Play Popcorn Catch",
            // The same 🍿 as the "Play while you wait" button
            icon: <span aria-hidden className='flex size-[1.5em] shrink-0 items-center justify-center text-[1.2em] leading-none'>🍿</span>,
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
                        {item?.icon}
                        {item?.text}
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
                        {f.icon}
                        {f.text}
                    </Button>
                ))}
                <div className='grow' />

                <Footer />
            </motion.ul>
        )}
    </AnimatePresence>
  )
}

export default Menu;
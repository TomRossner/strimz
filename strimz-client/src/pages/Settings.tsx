import Button from '../components/Button';
import Container from '../components/Container';
import Page from '../components/Page';
import PageTitle from '../components/PageTitle';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { selectSettings } from '../store/settings/settings.selectors';
import { DEFAULT_SETTINGS, fetchUserSettings, setSettings, Settings } from '../store/settings/settings.slice';
import React, { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdOpenInNew } from 'react-icons/md';
import { useBlocker, useNavigate } from 'react-router-dom';
import CheckForUpdatesButton from '@/components/CheckForUpdatesButton';
import BackButton from '@/components/BackButton';
import CloseButton from '@/components/CloseButton';
import PageDescription from '@/components/PageDescription';
import OptionDescription from '@/components/OptionDescription';
import { formatBytes, FREE_GB_REQUIRED, FREE_PERCENTAGE_REQUIRED, ONE_GB } from '@/utils/bytes';
import LoadingIcon from '@/components/LoadingIcon';
import { PiDownload } from 'react-icons/pi';
import { twMerge } from 'tailwind-merge';
import Footer from '@/components/Footer';
import { IoWarningOutline } from 'react-icons/io5';
import { DiskSpaceInfo } from '@/utils/types';
import axios from 'axios';
import { API_URL } from '@/utils/constants';
import NumberInput from '@/components/NumberInput';
import { getDefaultSubtitlesPath } from '@/services/subtitles';
import { selectHighlightInstall } from '@/store/updates/updates.selectors';
import { setHighlightInstall } from '@/store/updates/updates.slice';
import ConfirmDialog from '@/components/ConfirmDialog';
import SavedSubtitles from '@/components/SavedSubtitles';

const HIGHLIGHT_DURATION = 4000; // milliseconds

type NumberSettingKey = 'maxConcurrentDownloads' | 'maxDownloadKbps' | 'maxUploadKbps' | 'maxConnections';

const numberFields: {
    key: NumberSettingKey;
    label: string;
    description: string;
    min: number;
    max?: number;
    step: number;
    unit?: string;
    zeroLabel?: string;
}[] = [
    {
        key: 'maxConcurrentDownloads',
        label: 'Active downloads',
        description: 'How many torrents can download at once. Extra ones wait in a queue.',
        min: 1,
        max: 10,
        step: 1,
    },
    {
        key: 'maxDownloadKbps',
        label: 'Max download',
        description: 'Download speed limit. Set to 0 for unlimited.',
        min: 0,
        step: 100,
        unit: 'KB/s',
        zeroLabel: 'Unlimited',
    },
    {
        key: 'maxUploadKbps',
        label: 'Max upload',
        description: 'Upload speed limit. Set to 0 for unlimited.',
        min: 0,
        step: 100,
        unit: 'KB/s',
        zeroLabel: 'Unlimited',
    },
    {
        key: 'maxConnections',
        label: 'Max connections',
        description: 'Maximum number of peers to connect to per torrent.',
        min: 1,
        max: 500,
        step: 5,
    },
];

const SettingsPage = () => {
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const settings = useAppSelector(selectSettings);
    const [formValues, setFormValues] = useState<Settings>(DEFAULT_SETTINGS);

    const [diskSpace, setDiskSpace] = useState<DiskSpaceInfo | null>(null);
    const [isLoadingDiskInfo, setIsLoadingDiskInfo] = useState<boolean>(false);

    const usedBytes = diskSpace ? diskSpace.size - diskSpace.free : 0;
    const usagePercent = diskSpace ? (usedBytes / diskSpace.size) * 100 : 0;
    const freePercent = diskSpace ? (diskSpace.free / diskSpace.size) * 100 : 0;
    const freeSpaceGB = diskSpace ? diskSpace.free / ONE_GB : 0;

    const hasEnoughSpace = diskSpace ? (freePercent >= FREE_PERCENTAGE_REQUIRED || freeSpaceGB >= FREE_GB_REQUIRED) : false;
    const shouldShowLowSpaceWarning = diskSpace ? (freePercent < FREE_PERCENTAGE_REQUIRED && freeSpaceGB < FREE_GB_REQUIRED) : false;

    const subtitlesFolderPath = formValues.subtitlesFolderPath || getDefaultSubtitlesPath(formValues.downloadsFolderPath);

    const highlightRequested = useAppSelector(selectHighlightInstall);
    const [highlightInstall, setHighlightInstallLocal] = useState<boolean>(false);
    const updateButtonRef = useRef<HTMLDivElement>(null);

    // Coming from the nav bar update button: consume the request, bring "Install update" into view and pulse it
    useEffect(() => {
        if (!highlightRequested) return;

        dispatch(setHighlightInstall(false));
        setHighlightInstallLocal(true);
        updateButtonRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [highlightRequested, dispatch]);

    useEffect(() => {
        if (!highlightInstall) return;

        const timeout = setTimeout(() => setHighlightInstallLocal(false), HIGHLIGHT_DURATION);
        return () => clearTimeout(timeout);
    }, [highlightInstall]);


    // The settings as saved: the form has unsaved changes when it differs from them
    const savedValues = useMemo<Settings>(() => ({ ...DEFAULT_SETTINGS, ...settings }), [settings]);
    const isDirty = (Object.keys(savedValues) as (keyof Settings)[]).some((key) => formValues[key] !== savedValues[key]);

    // Set right before leaving on purpose (after saving, or Cancel): the new settings haven't
    // reached the store yet, so the form would still look unsaved
    const leavingRef = useRef(false);

    // Leaving with unsaved changes (Back, a nav bar link, anything else) asks first
    const blocker = useBlocker(({ currentLocation, nextLocation }) =>
        !leavingRef.current && isDirty && currentLocation.pathname !== nextLocation.pathname
    );

    const saveSettings = useCallback(() => {
        dispatch(setSettings(formValues));
        axios.post(`${API_URL}/client/limits`, {
            maxConcurrentDownloads: formValues.maxConcurrentDownloads,
            maxDownloadKbps: formValues.maxDownloadKbps,
            maxUploadKbps: formValues.maxUploadKbps,
            maxConnections: formValues.maxConnections,
        }).catch((error) => console.error(error));

        Object.entries(formValues).forEach(entry => {
            const [key, value] = entry;    
            window.electronAPI.saveSetting(key, value);
        });
    }, [formValues, dispatch]);

    // These two take effect as soon as they are switched: undo them when the changes are dropped
    const revertImmediateSettings = useCallback(() => {
        if (formValues.updateOnQuit !== savedValues.updateOnQuit) {
            window.electronAPI.updateAutoInstallSetting(savedValues.updateOnQuit);
        }
        if (formValues.clearOnExit !== savedValues.clearOnExit) {
            window.electronAPI.updateClearOnExitSetting(savedValues.clearOnExit);
        }
    }, [formValues, savedValues]);

    const handleSubmit = useCallback((ev: FormEvent<HTMLFormElement>) => {
        ev.preventDefault();

        saveSettings();
        leavingRef.current = true;
        navigate(-1);
    }, [saveSettings, navigate]);

    const handleCancel = () => {
        revertImmediateSettings();
        leavingRef.current = true;
        navigate(-1);
    };

    const handleLeaveAndSave = () => {
        if (blocker.state !== 'blocked') return;
        if (!formValues.downloadsFolderPath) {
            // Can't be saved without a download path: stay to pick one
            blocker.reset();
            return;
        }
        saveSettings();
        leavingRef.current = true;
        blocker.proceed();
    };

    const handleLeaveAndDiscard = () => {
        if (blocker.state !== 'blocked') return;
        revertImmediateSettings();
        leavingRef.current = true;
        blocker.proceed();
    };

    const handleStay = useCallback(() => {
        if (blocker.state === 'blocked') blocker.reset();
    }, [blocker]);

    const handleDirectoryChange = async () => {
        try {
          const directoryPath = await window.electronAPI.openDirectoryDialog();

          if (directoryPath) {
            setFormValues(values => ({
                ...values,
                downloadsFolderPath: directoryPath,
            }));
          }
        } catch (err) {
          console.error("❌ React: failed to get directory", err);
        }
    }

    const handleSubtitlesDirectoryChange = async () => {
        try {
            const directoryPath = await window.electronAPI.openSubtitlesDirectoryDialog();

            if (directoryPath) {
                setFormValues(values => ({
                    ...values,
                    subtitlesFolderPath: directoryPath,
                }));
            }
        } catch (err) {
            console.error("❌ React: failed to get subtitles directory", err);
        }
    }

    const handleAutoUpdateChange =(ev: ChangeEvent<HTMLInputElement>) => {
        window.electronAPI.updateAutoInstallSetting(ev.target.checked);
        
        setFormValues(formValues => ({
            ...formValues,
            updateOnQuit: ev.target.checked,
        }));
    }
    
    const handleClearOnExitChange = (ev: ChangeEvent<HTMLInputElement>) => {
        window.electronAPI.updateClearOnExitSetting(ev.target.checked);
        
        setFormValues(formValues => ({
            ...formValues,
            clearOnExit: ev.target.checked,
        }));
    }

    useEffect(() => {
        setFormValues({
            ...DEFAULT_SETTINGS,
            ...settings,
        });
    }, [settings]);

    useEffect(() => {
        dispatch(fetchUserSettings());
    }, [dispatch]);

    useEffect(() => {
        const getDiskSpace = async () => {
            setIsLoadingDiskInfo(true);

            try {
                const diskInfo = await window.electronAPI.checkDiskSpace();
                setDiskSpace(diskInfo as DiskSpaceInfo);
            } catch (err) {
                console.error('Failed to get disk space', err);
            } finally {
                setIsLoadingDiskInfo(false);
            }
        }

        getDiskSpace();
    }, [formValues.downloadsFolderPath]);

  return (
    <Page>
        <Container id='settingsPage'>
            <PageTitle className='items-center'>
                <BackButton cb={() => navigate(-1)} />
                <span className='grow -mt-1'>Settings</span>

                <div ref={updateButtonRef} className='self-end'>
                    <CheckForUpdatesButton
                        withText
                        highlighted={highlightInstall}
                        className='min-w-[200px] text-sm justify-center font-normal py-1'
                    />
                </div>
            </PageTitle>
            
            <PageDescription>Customize your preferences to get the best experience with the app.</PageDescription>
            
            <div className='relative flex flex-col w-full gap-3 grow'>
                <form className='text-white flex flex-col gap-5 h-full border border-stone-700 p-2' onSubmit={handleSubmit}>
                    <div className='flex w-full gap-2 flex-col'>
                        <p className='w-full flex justify-between'>
                            <span className='flex gap-2 items-center'>Download path</span>
                            
                            <Button onClick={handleDirectoryChange} className='text-blue-300 hover:text-blue-400 text-sm bg-stone-800'>
                                Choose download path
                            </Button>
                        </p>

                        <OptionDescription>Select the folder where downloaded content will be saved.</OptionDescription>

                        <div className='flex w-full gap-3 items-center'>
                            {formValues.downloadsFolderPath && (
                                <>
                                    <span title={formValues.downloadsFolderPath} className='text-sm py-1 grow rounded-sm font-light italic px-2 outline-none border-slate-400 max-w-full bg-stone-800 truncate' onClick={handleDirectoryChange}>
                                        {formValues.downloadsFolderPath}
                                    </span>
                            
                                    <Button
                                        title='Open folder'
                                        disabled={!formValues.downloadsFolderPath}
                                        onClick={() => window.electronAPI.openFolder(formValues.downloadsFolderPath)}
                                        className='p-1.5 text-stone-100 text-lg hover:bg-stone-600'
                                    >
                                        <MdOpenInNew />
                                    </Button>
                                </>
                            )}

                        </div>

                        <div className='flex w-full gap-2'>
                            <PiDownload className='text-xl text-white' />

                            <div className='flex flex-col gap-1 w-2/4'>
                                {isLoadingDiskInfo ? (
                                    <p className='text-[12px] text-stone-400 flex items-center gap-2'>
                                        <LoadingIcon size={15} />
                                        <span>Loading disk information...</span>
                                    </p>
                                ) : (
                                    <p className='text-[12px] text-stone-400'>
                                        {diskSpace ? `${formatBytes(diskSpace.free)} free of ${formatBytes(diskSpace.size)} (${freePercent.toFixed(1)}% free)` : 'Could not retrieve disk information'}
                                    </p>
                                )}

                                <div className='w-full h-1 overflow-hidden bg-gray-700'>
                                    <div
                                        className={twMerge(`
                                            h-full
                                            transition-[width]
                                            duration-200
                                            ${isLoadingDiskInfo ? 'opacity-40' : ''}
                                            ${hasEnoughSpace ? 'bg-blue-500' : 'bg-amber-400'}
                                        `)}
                                        style={{
                                            width: `${usagePercent}%`,
                                            willChange: 'width',
                                        }}
                                    />
                                </div>
                            </div>
                        </div>

                        {shouldShowLowSpaceWarning && (
                            <p className='bg-amber-200 text-amber-600 font-medium text-sm rounded-sm px-2 py-1 w-full flex gap-2 items-start'>
                                <IoWarningOutline className='text-xl' />
                                Low disk space: Less than {FREE_PERCENTAGE_REQUIRED}% and under {FREE_GB_REQUIRED}GB free. Please free up space to ensure downloads complete successfully.
                            </p>
                        )}
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <p className='w-full flex justify-between'>
                            <span className='flex gap-2 items-center'>Subtitles path</span>

                            <span className='flex gap-2'>
                                {formValues.subtitlesFolderPath && (
                                    <Button
                                        onClick={() => setFormValues(values => ({ ...values, subtitlesFolderPath: '' }))}
                                        className='text-stone-300 hover:text-white text-sm bg-stone-800 hover:bg-stone-700'
                                    >
                                        Reset to default
                                    </Button>
                                )}
                                <Button onClick={handleSubtitlesDirectoryChange} className='text-blue-300 hover:text-blue-400 text-sm bg-stone-800'>
                                    Choose subtitles path
                                </Button>
                            </span>
                        </p>

                        <OptionDescription>
                            Select the folder where downloaded subtitles will be saved. By default they are saved in a "subtitles" folder inside the download path.
                        </OptionDescription>

                        {subtitlesFolderPath && (
                            <div className='flex w-full gap-3 items-center'>
                                <span
                                    title={subtitlesFolderPath}
                                    className='text-sm py-1 grow rounded-sm font-light italic px-2 outline-none max-w-full bg-stone-800 truncate cursor-pointer'
                                    onClick={handleSubtitlesDirectoryChange}
                                >
                                    {subtitlesFolderPath}
                                    {!formValues.subtitlesFolderPath && <span className='not-italic text-stone-500'> (default)</span>}
                                </span>

                                <Button
                                    title='Open folder'
                                    onClick={() => window.electronAPI.openFolder(subtitlesFolderPath)}
                                    className='p-1.5 text-stone-100 text-lg hover:bg-stone-600'
                                >
                                    <MdOpenInNew />
                                </Button>
                            </div>
                        )}
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <SavedSubtitles folderPath={subtitlesFolderPath} />
                        <OptionDescription>Delete subtitles that are wrong or out of sync: picking that language again downloads new ones.</OptionDescription>
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span className='flex gap-2 items-center'>Clear downloads on exit</span>

                            <div className='flex items-center grow justify-end gap-2'>
                                <span>{formValues.clearOnExit ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input
                                        id="clearOnExit"
                                        type="checkbox"
                                        checked={formValues.clearOnExit}
                                        onChange={handleClearOnExitChange}
                                        className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer transition-colors duration-300"
                                    />
                                    <label
                                        htmlFor="clearOnExit"
                                        className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 shadow-sm transition-transform duration-300 peer-checked:translate-x-6 peer-checked:border-green-600 cursor-pointer"
                                    />
                                </div>
                            </div>
                        </div>

                        <OptionDescription>Clear downloads folder when exiting the app.</OptionDescription>
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span className='flex gap-2 items-center'>Load on scroll</span>

                            <div className='flex items-center grow justify-end gap-2'>
                                <span>{formValues.loadOnScroll ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input
                                        id="loadOnScroll"
                                        type="checkbox"
                                        checked={formValues.loadOnScroll}
                                        onChange={() => setFormValues(values => ({
                                            ...values,
                                            loadOnScroll: !values.loadOnScroll
                                        }))}
                                        className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer transition-colors duration-300"
                                    />
                                    <label
                                        htmlFor="loadOnScroll"
                                        className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 shadow-sm transition-transform duration-300 peer-checked:translate-x-6 peer-checked:border-green-600 cursor-pointer"
                                    />
                                </div>
                            </div>
                        </div>

                        <OptionDescription>Automatically load more movies as you scroll down.</OptionDescription>
                    </div>
                    
                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span className='flex gap-2 items-center'>Auto-update on quit</span>

                            <div className='flex items-center grow justify-end gap-2'>
                                <span>{formValues.updateOnQuit ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input
                                        id="updateOnQuit"
                                        type="checkbox"
                                        checked={formValues.updateOnQuit}
                                        onChange={handleAutoUpdateChange}
                                        className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer transition-colors duration-300"
                                    />
                                    <label
                                        htmlFor="updateOnQuit"
                                        className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 shadow-sm transition-transform duration-300 peer-checked:translate-x-6 peer-checked:border-green-600 cursor-pointer"
                                    />
                                </div>
                            </div>
                        </div>

                        <OptionDescription>Automatically install new updates when quitting the app.</OptionDescription>
                    </div>

                    <div className='flex w-full flex-col border border-stone-700 rounded-sm divide-y divide-stone-700'>
                        {numberFields.map(({ key, label, description, min, max, step, unit, zeroLabel }) => (
                            <div key={key} className='flex w-full gap-4 items-center justify-between px-3 py-2.5'>
                                <div className='flex flex-col gap-0.5 min-w-0'>
                                    <label htmlFor={key}>{label}</label>
                                    <OptionDescription>{description}</OptionDescription>
                                </div>

                                <NumberInput
                                    id={key}
                                    value={formValues[key]}
                                    min={min}
                                    max={max}
                                    step={step}
                                    unit={unit}
                                    zeroLabel={zeroLabel}
                                    onChange={(value) => setFormValues((values) => ({ ...values, [key]: value }))}
                                />
                            </div>
                        ))}
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span>Hardware acceleration</span>
                            <div className='flex items-center gap-2'>
                                <span>{formValues.hardwareAcceleration ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input
                                        id="hardwareAcceleration"
                                        type="checkbox"
                                        checked={formValues.hardwareAcceleration}
                                        onChange={() => setFormValues((values) => ({
                                            ...values,
                                            hardwareAcceleration: !values.hardwareAcceleration,
                                        }))}
                                        className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer"
                                    />
                                    <label htmlFor="hardwareAcceleration" className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 transition-transform duration-300 peer-checked:translate-x-6 cursor-pointer" />
                                </div>
                            </div>
                        </div>
                        <OptionDescription>Turn this off if video stutters. Restart Strimz after saving for it to take effect.</OptionDescription>
                        <Button type='button' onClick={() => window.electronAPI.restartApp()} className='w-fit bg-stone-800 text-sm'>Restart now</Button>
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span>Reopen last title</span>
                            <div className='flex items-center gap-2'>
                                <span>{formValues.reopenLastTitle ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input id="reopenLastTitle" type="checkbox" checked={formValues.reopenLastTitle} onChange={() => setFormValues((values) => ({ ...values, reopenLastTitle: !values.reopenLastTitle }))} className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer" />
                                    <label htmlFor="reopenLastTitle" className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 transition-transform duration-300 peer-checked:translate-x-6 cursor-pointer" />
                                </div>
                            </div>
                        </div>
                        <OptionDescription>Jump back to the title you were watching the next time Strimz starts.</OptionDescription>
                    </div>

                    <div className='flex w-full gap-2 flex-col'>
                        <div className='w-full flex gap-4 items-center justify-between'>
                            <span>Play while you wait</span>
                            <div className='flex items-center gap-2'>
                                <span>{formValues.popcornGame ? 'On' : 'Off'}</span>
                                <div className="relative inline-block w-11 h-5">
                                    <input id="popcornGame" type="checkbox" checked={formValues.popcornGame} onChange={() => setFormValues((values) => ({ ...values, popcornGame: !values.popcornGame }))} className="peer appearance-none w-11 h-5 bg-gray-100 rounded-full checked:bg-green-600 cursor-pointer" />
                                    <label htmlFor="popcornGame" className="absolute top-0 left-0 w-5 h-5 bg-white rounded-full border border-slate-300 transition-transform duration-300 peer-checked:translate-x-6 cursor-pointer" />
                                </div>
                            </div>
                        </div>
                        <OptionDescription>Offer Popcorn Catch, a small game, when a movie takes a while to load or a download is slow.</OptionDescription>
                    </div>

                    <div className='grow' />

                    {/* Always in view at the bottom of the screen while the form scrolls under it */}
                    <div className="sticky bottom-0 z-10 -mx-2 -mb-2 p-4 bg-stone-800 border-t border-stone-700 shadow-[0_-6px_12px_rgba(0,0,0,0.35)] flex gap-2 items-center justify-center flex-wrap md:flex-nowrap">
                        {/* Unsaved changes show on the Save button itself: blue, with a dot */}
                        <Button
                            type='submit'
                            disabled={!formValues.downloadsFolderPath}
                            title={isDirty ? 'You have unsaved changes' : ''}
                            className={twMerge(
                                'relative gap-2 text-white w-full bg-slate-600 hover:bg-slate-500',
                                isDirty && 'bg-blue-600 hover:bg-blue-500'
                            )}
                        >
                            {isDirty && <span aria-hidden className='size-2 shrink-0 rounded-full bg-amber-300' />}
                            Save changes
                            {isDirty && <span className='sr-only'> (unsaved changes)</span>}
                        </Button>
                        <CloseButton
                            text='Cancel'
                            onClose={handleCancel}
                            className='relative md:flex text-stone-300 w-full text-base py-1 top-0 border-none hover:bg-stone-600 right-0'
                        >
                            Cancel
                        </CloseButton>
                    </div>
                </form>
            </div>

            <Footer />
        </Container>

        <ConfirmDialog
            isOpen={blocker.state === 'blocked'}
            title='Save your changes?'
            message='You changed some settings without saving them. Save them before leaving, or discard them?'
            cancelLabel='Stay'
            secondaryLabel='Discard'
            onSecondary={handleLeaveAndDiscard}
            confirmLabel='Save'
            onConfirm={handleLeaveAndSave}
            onCancel={handleStay}
        />
    </Page>
  )
}

export default SettingsPage;
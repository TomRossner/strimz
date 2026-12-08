import { useAppSelector } from '@/store/hooks';
import { selectSubtitleLang, selectSubtitlesSize, selectIsSubtitlesEnabled, selectVttSubtitlesContent } from '@/store/movies/movies.selectors';
import { getPlayerPrefs, subscribePlayerPrefs } from '@/services/playerPrefs';
import { getSubtitleMetadata } from '@/utils/detectLanguage';
import { detectTextDirection, parseVTTToCues, subtitleTextToHTML } from '@/utils/subtitles';
import { Cue } from '@/utils/types';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import '../../styles/subtitles.css';
import { PictureRect } from './usePictureRect';

/** The controls bar's height: shown, it covers the picture's bottom, and the subtitles rise above it */
const CONTROLS_CLEARANCE = 96;

interface SubtitlesProps {
    parsedSubtitles: Cue[];
    setParsedSubtitles: (cueArr: Cue[]) => void;
    currentSubtitle: string;
    setCurrentSubtitle: (str: string) => void;
    /** The movie's picture on the stage: the subtitles sit at its bottom edge */
    picture: PictureRect | null;
    controlsVisible: boolean;
}

const Subtitles = React.memo(({
    setParsedSubtitles,
    currentSubtitle,
    setCurrentSubtitle,
    picture,
    controlsVisible,
}: SubtitlesProps) => {
    const subtitleLang = useAppSelector(selectSubtitleLang);
    const { lang } = useMemo(() => getSubtitleMetadata(subtitleLang as string), [subtitleLang]);
    const hasSubtitles = useAppSelector(selectIsSubtitlesEnabled);

    const subtitlesContainerRef = useRef<HTMLDivElement | null>(null);
    // Direction of the loaded file, derived from its text (see detectTextDirection)
    const [direction, setDirection] = useState<'rtl' | 'ltr'>('ltr');

    const subtitlesSize = useAppSelector(selectSubtitlesSize);
    const appearance = useSyncExternalStore(subscribePlayerPrefs, getPlayerPrefs);

    const vttSubtitlesContent = useAppSelector(selectVttSubtitlesContent);

    useEffect(() => {
        const loadSubtitle = async () => {
            try {
                if (vttSubtitlesContent) {
                    const parsed = parseVTTToCues(vttSubtitlesContent as string);
                    setDirection(detectTextDirection(parsed, lang));
                    setParsedSubtitles(parsed);
                } else {
                    console.log("Non-SRT subtitles not yet handled for custom rendering");
                    setParsedSubtitles([]);
                    setCurrentSubtitle('');
                }
            } catch (error) {
                console.error("Error loading subtitle:", error);
                setCurrentSubtitle('Error loading subtitles.');
                setParsedSubtitles([]);
            }
        }

        loadSubtitle();

        return () => {
            setParsedSubtitles([]);
            setCurrentSubtitle('');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vttSubtitlesContent, lang]);

    // Anchored to the picture, wherever the window and the movie's shape put it: the last line sits
    // a little above the picture's bottom edge (lines above it grow upwards), never on the black
    // around it, and clear of the controls while they show.
    const styleValues = useMemo(() => {
        const pictureHeight = picture?.height || 720;
        const margin = Math.max(8, pictureHeight * 0.04);
        const bottom = picture
            ? Math.max(picture.bottomGap + margin, controlsVisible ? CONTROLS_CLEARANCE : 0)
            : Math.max(margin, controlsVisible ? CONTROLS_CLEARANCE : 0);

        return {
            direction,
            bottom: `${Math.round(bottom)}px`,
            left: picture ? `${picture.left}px` : '0',
            width: picture ? `${picture.width}px` : '100%',
            fontSize: `${subtitlesSize}px`,
            maxHeight: `${pictureHeight * 0.4}px`,
        };
    }, [direction, subtitlesSize, picture, controlsVisible]);

    // Memoize complete style object to avoid recreating it
    const subtitleStyle = useMemo(() => ({
        direction: styleValues.direction,
        unicodeBidi: 'isolate' as const,
        textShadow: '2px 2px 3px rgba(0, 0, 0, 1)',
        whiteSpace: 'pre-line' as const,
        color: appearance.subtitleColor,
        // Not a background on this full-width container (that drew a band across the whole
        // video): each line's box reads it through this variable (styles/subtitles.css).
        '--subtitle-bg': appearance.subtitleBackground,
        fontFamily: appearance.subtitleFont,
        fontSize: styleValues.fontSize,
        maxHeight: styleValues.maxHeight,
        overflow: 'hidden' as const,
        display: 'flex' as const,
        flexDirection: 'column' as const,
        alignItems: 'center' as const,
        justifyContent: 'flex-end' as const,
        position: 'absolute' as const,
        userSelect: 'none' as const,
        width: styleValues.width,
        left: styleValues.left,
        bottom: styleValues.bottom,
        transition: 'bottom 200ms ease-out',
        textAlign: 'center' as const,
        pointerEvents: 'none' as const,
    }) as React.CSSProperties, [styleValues, appearance.subtitleColor, appearance.subtitleBackground, appearance.subtitleFont]);

    const subtitleHTML = useMemo(() => subtitleTextToHTML(currentSubtitle, direction), [currentSubtitle, direction]);

    // Update subtitle text directly via ref to avoid React re-renders and flickering.
    // hasSubtitles is a dependency because toggling subtitles back on mounts a new, empty element.
    useEffect(() => {
        const element = subtitlesContainerRef.current;
        if (!element) return;
        element.innerHTML = subtitleHTML;
    }, [subtitleHTML, hasSubtitles]);

    return hasSubtitles ? (
                <div
                    ref={subtitlesContainerRef}
                    dir={direction}
                    className="text-center text-white px-4 z-10"
                    style={subtitleStyle}
                />
    ) : null
}, (prevProps, nextProps) => {
    // Custom comparison to prevent unnecessary re-renders
    // Only re-render if these specific props change
    // Note: setParsedSubtitles and setCurrentSubtitle are stable functions, so we don't compare them
    return (
        prevProps.currentSubtitle === nextProps.currentSubtitle &&
        prevProps.picture === nextProps.picture &&
        prevProps.controlsVisible === nextProps.controlsVisible &&
        prevProps.parsedSubtitles.length === nextProps.parsedSubtitles.length
    );
});

Subtitles.displayName = 'Subtitles';

export default Subtitles;
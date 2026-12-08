import { RefObject, useEffect, useState } from 'react';

/** Where the movie's picture is drawn, in the stage's pixels (the stage is the player's positioned box) */
export type PictureRect = {
    left: number;
    top: number;
    width: number;
    height: number;
    /** From the picture's bottom edge to the stage's bottom edge */
    bottomGap: number;
};

type Bars = { top: number; bottom: number };

// A small, tall sample: precise on rows, which is all the bars need
const SAMPLE_WIDTH = 48;
const SAMPLE_HEIGHT = 240;
/** Brightest a pixel of a black bar gets (compression noise lifts it off 0) */
const BAR_MAX_LUMA = 28;
/** Bars thicker than this are a dark scene, not bars */
const MAX_BAR_SHARE = 0.25;
/** Only reasonably lit frames count: credits on black would look like huge bars */
const MIN_MIDDLE_LUMA = 35;
/** Lit frames needed before the bars are trusted */
const MIN_SAMPLES = 3;
const FAST_SAMPLE_MS = 1500;
const SLOW_SAMPLE_MS = 20000;
const FAST_SAMPLES = 12;

const NO_BARS: Bars = { top: 0, bottom: 0 };

/**
 * Black bars inside the video itself (some files keep the cinema letterbox in the picture).
 * A row is a bar when it is black in every lit frame sampled: across samples the bars only ever
 * shrink, so one dark frame can't make them grow.
 */
const useBakedInBars = (videoRef: RefObject<HTMLVideoElement | null>, src: string | null | undefined): Bars => {
    const [bars, setBars] = useState<Bars>(NO_BARS);

    useEffect(() => {
        setBars(NO_BARS);
        const video = videoRef.current;
        if (!video) return;

        const canvas = document.createElement('canvas');
        canvas.width = SAMPLE_WIDTH;
        canvas.height = SAMPLE_HEIGHT;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return;

        let samples = 0;
        let attempts = 0;
        let top = MAX_BAR_SHARE;
        let bottom = MAX_BAR_SHARE;
        let timer: ReturnType<typeof setTimeout>;
        let isStopped = false;

        const rowLuma = (data: Uint8ClampedArray, y: number) => {
            let max = 0;
            let sum = 0;
            for (let x = 0; x < SAMPLE_WIDTH; x++) {
                const i = (y * SAMPLE_WIDTH + x) * 4;
                const luma = (data[i] * 2 + data[i + 1] * 5 + data[i + 2]) / 8;
                if (luma > max) max = luma;
                sum += luma;
            }
            return { max, mean: sum / SAMPLE_WIDTH };
        };

        const sample = () => {
            if (video.paused || video.readyState < 2 || !video.videoWidth) return;
            context.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
            // Throws when the video isn't readable from a canvas: no bars are found then
            const { data } = context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);

            if (rowLuma(data, SAMPLE_HEIGHT / 2).mean < MIN_MIDDLE_LUMA) return;

            const limit = Math.floor(SAMPLE_HEIGHT * MAX_BAR_SHARE);
            let topRows = 0;
            while (topRows < limit && rowLuma(data, topRows).max <= BAR_MAX_LUMA) topRows++;
            let bottomRows = 0;
            while (bottomRows < limit && rowLuma(data, SAMPLE_HEIGHT - 1 - bottomRows).max <= BAR_MAX_LUMA) bottomRows++;

            samples++;
            top = Math.min(top, topRows / SAMPLE_HEIGHT);
            bottom = Math.min(bottom, bottomRows / SAMPLE_HEIGHT);
            if (samples >= MIN_SAMPLES) {
                setBars((previous) => (previous.top === top && previous.bottom === bottom ? previous : { top, bottom }));
            }
        };

        const schedule = () => {
            if (isStopped) return;
            timer = setTimeout(() => {
                try {
                    sample();
                } catch {
                    isStopped = true;
                    return;
                }
                attempts++;
                schedule();
            }, attempts < FAST_SAMPLES || samples < MIN_SAMPLES ? FAST_SAMPLE_MS : SLOW_SAMPLE_MS);
        };
        schedule();

        return () => {
            isStopped = true;
            clearTimeout(timer);
        };
    }, [videoRef, src]);

    return bars;
};

const sameRect = (a: PictureRect | null, b: PictureRect) =>
    !!a && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.bottomGap === b.bottomGap;

/**
 * The rectangle the movie's picture fills on the stage: the <video> element letterboxes it to
 * keep its shape (bars beside or above and below it), and the file can carry black bars of its
 * own. Follows resizes, fullscreen and a change of video. Null until the video's size is known.
 */
export const usePictureRect = (
    videoRef: RefObject<HTMLVideoElement | null>,
    stageRef: RefObject<HTMLElement | null>,
    src: string | null | undefined,
    isReady: boolean,
): PictureRect | null => {
    const [rect, setRect] = useState<PictureRect | null>(null);
    const bars = useBakedInBars(videoRef, src);

    useEffect(() => {
        if (!isReady) return;
        const video = videoRef.current;
        const stage = stageRef.current;
        if (!video || !stage) return;

        const measure = () => {
            if (!video.videoWidth || !video.videoHeight) return;
            const stageBox = stage.getBoundingClientRect();
            const videoBox = video.getBoundingClientRect();
            if (!videoBox.width || !videoBox.height) return;

            // object-fit: contain, centered
            const scale = Math.min(videoBox.width / video.videoWidth, videoBox.height / video.videoHeight);
            const width = video.videoWidth * scale;
            const fullHeight = video.videoHeight * scale;
            const left = videoBox.left - stageBox.left + (videoBox.width - width) / 2;
            const fullTop = videoBox.top - stageBox.top + (videoBox.height - fullHeight) / 2;

            // Only what shows: the stage clips whatever overflows it
            const top = Math.max(0, fullTop + fullHeight * bars.top);
            const bottom = Math.min(stageBox.height, fullTop + fullHeight * (1 - bars.bottom));

            const next: PictureRect = {
                left: Math.round(left),
                top: Math.round(top),
                width: Math.round(width),
                height: Math.round(Math.max(0, bottom - top)),
                bottomGap: Math.round(Math.max(0, stageBox.height - bottom)),
            };
            setRect((previous) => (sameRect(previous, next) ? previous : next));
        };

        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(video);
        observer.observe(stage);
        video.addEventListener('loadedmetadata', measure);
        video.addEventListener('resize', measure);
        window.addEventListener('resize', measure);
        document.addEventListener('fullscreenchange', measure);

        return () => {
            observer.disconnect();
            video.removeEventListener('loadedmetadata', measure);
            video.removeEventListener('resize', measure);
            window.removeEventListener('resize', measure);
            document.removeEventListener('fullscreenchange', measure);
        };
    }, [videoRef, stageRef, isReady, bars]);

    return rect;
};

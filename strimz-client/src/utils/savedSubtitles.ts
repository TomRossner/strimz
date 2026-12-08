export type SubtitleFile = { name: string; path: string; size: number; modified: number };

export type ParsedSubtitleFile = SubtitleFile & {
    imdbCode?: string;
    /** From the file name: dots for spaces, accents and punctuation lost ("Le.p.re.No.l...") */
    nameTitle: string;
    year?: number;
    lang?: string;
};

const SUBTITLE_EXTENSION = /\.(srt|vtt|ass|ssa|sub)$/i;

// The names the app gives downloaded subtitles: "tt0325980-Pirates.of.the.Caribbean-2003-[heb].srt",
// with the OpenSubtitles file ID at the end sometimes ("...-[fre]-11612445.srt")
const SAVED_NAME = /^(tt\d+)-(.+)-((?:19|20)\d{2}|unknown)-\[([a-z]{2,3})\](?:-\d+)?$/i;

/** What a saved subtitle file's name says: the movie's IMDb code, title, year and the language */
export const parseSubtitleFile = (file: SubtitleFile): ParsedSubtitleFile => {
    const base = file.name.replace(SUBTITLE_EXTENSION, '');
    const match = base.match(SAVED_NAME);
    if (!match) return { ...file, nameTitle: base };
    const year = Number(match[3]);
    return {
        ...file,
        imdbCode: match[1],
        nameTitle: match[2].replace(/\.+/g, ' ').trim(),
        year: Number.isFinite(year) ? year : undefined,
        lang: match[4].toLowerCase(),
    };
};

/** The languages saved for each movie in a subtitles folder, by IMDb code */
export const savedLanguagesByMovie = (files: SubtitleFile[]) => {
    const byMovie = new Map<string, string[]>();
    files.map(parseSubtitleFile).forEach((file) => {
        if (!file.imdbCode || !file.lang) return;
        const langs = byMovie.get(file.imdbCode) ?? [];
        if (!langs.includes(file.lang)) langs.push(file.lang);
        byMovie.set(file.imdbCode, langs);
    });
    return byMovie;
};

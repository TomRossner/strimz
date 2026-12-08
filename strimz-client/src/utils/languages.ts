/** A subtitle language's name from its code ("heb" is Hebrew), or the code in capitals */
export const subtitleLanguageName = (code?: string | null) => {
    if (!code) return 'Unknown language';
    const entry = COMMON_LANGUAGES.find((language) => language.startsWith(`${code.toLowerCase()}-`));
    return entry ? entry.split('-').slice(1).join('-') : code.toUpperCase();
};

export const COMMON_LANGUAGES = [
    'eng-English',
    'fre-French',
    'spa-Spanish',
    'ger-German',
    'ita-Italian',
    'rus-Russian',
    'jpn-Japanese',
    'ara-Arabic',
    'heb-Hebrew',
    'hin-Hindi',
].sort();
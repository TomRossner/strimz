/** The app's releases on GitHub: where the changelog comes from */
const RELEASES_URL = 'https://api.github.com/repos/TomRossner/strimz/releases?per_page=50';

export type Release = {
    /** "1.4.47", without the tag's v */
    version: string;
    name: string;
    /** The release notes, in Markdown */
    notes: string;
    publishedAt: string;
    url: string;
};

type GitHubRelease = {
    tag_name: string;
    name: string | null;
    body: string | null;
    published_at: string | null;
    html_url: string;
    draft: boolean;
    prerelease: boolean;
};

let cached: Promise<Release[]> | null = null;

/** Newest first. Fetched once per session: a failure isn't kept, so trying again asks again */
export const getReleases = (): Promise<Release[]> => {
    if (cached) return cached;
    cached = fetch(RELEASES_URL, { headers: { Accept: 'application/vnd.github+json' } })
        .then(async (response) => {
            if (response.status === 403 || response.status === 429) throw new Error('GitHub is limiting requests right now. Try again in a few minutes.');
            if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
            const releases = (await response.json()) as GitHubRelease[];
            return releases
                .filter((release) => !release.draft && !release.prerelease)
                .map((release) => ({
                    version: release.tag_name.replace(/^v/, ''),
                    name: release.name || release.tag_name,
                    notes: (release.body || '').replace(/\r\n/g, '\n'),
                    publishedAt: release.published_at || '',
                    url: release.html_url,
                }));
        });
    cached.catch(() => { cached = null; });
    return cached;
};

/** Compares "1.4.9" and "1.4.10" as versions: below 0 when a is older */
export const compareVersions = (a: string, b: string) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff) return diff;
    }
    return 0;
};

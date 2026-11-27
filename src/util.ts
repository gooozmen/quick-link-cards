export interface LinkLine {
	url: string;
	/** Link text from `[text](url)`, if it differs from the URL. */
	text?: string;
}

const BARE_URL = String.raw`https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*`;

/**
 * A source line that holds nothing but one link:
 *   https://…  |  <https://…>  |  [text](https://… "title")
 */
const LINK_LINE = new RegExp(
	String.raw`^\s*(?:` +
		String.raw`<(https?:\/\/[^\s>]+)>` +
		String.raw`|(https?:\/\/\S+)` +
		String.raw`|\[([^\[\]]*)\]\((?:<(https?:\/\/[^>]+)>|(` +
		BARE_URL +
		String.raw`))(?:\s+"[^"]*")?\)` +
		String.raw`)\s*$`,
	"i"
);

export function parseLinkLine(line: string): LinkLine | null {
	if (line.length > 4000 || line.indexOf("http") < 0) return null;
	const m = LINK_LINE.exec(line);
	if (!m) return null;
	const url = m[1] ?? m[2] ?? m[4] ?? m[5];
	if (!url) return null;
	const text = m[3]?.trim();
	return { url, text: text && text !== url ? text : undefined };
}

export function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

export function originOf(url: string): string | null {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

/** URL without scheme, `www.` and trailing slash, percent-decoded for reading. */
export function displayUrl(url: string): string {
	let s = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
	if (s.endsWith("/")) s = s.slice(0, -1);
	try {
		s = decodeURI(s);
	} catch {
		// keep the encoded form
	}
	return s;
}

export function safeDecodeURI(s: string): string {
	try {
		return decodeURI(s);
	} catch {
		return s;
	}
}

/** `https://a.com/x/` and `https://a.com/x` are the same page – share one cache entry. */
export function stripTrailingSlash(url: string): string {
	try {
		const u = new URL(url);
		if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
		return u.href;
	} catch {
		return url;
	}
}

export function withoutQuery(url: string): string {
	try {
		const u = new URL(url);
		u.search = "";
		u.hash = "";
		return u.href;
	} catch {
		return url;
	}
}

export function isYouTubeUrl(url: string): boolean {
	const h = hostOf(url);
	return h === "youtube.com" || h === "youtu.be" || h === "m.youtube.com" || h === "music.youtube.com";
}

export function youTubeId(url: string): string | null {
	const m = /(?:youtube\.com\/(?:shorts\/|watch\?(?:.*&)?v=|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i.exec(url);
	return m ? m[1] : null;
}

export function isInstagramUrl(url: string): boolean {
	const h = hostOf(url);
	return h === "instagram.com" || h === "instagr.am";
}

export function isThreadsUrl(url: string): boolean {
	const h = hostOf(url);
	return h === "threads.net" || h === "threads.com";
}

/** Threads and Instagram share the same oEmbed + fallback logic. */
export function isMetaUrl(url: string): boolean {
	return isThreadsUrl(url) || isInstagramUrl(url);
}

/** Cache key: Meta URLs without query (oEmbed rejects unknown params), all without trailing slash. */
export function cacheKeyOf(url: string): string {
	return stripTrailingSlash(isMetaUrl(url) ? withoutQuery(url) : url);
}

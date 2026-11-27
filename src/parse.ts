export interface LinkLine {
	url: string;
	/** Link text from `[text](url)`, if it differs from the URL. */
	text?: string;
}

const BARE_URL = String.raw`https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*`;

/**
 * A line that holds nothing but one link:
 *   <https://…>  |  https://…  |  [text](https://… "title")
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
	if (line.length > 4000) return null;
	const m = LINK_LINE.exec(line);
	if (!m) return null;
	const url = m[1] ?? m[2] ?? m[4] ?? m[5];
	if (!url) return null;
	const text = m[3]?.trim();
	return { url, text: text && text !== url ? text : undefined };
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

export function originOf(url: string): string | null {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

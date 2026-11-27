import { arrayBufferToBase64, requestUrl, RequestUrlResponse } from "obsidian";

export interface LinkMeta {
	title?: string;
	description?: string;
	image?: string;
	icon?: string;
	fetchedAt: number;
	error?: boolean;
}

const TIMEOUT_MS = 8000;
const MAX_ICON_BYTES = 150_000;
const MAX_REDIRECTS = 5;
// Many sites serve an empty page or block requests without a browser User-Agent.
const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error("timeout")), ms);
		p.then(
			(v) => {
				window.clearTimeout(timer);
				resolve(v);
			},
			(e) => {
				window.clearTimeout(timer);
				reject(e);
			}
		);
	});
}

/** Runs at most `max` tasks at once. */
export class Limiter {
	private active = 0;
	private queue: (() => void)[] = [];

	constructor(private readonly max: number) {}

	async run<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= this.max) await new Promise<void>((r) => this.queue.push(r));
		this.active++;
		try {
			return await task();
		} finally {
			this.active--;
			this.queue.shift()?.();
		}
	}
}

function header(res: RequestUrlResponse, name: string): string | undefined {
	return res.headers[name] ?? res.headers[name.toLowerCase()];
}

async function get(url: string, accept: string, hops = 0): Promise<RequestUrlResponse> {
	const res = await withTimeout(
		requestUrl({ url, method: "GET", headers: { "User-Agent": USER_AGENT, Accept: accept }, throw: false })
	);
	if (res.status >= 300 && res.status < 400 && hops < MAX_REDIRECTS) {
		const location = header(res, "Location");
		if (location) return get(new URL(location, url).href, accept, hops + 1);
	}
	return res;
}

function clean(s: string | null | undefined, max: number): string | undefined {
	if (!s) return undefined;
	const t = s.replace(/\s+/g, " ").trim();
	if (!t) return undefined;
	return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function resolveUrl(href: string | null | undefined, base: string): string | undefined {
	if (!href) return undefined;
	try {
		const u = new URL(href.trim(), base);
		return /^https?:$/.test(u.protocol) ? u.href : undefined;
	} catch {
		return undefined;
	}
}

function parseHtml(html: string, pageUrl: string): Omit<LinkMeta, "fetchedAt"> {
	// Only the <head> matters; skip parsing the body of large pages.
	const headEnd = html.search(/<\/head>/i);
	const source = headEnd > 0 ? html.slice(0, headEnd) + "</head><body></body>" : html.slice(0, 300_000);
	const doc = new DOMParser().parseFromString(source, "text/html");

	const meta = (...names: string[]): string | undefined => {
		for (const n of names) {
			const v = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.getAttribute("content");
			if (v && v.trim()) return v;
		}
		return undefined;
	};

	const base = resolveUrl(doc.querySelector("base[href]")?.getAttribute("href"), pageUrl) ?? pageUrl;
	const links = Array.from(doc.querySelectorAll("link[rel][href]"));
	const findRel = (test: (rel: string) => boolean) =>
		links.find((l) => test((l.getAttribute("rel") ?? "").toLowerCase()));
	const iconLink =
		findRel((r) => r.split(/\s+/).includes("icon")) ??
		findRel((r) => r.includes("shortcut")) ??
		findRel((r) => r.includes("apple-touch-icon"));

	return {
		title: clean(meta("og:title", "twitter:title") ?? doc.querySelector("title")?.textContent, 200),
		description: clean(meta("og:description", "twitter:description", "description"), 300),
		image: resolveUrl(meta("og:image", "og:image:url", "og:image:secure_url", "twitter:image"), base),
		icon: iconLink ? resolveUrl(iconLink.getAttribute("href"), base) : undefined,
	};
}

function isYouTube(url: string): boolean {
	return /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(url);
}

function youTubeId(url: string): string | null {
	const m = /(?:youtube\.com\/(?:shorts\/|watch\?(?:.*&)?v=|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i.exec(url);
	return m ? m[1] : null;
}

async function fetchMetaRaw(url: string): Promise<LinkMeta> {
	const fetchedAt = Date.now();
	try {
		if (isYouTube(url)) {
			const res = await get(
				`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
				"application/json"
			);
			if (res.status === 200) {
				const j = res.json as { title?: string; author_name?: string; thumbnail_url?: string };
				return {
					title: clean(j.title, 200),
					description: clean(j.author_name, 300),
					image: j.thumbnail_url,
					fetchedAt,
				};
			}
		}
		const res = await get(url, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5");
		const type = (header(res, "Content-Type") ?? "").toLowerCase();
		if (res.status >= 400) return { fetchedAt, error: true };
		if (type && !type.includes("html")) return { fetchedAt };
		return { ...parseHtml(res.text, url), fetchedAt };
	} catch {
		return { fetchedAt, error: true };
	}
}

export async function fetchMeta(url: string): Promise<LinkMeta> {
	let meta = await fetchMetaRaw(url);
	// YouTube (especially Shorts) often has no oEmbed/og:image – the thumbnail URL is predictable.
	const id = youTubeId(url);
	if (id && !meta.image) {
		meta = { ...meta, error: false, image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
		if (!meta.title || /^\s*-?\s*YouTube\s*$/i.test(meta.title)) meta.title = undefined;
	}
	return meta;
}

function imageMime(url: string, contentType: string): string | null {
	const t = contentType.toLowerCase().split(";")[0].trim();
	if (t.startsWith("image/")) return t;
	if (t.includes("html") || t.includes("json") || t.startsWith("text/")) return null;
	switch (url.split("?")[0].split(".").pop()?.toLowerCase()) {
		case "png":
			return "image/png";
		case "svg":
			return "image/svg+xml";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "gif":
			return "image/gif";
		case "webp":
			return "image/webp";
		default:
			return "image/x-icon";
	}
}

/** Downloads a small image (favicon) and returns it as a data: URL for offline caching. */
export async function fetchIcon(url: string): Promise<string | null> {
	try {
		const res = await get(url, "image/*,*/*;q=0.5");
		if (res.status !== 200) return null;
		const buf = res.arrayBuffer;
		if (!buf || buf.byteLength < 16 || buf.byteLength > MAX_ICON_BYTES) return null;
		const mime = imageMime(url, header(res, "Content-Type") ?? "");
		// An HTML error page starts with "<"; only SVG may legitimately do that.
		if (!mime || (new Uint8Array(buf, 0, 1)[0] === 60 && mime !== "image/svg+xml")) return null;
		return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
	} catch {
		return null;
	}
}

import { arrayBufferToBase64, requestUrl, RequestUrlResponse } from "obsidian";

/*
 * Metadata fetching. Several techniques here (User-Agent fallbacks, charset detection,
 * image fallbacks, Instagram/Threads oEmbed) are adapted from "Link Card Preview"
 * by Groundfic (MIT): https://github.com/groundfic/link-card-preview
 */

export interface LinkMeta {
	title?: string;
	description?: string;
	image?: string;
	icon?: string;
	fetchedAt: number;
	error?: boolean;
	/** Nothing useful was found (no image, no description, no title). Retried sooner. */
	poor?: boolean;
}

const TIMEOUT_MS = 10000;
const MAX_ICON_BYTES = 150_000;
const MAX_IMAGE_BYTES = 8_000_000;
const MAX_REDIRECTS = 5;
const MAX_HTML_CHARS = 1_500_000;

const DESKTOP_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
/** Many sites (and anti-bot services) serve full Open Graph tags only to link-preview bots. */
const FACEBOOK_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
const SLACK_UA = "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)";
const PAGE_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

function acceptLanguage(): string {
	const lang = (typeof navigator !== "undefined" && navigator.language) || "en";
	return `${lang},en;q=0.8`;
}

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

function header(res: RequestUrlResponse, name: string): string {
	const h = res.headers ?? {};
	const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
	return key ? h[key] : "";
}

/** GET with manual redirect following – on mobile `requestUrl` may return the bare 3xx. */
async function get(url: string, headers: Record<string, string>, hops = 0): Promise<RequestUrlResponse> {
	const res = await withTimeout(requestUrl({ url, method: "GET", headers, throw: false }));
	if (res.status >= 300 && res.status < 400 && hops < MAX_REDIRECTS) {
		const location = header(res, "location");
		if (location) return get(new URL(location, url).href, headers, hops + 1);
	}
	return res;
}

/** Decodes the body using the charset from the headers or the page's <meta>, e.g. windows-1251. */
function decodeBody(res: RequestUrlResponse): string {
	let buf: ArrayBuffer | undefined;
	try {
		buf = res.arrayBuffer;
	} catch {
		buf = undefined;
	}
	if (!buf) return res.text ?? "";

	let charset = /charset=([^;]+)/i.exec(header(res, "content-type"))?.[1]?.trim() ?? "";
	if (!charset) {
		try {
			const head = new TextDecoder("utf-8").decode(buf.slice(0, 4096)).toLowerCase();
			charset = (/<meta[^>]+charset=["']?([\w-]+)/.exec(head) ?? /charset\s*=\s*["']?([\w-]+)/.exec(head))?.[1] ?? "";
		} catch {
			// ignore
		}
	}
	charset = (charset || "utf-8").toLowerCase().replace(/^x-/, "").replace(/["']/g, "");
	const slice = buf.byteLength > MAX_HTML_CHARS ? buf.slice(0, MAX_HTML_CHARS) : buf;
	try {
		return new TextDecoder(charset).decode(slice);
	} catch {
		try {
			return new TextDecoder("utf-8").decode(slice);
		} catch {
			return res.text ?? "";
		}
	}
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

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

/** First image URL from JSON-LD blocks (`image`, `thumbnailUrl`, nested in `@graph`). */
function jsonLdImage(doc: Document): string | undefined {
	const pick = (v: unknown): string | undefined => {
		if (!v) return undefined;
		if (typeof v === "string") return v;
		if (Array.isArray(v)) {
			for (const x of v) {
				const r = pick(x);
				if (r) return r;
			}
			return undefined;
		}
		if (typeof v === "object") {
			const o = v as Record<string, unknown>;
			return pick(o.url) ?? pick(o.contentUrl) ?? pick(o.thumbnailUrl);
		}
		return undefined;
	};
	const walk = (node: unknown, depth: number): string | undefined => {
		if (!node || typeof node !== "object" || depth > 4) return undefined;
		if (Array.isArray(node)) {
			for (const x of node) {
				const r = walk(x, depth + 1);
				if (r) return r;
			}
			return undefined;
		}
		const o = node as Record<string, unknown>;
		return pick(o.image) ?? pick(o.thumbnailUrl) ?? pick(o.thumbnail) ?? walk(o["@graph"], depth + 1);
	};
	for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(0, 10)) {
		try {
			const r = walk(JSON.parse(s.textContent ?? ""), 0);
			if (r) return r;
		} catch {
			// malformed JSON-LD is common – skip
		}
	}
	return undefined;
}

const PLACEHOLDER_IMG = /blank|spacer|placeholder|loading|lazy|pixel|1x1|transparent|logo|avatar|icon|sprite|\.svg(\?|$)|\.gif(\?|$)/i;
/** Analytics counters that hide in <noscript><img>. */
const TRACKER_IMG = /mc\.yandex\.|top-fwz1\.mail\.ru|top\.mail\.ru|counter\.yadro|google-analytics|googletagmanager|doubleclick|facebook\.com\/tr|\/pixel|\/beacon|\/watch\/\d+$/i;
/** Site-wide default share images that say nothing about the linked page. */
const GENERIC_SHARE_IMG = /facebook_share_image|default[-_]?(share|og)|og[-_]default|share[-_]default|social[-_]default/i;

function usefulImage(url: string | undefined | null): string | undefined {
	if (!url || TRACKER_IMG.test(url) || GENERIC_SHARE_IMG.test(url)) return undefined;
	return url;
}

/** First real content image of the page, including lazy-loaded ones (`data-src`, `srcset`, …). */
function contentImage(doc: Document): string | undefined {
	for (const img of Array.from(doc.querySelectorAll("img")).slice(0, 40)) {
		if (img.closest("noscript")) continue;
		const w = parseInt(img.getAttribute("width") ?? "", 10);
		const h = parseInt(img.getAttribute("height") ?? "", 10);
		if ((w && w < 100) || (h && h < 80)) continue;
		const candidates = [
			img.getAttribute("data-src"),
			img.getAttribute("data-lazy-src"),
			img.getAttribute("data-original"),
			img.getAttribute("data-thumb"),
			(img.getAttribute("data-srcset") || img.getAttribute("srcset") || "").trim().split(/[\s,]+/)[0],
			img.getAttribute("src"),
		];
		const c = candidates.find((x) => x && !x.startsWith("data:") && !PLACEHOLDER_IMG.test(x) && usefulImage(x));
		if (c) return c;
	}
	return undefined;
}

/** Video thumbnails that some sites (e.g. Yandex Video) only put into inline scripts. */
function knownThumbnailInSource(html: string): string | undefined {
	const m = /(?:https?:)?\/\/avatars\.mds\.yandex\.net\/get-vthumb\/[^"'\\s<>&]+/.exec(html);
	if (!m) return undefined;
	return m[0].startsWith("//") ? "https:" + m[0] : m[0];
}

/** Titles that are just the name of a search page, not of the linked item. */
const GENERIC_TITLE = /^(Яндекс\s*[—-]\s*поиск по видео|Yandex\s*[—-]?\s*video.*|Pinterest|Instagram|YouTube)$/i;

function parseHtml(html: string, pageUrl: string): Omit<LinkMeta, "fetchedAt"> {
	const doc = new DOMParser().parseFromString(html, "text/html");

	const meta = (...names: string[]): string | undefined => {
		for (const n of names) {
			const v = doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`)?.getAttribute("content");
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

	const image =
		usefulImage(meta("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src", "image", "thumbnailUrl")) ??
		usefulImage(doc.querySelector('link[rel="image_src"]')?.getAttribute("href")) ??
		usefulImage(jsonLdImage(doc)) ??
		usefulImage(doc.querySelector("video[poster]")?.getAttribute("poster")) ??
		knownThumbnailInSource(html) ??
		contentImage(doc) ??
		undefined;

	return {
		title: ((t) => (t && GENERIC_TITLE.test(t) ? undefined : t))(
			clean(meta("og:title", "twitter:title") ?? doc.querySelector("title")?.textContent, 200)
		),
		description: clean(meta("og:description", "twitter:description", "description"), 300),
		image: resolveUrl(image, base),
		icon: iconLink ? resolveUrl(iconLink.getAttribute("href"), base) : undefined,
	};
}

// ----- platform specifics -----

function isYouTube(url: string): boolean {
	return /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(url);
}

function youTubeId(url: string): string | null {
	const m = /(?:youtube\.com\/(?:shorts\/|watch\?(?:.*&)?v=|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i.exec(url);
	return m ? m[1] : null;
}

function isInstagram(url: string): boolean {
	const h = hostOf(url);
	return h === "instagram.com" || h === "instagr.am";
}

function isThreads(url: string): boolean {
	const h = hostOf(url);
	return h === "threads.net" || h === "threads.com";
}

/** Strips app-share tracking (?igsh=, ?xmt=) – Meta's oEmbed rejects unknown parameters. */
function withoutQuery(url: string): string {
	try {
		const u = new URL(url);
		u.search = "";
		u.hash = "";
		return u.href;
	} catch {
		return url;
	}
}

interface OEmbed {
	title?: string;
	author_name?: string;
	thumbnail_url?: string;
}

async function oEmbed(endpoint: string): Promise<OEmbed | null> {
	try {
		const res = await get(endpoint, { Accept: "application/json", "User-Agent": DESKTOP_UA });
		if (res.status !== 200) return null;
		return res.json as OEmbed;
	} catch {
		return null;
	}
}

async function platformMeta(url: string): Promise<Omit<LinkMeta, "fetchedAt"> | null> {
	if (isYouTube(url)) {
		const j = await oEmbed(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
		if (j) return { title: clean(j.title, 200), description: clean(j.author_name, 300), image: j.thumbnail_url };
	} else if (isInstagram(url) || isThreads(url)) {
		const clean_ = withoutQuery(url);
		const endpoint = isInstagram(url)
			? `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(clean_)}`
			: `https://www.threads.net/oembed/?url=${encodeURIComponent(clean_)}`;
		const j = await oEmbed(endpoint);
		if (j?.thumbnail_url) {
			return {
				title: j.author_name ? `@${j.author_name}` : clean(j.title, 200),
				description: clean(j.title, 300),
				image: j.thumbnail_url,
			};
		}
	}
	return null;
}

// ----- entry point -----

async function fetchPage(url: string, ua: string): Promise<Omit<LinkMeta, "fetchedAt"> | null> {
	const res = await get(url, { "User-Agent": ua, Accept: PAGE_ACCEPT, "Accept-Language": acceptLanguage() });
	if (res.status >= 300) return null;
	const type = header(res, "content-type").toLowerCase();
	if (type && !type.includes("html") && !type.includes("xml")) {
		// A direct link to an image is its own preview.
		return type.startsWith("image/") ? { image: url } : {};
	}
	const html = decodeBody(res);
	return html ? parseHtml(html, url) : null;
}

export async function fetchMeta(url: string): Promise<LinkMeta> {
	const fetchedAt = Date.now();
	const host = hostOf(url);
	let best: Omit<LinkMeta, "fetchedAt"> | null = null;
	let anyResponse = false;

	try {
		best = await platformMeta(url);
	} catch {
		best = null;
	}

	if (!best?.image) {
		// Normal browser first; if the page gives no title or no image, ask again as a link-preview bot.
		for (const ua of [DESKTOP_UA, FACEBOOK_UA, SLACK_UA]) {
			let page: Omit<LinkMeta, "fetchedAt"> | null = null;
			try {
				page = await fetchPage(url, ua);
			} catch {
				page = null;
			}
			if (!page) continue;
			anyResponse = true;
			best = best
				? {
						title: best.title && best.title !== host ? best.title : page.title ?? best.title,
						description: best.description || page.description,
						image: best.image || page.image,
						icon: best.icon || page.icon,
				  }
				: page;
			if (best.image && best.title) break;
		}
	} else {
		anyResponse = true;
	}

	// YouTube (especially Shorts) – the thumbnail URL is predictable from the video id.
	const id = youTubeId(url);
	if (id && !best?.image) {
		best = { ...(best ?? {}), image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
		anyResponse = true;
	}
	if (best && id && (!best.title || /^\s*-?\s*YouTube\s*$/i.test(best.title))) best.title = undefined;

	if (!anyResponse || !best) return { fetchedAt, error: true };
	const poor = !best.image && !best.description && (!best.title || best.title === host);
	return { ...best, fetchedAt, poor };
}

// ----- images -----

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
		case "avif":
			return "image/avif";
		default:
			return "image/x-icon";
	}
}

async function fetchImageBytes(url: string, referer?: string): Promise<{ buf: ArrayBuffer; mime: string } | null> {
	const headers: Record<string, string> = {
		"User-Agent": DESKTOP_UA,
		Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
	};
	if (referer) headers.Referer = referer;
	const res = await get(url, headers);
	if (res.status !== 200) return null;
	const buf = res.arrayBuffer;
	if (!buf || buf.byteLength < 16) return null;
	const mime = imageMime(url, header(res, "content-type"));
	// An HTML error page starts with "<"; only SVG may legitimately do that.
	if (!mime || (new Uint8Array(buf, 0, 1)[0] === 60 && mime !== "image/svg+xml")) return null;
	return { buf, mime };
}

/** Downloads a small image (favicon) and returns it as a data: URL. */
export async function fetchIcon(url: string): Promise<string | null> {
	try {
		const r = await fetchImageBytes(url);
		if (!r || r.buf.byteLength > MAX_ICON_BYTES) return null;
		return `data:${r.mime};base64,${arrayBufferToBase64(r.buf)}`;
	} catch {
		return null;
	}
}

/**
 * Downloads a preview image through Obsidian (with the page as Referer) for CDNs that refuse
 * hotlinked <img> requests. Returns an in-memory blob: URL – nothing is written to disk.
 */
export async function fetchImageBlobUrl(imageUrl: string, pageUrl: string): Promise<string | null> {
	try {
		let referer: string | undefined;
		try {
			referer = new URL(pageUrl).origin + "/";
		} catch {
			referer = undefined;
		}
		const r = await fetchImageBytes(imageUrl, referer);
		if (!r || r.buf.byteLength > MAX_IMAGE_BYTES) return null;
		return URL.createObjectURL(new Blob([r.buf], { type: r.mime }));
	} catch {
		return null;
	}
}

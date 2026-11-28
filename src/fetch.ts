/*
 * Link metadata (title, description, preview image, favicon).
 * The engine – User-Agent fallbacks, charset detection, manual redirects, image fallbacks,
 * Threads/Instagram oEmbed – is ported from Link Card Preview by Groundfic (MIT).
 */
import { Platform, requestUrl, RequestUrlResponse } from "obsidian";
import { canonicalFromHtml, isShareUrl, primeShareUrl } from "./clean";
import { hostOf, isInstagramUrl, isMetaUrl, isYouTubeUrl, withoutQuery, youTubeId } from "./util";

export interface LinkMeta {
	title?: string;
	description?: string;
	image?: string;
	icon?: string;
	hostname: string;
	fetchedAt: number;
	/** The site could not be reached at all. */
	error?: boolean;
	/** Nothing useful was found – retried sooner. */
	poor?: boolean;
}

type PageMeta = Omit<LinkMeta, "fetchedAt" | "hostname">;

const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 1_500_000;
const MAX_IMAGE_BYTES = 8_000_000;

export const DESKTOP_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
/** Many sites serve full Open Graph tags only to link-preview bots. */
const FACEBOOK_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
/** Anti-bot services (DataDome, PerimeterX…) often block the two above but let Slack's unfurler through. */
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
			(e: unknown) => {
				window.clearTimeout(timer);
				reject(e instanceof Error ? e : new Error(String(e)));
			}
		);
	});
}

export function header(res: RequestUrlResponse, name: string): string {
	const h = res.headers ?? {};
	const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
	return key ? h[key] : "";
}

/**
 * Desktop fallback through Node's http(s) client. Some sites drop connections from Obsidian's
 * Chromium network stack (net::ERR_CONNECTION_CLOSED) but answer a plain TLS client fine.
 */
async function nodeGet(url: string, headers: Record<string, string>): Promise<RequestUrlResponse> {
	if (!Platform.isDesktopApp) throw new Error("Node networking is desktop-only");
	// Loaded lazily so the plugin still starts on mobile, where Node modules do not exist.
	const mod = new URL(url).protocol === "http:" ? await import("http") : await import("https");
	return new Promise((resolve, reject) => {
		const req = mod.get(url, { headers, timeout: TIMEOUT_MS }, (res) => {
			const chunks: Buffer[] = [];
			let size = 0;
			res.on("data", (c: Buffer) => {
				size += c.length;
				if (size <= MAX_HTML_BYTES * 2) chunks.push(c);
			});
			res.on("end", () => {
				const buf = Buffer.concat(chunks);
				const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
				const hdrs: Record<string, string> = {};
				for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) hdrs[k] = Array.isArray(v) ? v.join(", ") : String(v);
				const text = buf.toString("utf8");
				resolve({
					status: res.statusCode ?? 0,
					headers: hdrs,
					arrayBuffer: ab,
					text,
					get json() {
						return JSON.parse(text) as unknown;
					},
				});
			});
			res.on("error", reject);
		});
		req.on("timeout", () => req.destroy(new Error("timeout")));
		req.on("error", reject);
	});
}

async function rawGet(url: string, headers: Record<string, string>): Promise<RequestUrlResponse> {
	try {
		return await withTimeout(requestUrl({ url, method: "GET", headers, throw: false }));
	} catch (e) {
		if (Platform.isDesktopApp) return withTimeout(nodeGet(url, headers));
		throw e;
	}
}

/** GET with manual redirect following – on mobile `requestUrl` may hand back the bare 3xx. */
export async function get(url: string, headers: Record<string, string>, hops = 0): Promise<RequestUrlResponse> {
	const res = await rawGet(url, headers);
	if (res.status >= 300 && res.status < 400 && hops < MAX_REDIRECTS) {
		const location = header(res, "location");
		if (location) return get(new URL(location, url).href, headers, hops + 1);
	}
	return res;
}

/** Decodes the body in its own charset (header, then <meta>), e.g. windows-1251 or Shift_JIS. */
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
	if (charset === "sjis" || charset === "shift-jis") charset = "shift_jis";
	if (charset === "gb2312") charset = "gbk";
	const slice = buf.byteLength > MAX_HTML_BYTES ? buf.slice(0, MAX_HTML_BYTES) : buf;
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

// ----- image candidates -----

const PLACEHOLDER_IMG =
	/blank|spacer|placeholder|loading|lazy|pixel|1x1|transparent|logo|avatar|icon|sprite|\.svg(\?|$)|\.gif(\?|$)/i;
/** Analytics counters that hide in <noscript><img>. */
const TRACKER_IMG =
	/mc\.yandex\.|top-fwz1\.mail\.ru|top\.mail\.ru|counter\.yadro|google-analytics|googletagmanager|doubleclick|facebook\.com\/tr|\/pixel|\/beacon|\/watch\/\d+$/i;
/** Site-wide default share images that say nothing about the linked page. */
const GENERIC_SHARE_IMG = /facebook_share_image|default[-_]?(share|og)|og[-_]default|share[-_]default|social[-_]default/i;
/** Titles that are just the name of a site or search page, not of the linked item. */
const GENERIC_TITLE = /^(Яндекс\s*[—-]\s*поиск по видео|Yandex\s*[—-]?\s*video.*|Pinterest|Instagram|Threads|YouTube|-\s*YouTube)$/i;

function usefulImage(url: string | undefined | null): string | undefined {
	if (!url || TRACKER_IMG.test(url) || GENERIC_SHARE_IMG.test(url)) return undefined;
	return url;
}

/** First image URL in JSON-LD (`image`, `thumbnailUrl`, nested in `@graph`). */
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
			// malformed JSON-LD is common
		}
	}
	return undefined;
}

/** First real content image, including lazy-loaded ones (`data-src`, `srcset`, …). */
function contentImage(doc: Document): string | undefined {
	for (const img of Array.from(doc.querySelectorAll("img")).slice(0, 40)) {
		if (img.closest("noscript, header, nav, footer")) continue;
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

/** Video thumbnails some sites (Yandex Video) only put into inline scripts. */
function thumbnailInSource(html: string): string | undefined {
	const m = /(?:https?:)?\/\/avatars\.mds\.yandex\.net\/get-vthumb\/[^"'\\\s<>&]+/.exec(html);
	if (!m) return undefined;
	return m[0].startsWith("//") ? "https:" + m[0] : m[0];
}

function parseHtml(html: string, pageUrl: string): PageMeta {
	// Remember the canonical URL of share links – "Restore original URL" then needs no request.
	if (isShareUrl(pageUrl)) primeShareUrl(pageUrl, canonicalFromHtml(html));

	const doc = new DOMParser().parseFromString(html, "text/html");
	const meta = (...names: string[]): string | undefined => {
		for (const n of names) {
			const v = doc
				.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`)
				?.getAttribute("content");
			if (v && v.trim()) return v.trim();
		}
		return undefined;
	};

	const base = resolveUrl(doc.querySelector("base[href]")?.getAttribute("href"), pageUrl) ?? pageUrl;
	const links = Array.from(doc.querySelectorAll("link[rel][href]"));
	const findRel = (test: (rel: string) => boolean) => links.find((l) => test((l.getAttribute("rel") ?? "").toLowerCase()));
	const iconLink =
		findRel((r) => r.split(/\s+/).includes("icon")) ??
		findRel((r) => r.includes("shortcut")) ??
		findRel((r) => r.includes("apple-touch-icon"));

	const image =
		usefulImage(meta("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src", "image", "thumbnailUrl")) ??
		usefulImage(doc.querySelector('link[rel="image_src"]')?.getAttribute("href")) ??
		usefulImage(jsonLdImage(doc)) ??
		usefulImage(doc.querySelector("video[poster]")?.getAttribute("poster")) ??
		thumbnailInSource(html) ??
		contentImage(doc);

	let title = clean(meta("og:title", "twitter:title") ?? doc.querySelector("title")?.textContent, 200);
	const genericTitle = !!title && GENERIC_TITLE.test(title);
	if (genericTitle) title = undefined;

	// A dead or private pin lands on Pinterest's home page: its image and slogan say nothing about the link.
	if (genericTitle && /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/i.test(new URL(pageUrl).hostname)) {
		const ogUrl = meta("og:url") ?? "";
		if (!/\/pin\//.test(ogUrl)) return { icon: iconLink ? resolveUrl(iconLink.getAttribute("href"), base) : undefined };
	}

	return {
		title,
		description: clean(meta("og:description", "twitter:description", "description"), 300),
		image: resolveUrl(image, base),
		icon: iconLink ? resolveUrl(iconLink.getAttribute("href"), base) : undefined,
	};
}

// ----- platforms -----

interface OEmbed {
	title?: string;
	author_name?: string;
	thumbnail_url?: string;
	html?: string;
}

async function oEmbed(endpoint: string): Promise<OEmbed | null> {
	try {
		const res = await get(endpoint, { Accept: "application/json", "User-Agent": DESKTOP_UA });
		if (res.status !== 200) return null;
		return JSON.parse(res.text) as OEmbed;
	} catch {
		return null;
	}
}

function textFromHtml(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
}

async function youTubeMeta(url: string): Promise<PageMeta | null> {
	const j = await oEmbed(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
	if (!j) return null;
	return { title: clean(j.title, 200), description: clean(j.author_name, 300), image: j.thumbnail_url };
}

/** Threads / Instagram: oEmbed first, then the page as a bot, then JSON-LD and CDN image URLs. */
async function metaPlatformMeta(url: string): Promise<PageMeta | null> {
	const ig = isInstagramUrl(url);
	const out: PageMeta = {};
	const endpoint = ig
		? `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(withoutQuery(url))}`
		: `https://www.threads.net/oembed/?url=${encodeURIComponent(withoutQuery(url))}`;
	const j = await oEmbed(endpoint);
	if (j) {
		if (j.author_name) out.title = "@" + j.author_name;
		if (j.html) out.description = clean(textFromHtml(j.html), 300);
		if (!out.description && j.title) out.description = clean(j.title, 300);
		if (j.thumbnail_url) out.image = j.thumbnail_url;
	}
	if (out.image) return out;

	for (const ua of [FACEBOOK_UA, DESKTOP_UA]) {
		try {
			const res = await get(url, { "User-Agent": ua, Accept: PAGE_ACCEPT });
			if (res.status >= 300) continue;
			const html = decodeBody(res);
			if (!html) continue;
			const page = parseHtml(html, url);
			out.image = out.image || page.image;
			out.description = out.description || page.description;
			out.title = out.title || page.title;
			if (out.image) return out;
			const cdn = /https:\/\/[^"'\s\\]+(?:cdninstagram|fbcdn)[^"'\s\\]+\.jpg[^"'\s\\]*/.exec(html);
			if (cdn) {
				out.image = cdn[0].replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
				return out;
			}
		} catch {
			// try next UA
		}
	}
	return out.title || out.description ? out : null;
}

/** The page is gone – asking again as another client won't help. */
class PageGone extends Error {}

async function fetchPage(url: string, ua: string): Promise<PageMeta | null> {
	const res = await get(url, { "User-Agent": ua, Accept: PAGE_ACCEPT, "Accept-Language": acceptLanguage() });
	if (res.status === 404 || res.status === 410) throw new PageGone();
	if (res.status >= 300) return null;
	const type = header(res, "content-type").toLowerCase();
	if (type && !type.includes("html") && !type.includes("xml")) {
		// A direct link to an image is its own preview.
		return type.startsWith("image/") ? { image: url } : {};
	}
	const html = decodeBody(res);
	return html ? parseHtml(html, url) : null;
}

/** Fetches metadata for one URL. Never throws. */
export async function fetchMeta(url: string): Promise<LinkMeta> {
	const fetchedAt = Date.now();
	const hostname = hostOf(url);
	let best: PageMeta | null = null;
	let reached = false;

	try {
		if (isYouTubeUrl(url)) best = await youTubeMeta(url);
		else if (isMetaUrl(url)) best = await metaPlatformMeta(url);
	} catch {
		best = null;
	}
	if (best) reached = true;

	if (!best?.image) {
		// Normal browser first; if the page gives no title or no image, ask again as a link-preview bot.
		for (const ua of [DESKTOP_UA, FACEBOOK_UA, SLACK_UA]) {
			let page: PageMeta | null = null;
			try {
				page = await fetchPage(url, ua);
			} catch (e) {
				if (e instanceof PageGone) break;
				page = null;
			}
			if (!page) continue;
			reached = true;
			best = best
				? {
						title: best.title || page.title,
						description: best.description || page.description,
						image: best.image || page.image,
						icon: best.icon || page.icon,
				  }
				: page;
			if (best.image && best.title) break;
		}
	}

	// YouTube (especially Shorts): the thumbnail URL is predictable from the video id.
	const id = youTubeId(url);
	if (id && !best?.image) {
		best = { ...(best ?? {}), image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
		reached = true;
	}

	if (!reached || !best) return { hostname, fetchedAt, error: true };
	const poor = !best.image && !best.description && (!best.title || best.title === hostname);
	return { ...best, hostname, fetchedAt, poor };
}

// ----- images -----

function imageMime(url: string, contentType: string): string | null {
	const t = contentType.toLowerCase().split(";")[0].trim();
	if (t.startsWith("image/")) return t;
	if (t.includes("html") || t.includes("json") || t.startsWith("text/")) return null;
	const ext = url.split("?")[0].split(".").pop()?.toLowerCase();
	const map: Record<string, string> = {
		png: "image/png",
		svg: "image/svg+xml",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		gif: "image/gif",
		webp: "image/webp",
		avif: "image/avif",
		ico: "image/x-icon",
	};
	return (ext && map[ext]) || "image/jpeg";
}

/**
 * Downloads an image through Obsidian with the page as Referer – for CDNs that refuse hotlinked
 * <img> requests. Returns an in-memory blob: URL; nothing is written to disk.
 */
export async function fetchImageBlobUrl(imageUrl: string, pageUrl: string): Promise<string | null> {
	try {
		const headers: Record<string, string> = {
			"User-Agent": DESKTOP_UA,
			Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
		};
		try {
			headers.Referer = new URL(pageUrl).origin + "/";
		} catch {
			// no referer
		}
		const res = await get(imageUrl, headers);
		if (res.status !== 200) return null;
		const buf = res.arrayBuffer;
		if (!buf || buf.byteLength < 16 || buf.byteLength > MAX_IMAGE_BYTES) return null;
		const mime = imageMime(imageUrl, header(res, "content-type"));
		// An HTML error page starts with "<"; only SVG may legitimately do that.
		if (!mime || (new Uint8Array(buf, 0, 1)[0] === 60 && mime !== "image/svg+xml")) return null;
		return URL.createObjectURL(new Blob([buf], { type: mime }));
	} catch {
		return null;
	}
}

/** Image CDNs that never allow hotlinking – load through the plugin right away. */
export function needsImageProxy(imageUrl: string): boolean {
	return /cdninstagram|fbcdn|twimg|pbs\.twimg|pinimg\.com\/originals/i.test(imageUrl);
}

/*
 * Tracking-parameter cleaning and Threads/Instagram share-link restoring.
 * Ported from Link Card Preview by Groundfic (MIT): https://github.com/groundfic/link-card-preview
 *
 * Blacklist approach: known tracking names, tracking prefixes, and names that are tracking only
 * on specific hosts (YouTube's `si`, X's `s`/`t`…), so functional params like `?v=` are never touched.
 * The URL is cut at `?`/`#` by hand instead of `new URL()` to keep the user's original encoding.
 */
import { requestUrl } from "obsidian";

export interface CleanOptions {
	extra: Set<string>;
	keep: Set<string>;
}

const CLEAN_EXACT = new Set([
	// Meta: Threads / Instagram / Facebook
	"xmt", "slof", "igsh", "igshid", "fbclid", "mibextid", "rdid", "ig_rid",
	"share_url", "shid", "fb_action_ids", "fb_action_types", "fb_source",
	// Google / DoubleClick / Ads
	"gclid", "gclsrc", "dclid", "gbraid", "wbraid", "gad_source", "gad", "srsltid",
	"ved", "usg", "sca_esv", "sourceid",
	// other ad platforms
	"msclkid", "twclid", "ttclid", "li_fat_id", "epik", "yclid", "rb_clickid",
	"irclickid", "cjevent", "awc",
	// mailing / CRM
	"mc_cid", "mc_eid", "ml_subscriber", "ml_subscriber_hash", "vgo_ee",
	"hsCtaTracking", "elqTrackId", "elqTrack", "sc_campaign", "sc_channel",
	"sc_content", "sc_medium", "sc_outcome", "sc_geo", "sc_country",
	// analytics / referrer markers
	"_ga", "_gl", "_openstat", "icid", "trk", "trkCampaign", "cmpid", "cid_source",
	"ito", "ncid", "oicd", "spReportId", "wtmc", "wt_mc", "ref_source", "ref_src",
	"ref_url", "referrer", "campaign_id", "campaignid", "adgroupid", "adid",
	"share_id", "share_source", "share_medium", "share_plat", "share_tag",
	"from_source", "from_spmid", "is_from_webapp", "sender_device", "sender_web_id",
	"u_code", "preview_pb", "spm_id_from", "vd_source", "bbid",
	// Amazon
	"pd_rd_w", "pd_rd_r", "pd_rd_wg", "pf_rd_p", "pf_rd_r", "linkCode",
	"creativeASIN", "ascsubtag", "psc",
]);

const CLEAN_PREFIX = [
	"utm_", "pk_", "mtm_", "piwik_", "matomo_", "stm_", "vero_", "oly_", "hsa_", "_hs",
	"pd_rd_", "pf_rd_", "at_", "wickedid",
];

/** Names that are functional elsewhere and tracking only on these hosts. */
const CLEAN_HOST_EXTRA: { test: RegExp; names: string[] }[] = [
	{ test: /(^|\.)(x\.com|twitter\.com|t\.co)$/i, names: ["s", "t", "cxt"] },
	{ test: /(^|\.)(youtube\.com|youtu\.be|music\.youtube\.com)$/i, names: ["si", "pp", "feature", "ab_channel"] },
	{ test: /(^|\.)(spotify\.com|spoti\.fi)$/i, names: ["si", "nd", "context"] },
	{ test: /(^|\.)(amazon\.[a-z.]+|amzn\.to)$/i, names: ["ref", "ref_", "tag", "th", "creative"] },
	{ test: /(^|\.)(tiktok\.com)$/i, names: ["_r", "_t", "refer", "checksum"] },
	{ test: /(^|\.)(bilibili\.com|b23\.tv)$/i, names: ["spm_id_from", "from", "seid", "buvid"] },
	{ test: /(^|\.)(medium\.com)$/i, names: ["source", "sk"] },
	{ test: /(^|\.)(reddit\.com|redd\.it)$/i, names: ["share_id", "utm_name", "rdt"] },
	{ test: /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/i, names: ["nic_v", "nic_v1", "sender"] },
	{ test: /(^|\.)(shopee\.[a-z.]+|xiaohongshu\.com|xhslink\.com)$/i, names: ["xptdk", "app_platform", "apptime", "share_from"] },
];

/** Never touched: local hosts and image CDNs (their query strings are signatures). */
const CLEAN_SKIP_HOST =
	/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$|(^|\.)(fbcdn\.net|cdninstagram\.com|akamaized\.net|cloudfront\.net|licdn\.com|twimg\.com|pinimg\.com|ggpht\.com|googleusercontent\.com|blob\.core\.windows\.net|amazonaws\.com)$/i;

export const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\\|]+/gi;

export function splitList(s: string | undefined): string[] {
	return String(s || "")
		.split(/[\s,;]+/)
		.map((x) => x.trim())
		.filter(Boolean);
}

export function makeCleanOptions(extra: string, keep: string): CleanOptions {
	return {
		extra: new Set(splitList(extra).map((x) => x.toLowerCase())),
		keep: new Set(splitList(keep).map((x) => x.toLowerCase())),
	};
}

function cleanHostOf(raw: string): string {
	const m = /^https?:\/\/([^/?#]+)/i.exec(raw);
	if (!m) return "";
	return m[1].replace(/^[^@]*@/, "").replace(/:\d+$/, "").toLowerCase();
}

function isTrackingParam(name: string, opt: CleanOptions, hostNames: Set<string>): boolean {
	const low = name.toLowerCase();
	if (!low) return false;
	if (opt.keep.has(low)) return false;
	if (opt.extra.has(low)) return true;
	if (CLEAN_EXACT.has(name) || CLEAN_EXACT.has(low)) return true;
	if (CLEAN_PREFIX.some((p) => low.startsWith(p))) return true;
	return hostNames.has(low);
}

/** Cleans one URL. Returns the same string (===) when nothing was removed. */
export function cleanUrl(raw: string, opt: CleanOptions): string {
	const qIdx = raw.indexOf("?");
	if (qIdx < 0) return raw;
	const host = cleanHostOf(raw);
	if (!host || CLEAN_SKIP_HOST.test(host)) return raw;

	const hostNames = new Set<string>();
	for (const r of CLEAN_HOST_EXTRA) if (r.test.test(host)) r.names.forEach((x) => hostNames.add(x.toLowerCase()));

	const hashIdx = raw.indexOf("#", qIdx);
	const base = raw.slice(0, qIdx);
	const query = raw.slice(qIdx + 1, hashIdx < 0 ? undefined : hashIdx);
	const hash = hashIdx < 0 ? "" : raw.slice(hashIdx);
	const parts = query.split("&").filter((p) => p !== "");
	const kept = parts.filter((p) => !isTrackingParam(p.split("=")[0], opt, hostNames));
	if (kept.length === parts.length) return raw;
	return base + (kept.length ? "?" + kept.join("&") : "") + hash;
}

/** Cuts punctuation that was caught at the end of a URL in running text → [url, tail]. */
export function splitUrlTrailing(u: string): [string, string] {
	let tail = "";
	for (;;) {
		const last = u.charAt(u.length - 1);
		if (!last) break;
		if (".,;:!?、。，；：！？".includes(last)) {
			tail = last + tail;
			u = u.slice(0, -1);
			continue;
		}
		// ")" is a tail only when unbalanced (keeps Wikipedia-style URLs intact)
		if (last === ")" && u.split("(").length - 1 < u.split(")").length - 1) {
			tail = last + tail;
			u = u.slice(0, -1);
			continue;
		}
		if ("]}>」』】〉》".includes(last)) {
			tail = last + tail;
			u = u.slice(0, -1);
			continue;
		}
		break;
	}
	return [u, tail];
}

/** Cleans every URL in a piece of text → { text, count }. */
export function cleanText(text: string, opt: CleanOptions): { text: string; count: number } {
	let count = 0;
	const out = String(text).replace(URL_IN_TEXT, (m) => {
		const [url, tail] = splitUrlTrailing(m);
		const cleaned = cleanUrl(url, opt);
		if (cleaned !== url) count++;
		return cleaned + tail;
	});
	return { text: out, count };
}

// ----- share links (the only network part) -----

const SHARE_URL_RE = /^https?:\/\/(?:www\.)?(?:threads\.(?:com|net)|instagram\.com|instagr\.am)\/share\/[^\s?#]+/i;
/** The restored URL must look like a real post, not a login/error page canonical. */
const POST_URL_RE =
	/^https?:\/\/(?:www\.)?(?:threads\.(?:com|net)|instagram\.com|instagr\.am)\/(@[^/]+\/post\/|p\/|reel\/|tv\/)[^\s?#]+/i;
const BOT_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

/** share link → real URL; in memory only. */
const shareUrlCache = new Map<string, string>();

export function isShareUrl(u: string): boolean {
	return SHARE_URL_RE.test(u);
}

export function findShareUrls(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	String(text).replace(URL_IN_TEXT, (m) => {
		const [url] = splitUrlTrailing(m);
		if (isShareUrl(url) && !seen.has(url)) {
			seen.add(url);
			out.push(url);
		}
		return m;
	});
	return out;
}

function decodeHtmlEntities(s: string): string {
	return String(s)
		.replace(/&#0*64;/g, "@")
		.replace(/&#x2F;/gi, "/")
		.replace(/&#(\d+);/g, (all, d: string) => {
			try {
				return String.fromCharCode(+d);
			} catch {
				return all;
			}
		})
		.replace(/&amp;/g, "&");
}

export function canonicalFromHtml(html: string): string {
	const pats = [
		/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i,
		/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i,
		/<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)["']/i,
		/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:url["']/i,
		/<meta[^>]+property=["']al:android:url["'][^>]*content=["']([^"']+)["']/i,
	];
	for (const re of pats) {
		const m = re.exec(html);
		if (m && m[1]) return decodeHtmlEntities(m[1]).trim();
	}
	return "";
}

/** A card render already fetched the page – remember its canonical URL, no extra request later. */
export function primeShareUrl(short: string, canonical: string): void {
	if (!short || !canonical || short === canonical) return;
	if (!isShareUrl(short) || !POST_URL_RE.test(canonical)) return;
	shareUrlCache.set(short, canonical);
}

/** Restores one share link. Any failure returns the input unchanged. */
export async function resolveShareUrl(raw: string, opt: CleanOptions): Promise<string> {
	if (!isShareUrl(raw)) return raw;
	const cached = shareUrlCache.get(raw);
	if (cached) return cached;
	try {
		const res = await requestUrl({
			url: raw,
			headers: { "User-Agent": BOT_UA, Accept: "text/html,application/xhtml+xml" },
			throw: false,
		});
		if (!res || res.status >= 400) return raw;
		let out = canonicalFromHtml(res.text || "");
		if (!out || !POST_URL_RE.test(out)) return raw;
		out = cleanUrl(out, opt);
		shareUrlCache.set(raw, out);
		return out;
	} catch {
		return raw;
	}
}

import { Menu, Notice, Platform, setIcon } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { cleanUrl, isShareUrl, resolveShareUrl } from "./clean";
import { needsImageProxy } from "./fetch";
import { t } from "./i18n";
import type QuickLinkCardsPlugin from "./main";
import { displayUrl, hostOf, LinkLine, originOf } from "./util";

export interface CardOptions {
	/** Pencil button action. Without it the button is not shown. */
	onEdit?: () => void;
	/** Card inside a Canvas link node. */
	canvas?: boolean;
	/** For writing a cleaned URL back: the note path (Reading view)… */
	sourcePath?: string;
	/** …or the editor and the widget element (Live Preview). */
	lpView?: EditorView;
	lpContainer?: HTMLElement;
}

/** Images this small are site logos, not previews – the favicon already shows the site. */
const LOGO_MAX_SIDE = 160;

/** Fills `el` with a link card (or a skeleton while metadata loads). */
export function renderCard(plugin: QuickLinkCardsPlugin, el: HTMLElement, link: LinkLine, opts: CardOptions = {}): void {
	const s = plugin.settings;
	const { url, text } = link;
	const meta = s.mode === "minimal" ? undefined : plugin.getMeta(url);
	const loading = s.mode !== "minimal" && !meta;

	el.empty();
	el.className = "qlc-card";
	if (opts.canvas) el.addClass("qlc-card--canvas");
	if (loading) el.addClass("qlc-skeleton");
	el.dataset.mode = s.mode;
	el.setAttr("title", url);

	// Keep clicks from moving the editor cursor into the hidden source line.
	const swallow = (e: MouseEvent) => {
		if ((e.target as HTMLElement).closest(".qlc-btn")) return;
		e.preventDefault();
		e.stopPropagation();
	};
	el.onclick = swallow;
	el.onauxclick = swallow;
	el.onmousedown = (e) => {
		if (!(e.target as HTMLElement).closest(".qlc-btn")) e.preventDefault();
	};
	if (opts.canvas) {
		el.ondblclick = (e) => {
			e.preventDefault();
			e.stopPropagation();
			window.open(url, "_blank");
		};
	}

	// --- preview image, on top, uncropped ---
	if (meta && s.showImage && meta.image) {
		const imageUrl = meta.image;
		const img = el.createEl("img", { cls: "qlc-thumb" });
		img.alt = "";
		img.decoding = "async";
		el.addClass("qlc-card--thumb");
		const dropImage = () => {
			img.remove();
			el.removeClass("qlc-card--thumb");
		};
		img.referrerPolicy = "no-referrer";
		if (!opts.canvas) img.loading = "lazy";
		let proxied = false;
		const viaPlugin = () => {
			proxied = true;
			void plugin.proxiedImage(imageUrl, url).then((blobUrl) => {
				if (blobUrl) img.src = blobUrl;
				else dropImage();
			});
		};
		img.onerror = () => (proxied ? dropImage() : viaPlugin());
		img.onload = () => {
			if (img.naturalWidth <= LOGO_MAX_SIDE && img.naturalHeight <= LOGO_MAX_SIDE) dropImage();
			else if (img.naturalHeight > img.naturalWidth * 1.15) el.addClass("qlc-card--portrait");
		};
		if (needsImageProxy(imageUrl)) viaPlugin();
		else img.src = imageUrl;
	}

	// --- favicon ---
	const iconEl = el.createDiv({ cls: "qlc-icon" });
	const candidates = plugin.iconCandidates(url, meta?.icon);
	const tryIcon = (i: number) => {
		iconEl.empty();
		if (i >= candidates.length) {
			setIcon(iconEl, "globe");
			return;
		}
		const img = iconEl.createEl("img");
		img.alt = "";
		img.referrerPolicy = "no-referrer";
		img.onerror = () => tryIcon(i + 1);
		img.src = candidates[i];
	};
	tryIcon(0);

	// --- text ---
	const shortUrl = displayUrl(url);
	const body = el.createDiv({ cls: "qlc-body" });
	if (loading) {
		body.createDiv({ cls: "qlc-skeleton-line" });
		body.createDiv({ cls: "qlc-url", text: hostOf(url) });
	} else {
		let title: string;
		let description: string | undefined;
		let subtitle: string | undefined;
		if (s.mode === "minimal") {
			title = text ?? shortUrl;
			subtitle = text ? shortUrl : undefined;
		} else {
			title = text ?? meta?.title ?? shortUrl;
			description = meta?.description;
			if (s.mode === "full" && title !== shortUrl) subtitle = shortUrl;
			if (s.mode === "site" && title === shortUrl) subtitle = undefined;
		}
		body.createDiv({ cls: "qlc-title", text: title });
		if (description) body.createDiv({ cls: "qlc-desc", text: description });
		if (subtitle) body.createDiv({ cls: "qlc-url", text: subtitle });
	}

	// --- buttons ---
	const actions = el.createDiv({ cls: "qlc-actions" });
	const button = (icon: string, label: string, action: () => void) => {
		const b = actions.createEl("button", { cls: "qlc-btn clickable-icon", attr: { "aria-label": label } });
		setIcon(b, icon);
		b.onmousedown = (e) => {
			e.preventDefault();
			e.stopPropagation();
		};
		b.onclick = (e) => {
			e.preventDefault();
			e.stopPropagation();
			action();
		};
	};
	if (opts.onEdit) button("pencil", t("Edit link"), opts.onEdit);
	if (!opts.canvas || Platform.isMobile) button("external-link", t("Open in browser"), () => window.open(url, "_blank"));
	if (!opts.canvas) {
		button("copy", t("Copy link"), () => {
			navigator.clipboard.writeText(url).then(
				() => new Notice(t("Link copied")),
				() => new Notice(t("Could not copy the link"))
			);
		});
	}

	if (!opts.canvas) attachCleanMenu(plugin, el, url, opts);

	if (plugin.needsFetch(url)) {
		plugin.whenVisible(el, () => {
			void plugin.ensure(url).then((changed) => {
				if (changed && el.isConnected) renderCard(plugin, el, link, opts);
			});
		});
	}
}

/**
 * Right-click menu "Clean this link / Restore original URL" (from Link Card Preview).
 * Only attached when there is something to do – otherwise Obsidian's own menu stays.
 */
function attachCleanMenu(plugin: QuickLinkCardsPlugin, el: HTMLElement, url: string, opts: CardOptions) {
	const s = plugin.settings;
	if (!s.cleanLinks) return;
	const opt = plugin.cleanOptions();
	const cleaned = cleanUrl(url, opt);
	const isShare = isShareUrl(url) && s.expandShareLinks;
	if (cleaned === url && !isShare) return;

	el.addEventListener("contextmenu", (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		const menu = new Menu();
		if (isShare) {
			menu.addItem((i) =>
				i
					.setTitle(t("Restore original URL"))
					.setIcon("unfold-horizontal")
					.onClick(async () => {
						const full = await resolveShareUrl(url, opt);
						if (full === url) {
							new Notice(t("Could not resolve this share link"));
							return;
						}
						await plugin.applyCleanToSource(url, full, opts);
					})
			);
		}
		if (cleaned !== url) {
			menu.addItem((i) =>
				i
					.setTitle(t("Clean this link"))
					.setIcon("eraser")
					.onClick(() => void plugin.applyCleanToSource(url, cleaned, opts))
			);
		}
		menu.addItem((i) =>
			i
				.setTitle(t("Copy cleaned link"))
				.setIcon("copy")
				.onClick(async () => {
					try {
						const best = isShare ? await resolveShareUrl(url, opt) : cleaned;
						await navigator.clipboard.writeText(best);
						new Notice(t("Copied cleaned link"));
					} catch (e) {
						new Notice(t("Clean failed: {{msg}}", { msg: (e as Error).message }));
					}
				})
		);
		menu.showAtMouseEvent(evt);
	});
}

/** Favicon URLs to try in order. */
export function faviconCandidates(source: string, url: string, declared?: string): string[] {
	const origin = originOf(url);
	if (!origin || source === "none") return [];
	const host = new URL(url).hostname;
	switch (source) {
		case "google":
			return [`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`];
		case "duckduckgo":
			return [`https://icons.duckduckgo.com/ip3/${host}.ico`];
		default:
			return [...(declared ? [declared] : []), `${origin}/favicon.ico`];
	}
}


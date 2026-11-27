import { Notice, setIcon } from "obsidian";
import { t } from "./i18n";
import type QuickLinkCardsPlugin from "./main";
import { displayUrl, LinkLine } from "./parse";

const HOTLINK_PROTECTED = /cdninstagram\.com|fbcdn\.net|twimg\.com|pinimg\.com\/originals/i;

/** Fills `el` with a link card. Re-renders itself once missing metadata has been fetched. */
export function renderCard(plugin: QuickLinkCardsPlugin, el: HTMLElement, link: LinkLine, onEdit: () => void): void {
	const { url, text } = link;
	const s = plugin.settings;
	const meta = s.mode === "minimal" ? undefined : plugin.getMeta(url);
	const shortUrl = displayUrl(url);

	el.empty();
	el.className = "qlc-card";
	el.dataset.mode = s.mode;
	el.setAttr("title", url);

	// Keep clicks from moving the editor cursor into the hidden source line.
	const swallow = (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
	};
	el.onclick = swallow;
	el.onauxclick = swallow;
	el.onmousedown = (e) => e.preventDefault();

	if (s.mode !== "minimal" && s.showImage && meta?.image) {
		const imageUrl = meta.image;
		const img = el.createEl("img", { cls: "qlc-thumb" });
		img.loading = "lazy";
		img.referrerPolicy = "no-referrer";
		img.alt = "";
		let proxied = false;
		const viaPlugin = () => {
			proxied = true;
			void plugin.proxiedImage(imageUrl, url).then((blobUrl) => {
				if (blobUrl) img.src = blobUrl;
				else img.remove();
			});
		};
		img.onerror = () => {
			if (proxied) img.remove();
			else viaPlugin();
		};
		// These CDNs never allow hotlinking – go straight through the plugin.
		if (HOTLINK_PROTECTED.test(imageUrl)) viaPlugin();
		else img.src = imageUrl;
	}

	const iconEl = el.createDiv({ cls: "qlc-icon" });
	const iconSrc = plugin.getIconSrc(url);
	if (iconSrc) {
		const img = iconEl.createEl("img");
		img.alt = "";
		img.onerror = () => {
			img.remove();
			setIcon(iconEl, "globe");
		};
		img.src = iconSrc;
	} else {
		setIcon(iconEl, "globe");
	}

	const body = el.createDiv({ cls: "qlc-body" });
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
	}
	body.createDiv({ cls: "qlc-title", text: title });
	if (description) body.createDiv({ cls: "qlc-desc", text: description });
	if (subtitle) body.createDiv({ cls: "qlc-url", text: subtitle });
	if (s.mode !== "minimal" && !meta) el.addClass("qlc-loading");

	const actions = el.createDiv({ cls: "qlc-actions" });
	const button = (icon: string, label: string, action: () => void) => {
		const b = actions.createEl("button", { cls: "qlc-btn clickable-icon", attr: { "aria-label": label } });
		setIcon(b, icon);
		b.onmousedown = (e) => e.preventDefault();
		b.onclick = (e) => {
			e.preventDefault();
			e.stopPropagation();
			action();
		};
	};
	button("pencil", t.edit, onEdit);
	button("external-link", t.openInBrowser, () => window.open(url, "_blank"));
	button("copy", t.copyLink, () => {
		navigator.clipboard.writeText(url).then(
			() => new Notice(t.linkCopied),
			() => new Notice(t.copyFailed)
		);
	});

	if (plugin.needsFetch(url)) {
		void plugin.ensure(url).then((changed) => {
			if (changed) renderCard(plugin, el, link, onEdit);
		});
	}
}

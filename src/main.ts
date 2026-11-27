import {
	App,
	Editor,
	MarkdownPostProcessorContext,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import { renderCard } from "./card";
import { cardsExtension, refreshEffect } from "./editor";
import { fetchIcon, fetchImageBlobUrl, fetchMeta, Limiter, LinkMeta } from "./fetch";
import { t } from "./i18n";
import { LinkLine, originOf, parseLinkLine } from "./parse";

type Mode = "minimal" | "full" | "site";
type IconSource = "direct" | "google" | "duckduckgo" | "none";

interface Settings {
	mode: Mode;
	showImage: boolean;
	iconSource: IconSource;
	ttlDays: number;
	livePreview: boolean;
	readingView: boolean;
	collapseOnCursor: boolean;
}

interface IconEntry {
	data: string | null;
	fetchedAt: number;
}

/** Only settings are written to disk. Link data lives in memory and is gone when Obsidian closes. */
interface PluginData {
	settings: Settings;
}

interface MemoryCache {
	meta: Record<string, LinkMeta>;
	icons: Record<string, IconEntry>;
}

const DEFAULT_SETTINGS: Settings = {
	mode: "minimal",
	showImage: false,
	iconSource: "direct",
	ttlDays: 7,
	livePreview: true,
	readingView: true,
	collapseOnCursor: false,
};

const DAY = 24 * 60 * 60 * 1000;
const ICON_TTL = 30 * DAY;
const RETRY_AFTER_ERROR = 15 * 60 * 1000;
const MAX_META_ENTRIES = 3000;

export default class QuickLinkCardsPlugin extends Plugin {
	data!: PluginData;
	settings!: Settings;
	cache: MemoryCache = { meta: {}, icons: {} };
	/** Bumped to force every card widget to re-render. */
	version = 0;
	/** Live Preview line whose source was opened with the pencil button. */
	editingLine: number | null = null;

	private limiter = new Limiter(4);
	private inflight = new Map<string, Promise<boolean>>();
	/** Images downloaded by the plugin itself, as in-memory blob: URLs. */
	private imageBlobs = new Map<string, Promise<string | null>>();
	private iconInflight = new Map<string, Promise<void>>();

	async onload() {
		const saved = ((await this.loadData()) ?? {}) as Partial<PluginData> & { meta?: unknown; icons?: unknown };
		this.data = { settings: { ...DEFAULT_SETTINGS, ...(saved.settings ?? {}) } };
		this.settings = this.data.settings;
		// Older versions stored the link cache in data.json – drop it.
		if (saved.meta || saved.icons) await this.saveData(this.data);

		this.registerEditorExtension(cardsExtension(this));
		this.registerMarkdownPostProcessor((el, ctx) => this.processReading(el, ctx));
		this.addSettingTab(new QuickLinkCardsSettingTab(this.app, this));
		this.addCommand({
			id: "refresh-current-note",
			name: t.cmdRefresh,
			callback: () => void this.refreshCurrentNote(),
		});
	}

	onunload() {
		this.cache = { meta: {}, icons: {} };
		this.releaseImageBlobs();
	}

	// ----- cache -----

	getMeta(url: string): LinkMeta | undefined {
		return this.cache.meta[url];
	}

	private iconKey(url: string): string | null {
		if (this.settings.iconSource === "none") return null;
		const origin = originOf(url);
		return origin ? `${this.settings.iconSource}|${origin}` : null;
	}

	/** Fallback for preview images a CDN refuses to show directly (hotlink protection). */
	proxiedImage(imageUrl: string, pageUrl: string): Promise<string | null> {
		let p = this.imageBlobs.get(imageUrl);
		if (!p) {
			p = this.limiter.run(() => fetchImageBlobUrl(imageUrl, pageUrl));
			this.imageBlobs.set(imageUrl, p);
		}
		return p;
	}

	private releaseImageBlobs() {
		for (const p of this.imageBlobs.values()) void p.then((u) => u && URL.revokeObjectURL(u));
		this.imageBlobs.clear();
	}

	getIconSrc(url: string): string | undefined {
		const key = this.iconKey(url);
		return (key && this.cache.icons[key]?.data) || undefined;
	}

	private metaStale(url: string): boolean {
		const m = this.cache.meta[url];
		if (!m) return true;
		const ttl = m.error || m.poor ? RETRY_AFTER_ERROR : this.settings.ttlDays * DAY;
		return Date.now() - m.fetchedAt > ttl;
	}

	private iconStale(key: string): boolean {
		const i = this.cache.icons[key];
		if (!i) return true;
		return Date.now() - i.fetchedAt > (i.data ? ICON_TTL : RETRY_AFTER_ERROR);
	}

	needsFetch(url: string): boolean {
		if (this.settings.mode !== "minimal" && this.metaStale(url)) return true;
		const key = this.iconKey(url);
		return !!key && this.iconStale(key);
	}

	/** Fetches whatever is missing for `url`. Resolves to true when something changed. */
	ensure(url: string): Promise<boolean> {
		const running = this.inflight.get(url);
		if (running) return running;
		const p = this.limiter
			.run(() => this.doEnsure(url))
			.catch(() => false)
			.finally(() => this.inflight.delete(url));
		this.inflight.set(url, p);
		return p;
	}

	private async doEnsure(url: string): Promise<boolean> {
		let changed = false;
		if (this.settings.mode !== "minimal" && this.metaStale(url)) {
			this.cache.meta[url] = await fetchMeta(url);
			changed = true;
		}
		const key = this.iconKey(url);
		if (key && this.iconStale(key)) {
			let p = this.iconInflight.get(key);
			if (!p) {
				p = this.loadIcon(url, key).finally(() => this.iconInflight.delete(key));
				this.iconInflight.set(key, p);
			}
			await p;
			changed = true;
		}
		if (changed) this.pruneCache();
		return changed;
	}

	private async loadIcon(url: string, key: string): Promise<void> {
		const u = new URL(url);
		let data: string | null = null;
		switch (this.settings.iconSource) {
			case "google":
				data = await fetchIcon(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(u.hostname)}&sz=64`);
				break;
			case "duckduckgo":
				data = await fetchIcon(`https://icons.duckduckgo.com/ip3/${u.hostname}.ico`);
				break;
			case "direct": {
				const declared = this.cache.meta[url]?.icon;
				if (declared) data = await fetchIcon(declared);
				if (!data) data = await fetchIcon(`${u.origin}/favicon.ico`);
				if (!data && !declared) {
					const meta = await fetchMeta(url);
					if (!meta.error) this.cache.meta[url] = meta;
					if (meta.icon) data = await fetchIcon(meta.icon);
				}
				break;
			}
		}
		this.cache.icons[key] = { data, fetchedAt: Date.now() };
	}

	private pruneCache() {
		const entries = Object.entries(this.cache.meta);
		if (entries.length <= MAX_META_ENTRIES) return;
		entries.sort((a, b) => b[1].fetchedAt - a[1].fetchedAt);
		this.cache.meta = Object.fromEntries(entries.slice(0, MAX_META_ENTRIES));
	}

	clearCache() {
		this.cache = { meta: {}, icons: {} };
		this.releaseImageBlobs();
		this.refreshAll();
	}

	async saveSettings() {
		await this.saveData(this.data);
		this.refreshAll();
	}

	refreshAll() {
		this.version++;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) return;
			view.previewMode.rerender(true);
			const cm = (view.editor as Editor & { cm?: EditorView }).cm;
			cm?.dispatch({ effects: refreshEffect.of(null) });
		});
	}

	private async refreshCurrentNote() {
		const file = this.app.workspace.getActiveFile();
		if (!file) return;
		const text = await this.app.vault.cachedRead(file);
		let count = 0;
		for (const line of text.split("\n")) {
			const link = parseLinkLine(line);
			if (!link) continue;
			delete this.cache.meta[link.url];
			const key = this.iconKey(link.url);
			if (key) delete this.cache.icons[key];
			count++;
		}
		this.refreshAll();
		new Notice(count ? t.refreshing(count) : t.noCards);
	}

	// ----- Reading view -----

	private processReading(el: HTMLElement, ctx: MarkdownPostProcessorContext) {
		if (!this.settings.readingView) return;
		el.querySelectorAll("p").forEach((p) => {
			if (p.closest("li, table, .qlc-card")) return;

			// Lines that follow each other without a blank line end up in one <p>, separated by <br>.
			// Split the paragraph into those lines and turn every line that is a lone link into a card.
			const lines: ChildNode[][] = [[]];
			for (const node of Array.from(p.childNodes)) {
				if (node.nodeName === "BR") lines.push([]);
				else lines[lines.length - 1].push(node);
			}
			const links = lines.map(loneLink);
			if (!links.some(Boolean)) return;

			const parts: HTMLElement[] = [];
			let textPara: HTMLElement | null = null;
			lines.forEach((nodes, i) => {
				const link = links[i];
				if (link) {
					textPara = null;
					const card = createDiv();
					parts.push(card);
					renderCard(this, card, link, () => void this.editFromReading(card, el, ctx, link.url));
					return;
				}
				if (!nodes.some((n) => n.textContent?.trim() || n.nodeType !== Node.TEXT_NODE)) return;
				if (textPara) textPara.appendChild(createEl("br"));
				else parts.push((textPara = createEl("p")));
				for (const n of nodes) textPara.appendChild(n);
			});
			p.replaceWith(...parts);
		});
	}

	private async editFromReading(card: HTMLElement, section: HTMLElement, ctx: MarkdownPostProcessorContext, url: string) {
		let lineNo: number | undefined;
		const info = ctx.getSectionInfo(section);
		if (info) {
			const lines = info.text.split("\n");
			for (let i = info.lineStart; i <= info.lineEnd; i++) {
				if (parseLinkLine(lines[i] ?? "")?.url === url) {
					lineNo = i;
					break;
				}
			}
		}

		const leaf = this.app.workspace.getLeavesOfType("markdown").find((l) => l.view.containerEl.contains(card));
		if (leaf && leaf.view instanceof MarkdownView && leaf.view.file?.path === ctx.sourcePath) {
			const view = leaf.view;
			if (view.getMode() === "preview") {
				const state = leaf.getViewState();
				await leaf.setViewState({ ...state, state: { ...state.state, mode: "source" } });
			}
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
			if (lineNo !== undefined) moveCursorToLineEnd(view.editor, lineNo);
			return;
		}

		const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
		if (!(file instanceof TFile)) return;
		const newLeaf = this.app.workspace.getLeaf(false);
		await newLeaf.openFile(file, { state: { mode: "source" }, active: true });
		if (lineNo !== undefined && newLeaf.view instanceof MarkdownView) moveCursorToLineEnd(newLeaf.view.editor, lineNo);
	}
}

/** The link of a rendered line that contains nothing but one external http(s) link. */
function loneLink(nodes: ChildNode[]): LinkLine | null {
	const meaningful = nodes.filter((n) => !(n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()));
	if (!meaningful.length || meaningful[0].nodeName !== "A") return null;
	const a = meaningful[0] as HTMLAnchorElement;
	if (!a.classList.contains("external-link")) return null;
	let href = a.getAttribute("href");
	if (!href || !/^https?:\/\//i.test(href)) return null;

	// Autolinks leave trailing punctuation outside the link: "https://site/x/_" renders as <a>…/x/</a>"_".
	// Accept such a line when the leftover text is glued to the link and is just a short tail.
	if (meaningful.length > 2) return null;
	if (meaningful.length === 2) {
		const tail = meaningful[1];
		if (tail.nodeType !== Node.TEXT_NODE || tail !== a.nextSibling) return null;
		const raw = tail.textContent ?? "";
		const tailText = raw.trimEnd();
		if (!tailText || /\s/.test(tailText) || tailText.length > 3 || !/^[_.,:!?*~)]+$/.test(tailText)) return null;
		if (a.textContent?.trim() !== href) return null; // only for bare URLs, not [text](url)
		href += tailText;
		return { url: href };
	}

	const label = a.textContent?.trim();
	let decoded = label;
	try {
		decoded = label ? decodeURI(label) : label;
	} catch {
		decoded = label;
	}
	let hrefDecoded = href;
	try {
		hrefDecoded = decodeURI(href);
	} catch {
		hrefDecoded = href;
	}
	const isBare = !label || label === href || decoded === hrefDecoded || label === hrefDecoded;
	return { url: href, text: isBare ? undefined : label };
}

function moveCursorToLineEnd(editor: Editor, line: number) {
	window.setTimeout(() => {
		const ch = editor.getLine(line)?.length ?? 0;
		editor.setCursor({ line, ch });
		editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch } }, true);
		editor.focus();
	}, 30);
}

class QuickLinkCardsSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: QuickLinkCardsPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl)
			.setName(t.modeName)
			.setDesc(t.modeDesc)
			.addDropdown((d) =>
				d
					.addOptions({ minimal: t.modeMinimal, full: t.modeFull, site: t.modeSite })
					.setValue(s.mode)
					.onChange(async (v) => {
						s.mode = v as Mode;
						await this.plugin.saveSettings();
						this.display();
					})
			);

		new Setting(containerEl)
			.setName(t.imageName)
			.setDesc(t.imageDesc)
			.setDisabled(s.mode === "minimal")
			.addToggle((tg) =>
				tg.setValue(s.showImage).onChange(async (v) => {
					s.showImage = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t.iconName)
			.setDesc(t.iconDesc)
			.addDropdown((d) =>
				d
					.addOptions({ direct: t.iconDirect, google: "Google", duckduckgo: "DuckDuckGo", none: t.iconNone })
					.setValue(s.iconSource)
					.onChange(async (v) => {
						s.iconSource = v as IconSource;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName(t.livePreviewName).addToggle((tg) =>
			tg.setValue(s.livePreview).onChange(async (v) => {
				s.livePreview = v;
				await this.plugin.saveSettings();
			})
		);

		new Setting(containerEl)
			.setName(t.collapseName)
			.setDesc(t.collapseDesc)
			.addToggle((tg) =>
				tg.setValue(s.collapseOnCursor).onChange(async (v) => {
					s.collapseOnCursor = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName(t.readingName).addToggle((tg) =>
			tg.setValue(s.readingView).onChange(async (v) => {
				s.readingView = v;
				await this.plugin.saveSettings();
			})
		);

		const links = Object.keys(this.plugin.cache.meta).length;
		const icons = Object.keys(this.plugin.cache.icons).length;
		new Setting(containerEl)
			.setName(t.cacheName)
			.setDesc(t.cacheDesc(links, icons))
			.addButton((b) =>
				b
					.setButtonText(t.cacheClear)
					.setWarning()
					.onClick(() => {
						this.plugin.clearCache();
						new Notice(t.cacheCleared);
						this.display();
					})
			);
	}
}

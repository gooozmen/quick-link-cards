import {
	App,
	Editor,
	EditorTransaction,
	MarkdownPostProcessorContext,
	MarkdownView,
	Menu,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import { CanvasCards } from "./canvas";
import { CardOptions, faviconCandidates, renderCard } from "./card";
import {
	cleanText,
	cleanUrl,
	CleanOptions,
	findShareUrls,
	makeCleanOptions,
	resolveShareUrl,
	splitUrlTrailing,
	URL_IN_TEXT,
} from "./clean";
import { cardsExtension, refreshAnnotation } from "./editor";
import { fetchImageBlobUrl, fetchMeta, LinkMeta } from "./fetch";
import { t, tn } from "./i18n";
import { cacheKeyOf, isMetaUrl, LinkLine, parseLinkLine, safeDecodeURI } from "./util";

type Mode = "minimal" | "full" | "site";
type IconSource = "direct" | "google" | "duckduckgo" | "none";

interface Settings {
	mode: Mode;
	showImage: boolean;
	iconSource: IconSource;
	livePreview: boolean;
	readingView: boolean;
	collapseOnCursor: boolean;
	canvasCards: boolean;
	youtubeCanvasEmbed: boolean;
	cleanLinks: boolean;
	cleanOnPaste: boolean;
	expandShareLinks: boolean;
	cleanExtra: string;
	cleanKeep: string;
	threadsPasteInsert: boolean;
}

const DEFAULT_SETTINGS: Settings = {
	mode: "full",
	showImage: true,
	iconSource: "direct",
	livePreview: true,
	readingView: true,
	collapseOnCursor: false,
	canvasCards: true,
	youtubeCanvasEmbed: false,
	cleanLinks: true,
	cleanOnPaste: true,
	expandShareLinks: true,
	cleanExtra: "",
	cleanKeep: "",
	threadsPasteInsert: false,
};

const META_TTL = 24 * 60 * 60 * 1000;
/** Failed or empty results are retried after 15 minutes. */
const FAIL_TTL = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1000;
const MAX_PARALLEL = 6;

class Limiter {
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

export default class QuickLinkCardsPlugin extends Plugin {
	settings!: Settings;
	/** Bumped to force every card widget to re-render. */
	version = 0;
	/** Live Preview line whose source was opened with the pencil button. */
	editingLine: number | null = null;
	/** Set by the editor extension. */
	endDrag: () => void = () => {};

	/** Link metadata – in memory only, gone when Obsidian closes. */
	private cache = new Map<string, LinkMeta>();
	private inflight = new Map<string, Promise<boolean>>();
	/** Images downloaded by the plugin itself (hotlink-protected CDNs), as blob: URLs. */
	private imageBlobs = new Map<string, Promise<string | null>>();
	private limiter = new Limiter(MAX_PARALLEL);
	private imageLimiter = new Limiter(MAX_PARALLEL);
	/** Metadata is fetched only for cards on (or near) the screen. */
	private visibility: IntersectionObserver | null = null;
	private onVisible = new WeakMap<Element, () => void>();
	private canvas!: CanvasCards;

	async onload() {
		const saved = ((await this.loadData()) ?? {}) as { settings?: Partial<Settings>; cache?: unknown; meta?: unknown };
		this.settings = { ...DEFAULT_SETTINGS, ...(saved.settings ?? {}) };
		// Older versions stored a link cache in data.json – keep only the settings.
		if (saved.cache || saved.meta) await this.saveSettings(false);

		this.addSettingTab(new QuickLinkCardsSettingTab(this.app, this));

		this.registerMarkdownPostProcessor((el, ctx) => this.processReading(el, ctx));

		this.registerEditorExtension(cardsExtension(this));
		const endDrag = () => this.endDrag();
		this.registerDomEvent(activeDocument, "mouseup", endDrag);
		this.registerDomEvent(activeDocument, "touchend", endDrag);
		// iOS sends only touchcancel when the system takes over a gesture.
		this.registerDomEvent(activeDocument, "touchcancel", endDrag);

		this.canvas = new CanvasCards(this);
		this.canvas.start();

		this.setupCleanLinks();

		this.addCommand({
			id: "refresh-current-note",
			name: t("Refresh link previews in current note"),
			callback: () => void this.refreshCurrentNote(),
		});
		this.addCommand({
			id: "clear-cache",
			name: t("Clear link card cache"),
			callback: () => {
				this.clearCache();
				new Notice(t("Link card cache cleared"));
			},
		});
	}

	onunload() {
		this.visibility?.disconnect();
		this.cache.clear();
		this.releaseImageBlobs();
	}

	// ===== metadata cache (memory only) =====

	getMeta(url: string): LinkMeta | undefined {
		return this.cache.get(cacheKeyOf(url));
	}

	get cacheSize(): number {
		return this.cache.size;
	}

	needsFetch(url: string): boolean {
		if (this.settings.mode === "minimal") return false;
		const m = this.cache.get(cacheKeyOf(url));
		if (!m) return true;
		const ttl = m.error || m.poor ? FAIL_TTL : META_TTL;
		return Date.now() - m.fetchedAt > ttl;
	}

	/** Fetches metadata if needed. Resolves to true when the cache changed. */
	ensure(url: string): Promise<boolean> {
		const key = cacheKeyOf(url);
		const running = this.inflight.get(key);
		if (running) return running;
		const p = this.limiter
			.run(async () => {
				if (!this.needsFetch(url)) return false;
				const meta = await fetchMeta(isMetaUrl(url) ? key : url);
				this.cache.set(key, meta);
				this.pruneCache();
				return true;
			})
			.catch(() => false)
			.finally(() => this.inflight.delete(key));
		this.inflight.set(key, p);
		return p;
	}

	private pruneCache() {
		if (this.cache.size <= MAX_CACHE_ENTRIES) return;
		const oldest = Array.from(this.cache.entries())
			.sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
			.slice(0, this.cache.size - MAX_CACHE_ENTRIES);
		for (const [k] of oldest) this.cache.delete(k);
	}

	/** Runs `cb` once `el` is on screen or about to scroll into view. */
	whenVisible(el: HTMLElement, cb: () => void) {
		if (typeof IntersectionObserver === "undefined") {
			cb();
			return;
		}
		if (!this.visibility) {
			this.visibility = new IntersectionObserver(
				(entries) => {
					for (const e of entries) {
						if (!e.isIntersecting) continue;
						this.visibility?.unobserve(e.target);
						const fn = this.onVisible.get(e.target);
						this.onVisible.delete(e.target);
						fn?.();
					}
				},
				{ rootMargin: "800px 0px" }
			);
		}
		this.onVisible.set(el, cb);
		this.visibility.observe(el);
	}

	iconCandidates(url: string, declared?: string): string[] {
		return faviconCandidates(this.settings.iconSource, url, declared);
	}

	/** Fallback for preview images a CDN refuses to show directly. */
	proxiedImage(imageUrl: string, pageUrl: string): Promise<string | null> {
		let p = this.imageBlobs.get(imageUrl);
		if (!p) {
			p = this.imageLimiter.run(() => fetchImageBlobUrl(imageUrl, pageUrl));
			this.imageBlobs.set(imageUrl, p);
		}
		return p;
	}

	private releaseImageBlobs() {
		for (const p of this.imageBlobs.values()) void p.then((u) => u && URL.revokeObjectURL(u));
		this.imageBlobs.clear();
	}

	clearCache() {
		this.cache.clear();
		this.releaseImageBlobs();
		this.refreshAll();
	}

	// ===== re-rendering =====

	refreshEditors() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) return;
			const cm = (view.editor as Editor & { cm?: EditorView }).cm;
			try {
				cm?.dispatch({ annotations: refreshAnnotation.of(true) });
			} catch {
				// editor gone
			}
		});
	}

	refreshAll() {
		this.version++;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) leaf.view.previewMode.rerender(true);
		});
		this.refreshEditors();
		this.canvas?.refresh();
	}

	async saveSettings(rerender = true) {
		await this.saveData({ settings: this.settings });
		if (rerender) this.refreshAll();
	}

	private async refreshCurrentNote() {
		const file = this.app.workspace.getActiveFile();
		if (!file) return;
		const text = await this.app.vault.cachedRead(file);
		let count = 0;
		for (const line of text.split("\n")) {
			const link = parseLinkLine(line);
			if (!link) continue;
			this.cache.delete(cacheKeyOf(link.url));
			count++;
		}
		this.refreshAll();
		new Notice(count ? t("Refreshing previews: {{n}}", { n: count }) : t("This note has no link cards"));
	}

	// ===== Reading view =====

	private processReading(el: HTMLElement, ctx: MarkdownPostProcessorContext) {
		if (!this.settings.readingView) return;
		el.querySelectorAll("p").forEach((p) => {
			if (p.closest("li, table, blockquote, .callout, .qlc-card")) return;

			// Lines without a blank line between them end up in one <p>, separated by <br>.
			// Split the paragraph into those lines and turn every lone-link line into a card.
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
					renderCard(this, card, link, {
						sourcePath: ctx.sourcePath,
						onEdit: () => void this.editFromReading(card, el, ctx, link.url),
					});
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
				const l = parseLinkLine(lines[i] ?? "");
				if (l && (l.url === url || safeDecodeURI(l.url) === safeDecodeURI(url))) {
					lineNo = i;
					break;
				}
			}
		}

		const select = (editor: Editor) => {
			if (lineNo === undefined) return;
			const line = lineNo;
			window.setTimeout(() => {
				const ch = editor.getLine(line)?.length ?? 0;
				editor.setSelection({ line, ch: 0 }, { line, ch });
				editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch } }, true);
				editor.focus();
			}, 30);
		};

		const leaf = this.app.workspace.getLeavesOfType("markdown").find((l) => l.view.containerEl.contains(card));
		if (leaf && leaf.view instanceof MarkdownView && leaf.view.file?.path === ctx.sourcePath) {
			const view = leaf.view;
			if (view.getMode() === "preview") {
				const state = leaf.getViewState();
				await leaf.setViewState({ ...state, state: { ...state.state, mode: "source" } });
			}
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
			if (lineNo !== undefined) this.editingLine = lineNo + 1;
			select(view.editor);
			return;
		}

		const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
		if (!(file instanceof TFile)) return;
		const newLeaf = this.app.workspace.getLeaf(false);
		await newLeaf.openFile(file, { state: { mode: "source" }, active: true });
		if (newLeaf.view instanceof MarkdownView) {
			if (lineNo !== undefined) this.editingLine = lineNo + 1;
			select(newLeaf.view.editor);
		}
	}

	// ===== clean links =====

	cleanOptions(): CleanOptions {
		return makeCleanOptions(this.settings.cleanExtra, this.settings.cleanKeep);
	}

	private setupCleanLinks() {
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				if (this.settings.cleanLinks) this.buildCleanMenu(menu, editor);
			})
		);
		this.registerEvent(this.app.workspace.on("editor-paste", (evt, editor) => this.onPaste(evt, editor)));

		this.addCommand({
			id: "clean-links",
			name: t("Clean tracking links in this note"),
			editorCallback: (editor) => this.cleanWholeNote(editor),
		});
		this.addCommand({
			id: "restore-share-links",
			name: t("Restore share links in this note"),
			editorCallback: (editor) => {
				const all = findShareUrls(editor.getValue());
				if (!all.length) {
					new Notice(t("No share links found"));
					return;
				}
				void this.restoreInEditor(editor, all);
			},
		});
	}

	/** Only adds items when there is something to do. */
	private buildCleanMenu(menu: Menu, editor: Editor) {
		const opt = this.cleanOptions();
		const sel = editor.getSelection();
		let added = false;

		if (sel) {
			const r = cleanText(sel, opt);
			if (r.count) {
				added = true;
				menu.addItem((i) =>
					i
						.setTitle(t("Clean links in selection ({{n}})", { n: r.count }))
						.setIcon("eraser")
						.onClick(() => {
							editor.replaceSelection(r.text);
							new Notice(tn(r.count, "Cleaned {{n}} link", "Cleaned {{n}} links"));
						})
				);
			}
		} else {
			const hit = this.linkAtCursor(editor, opt);
			if (hit) {
				added = true;
				menu.addItem((i) =>
					i
						.setTitle(t("Clean this link"))
						.setIcon("eraser")
						.onClick(() => {
							editor.replaceRange(hit.cleaned, { line: hit.line, ch: hit.from }, { line: hit.line, ch: hit.to });
							new Notice(tn(1, "Cleaned {{n}} link", "Cleaned {{n}} links"));
						})
				);
			}
		}

		const whole = cleanText(editor.getValue(), opt);
		if (whole.count && (!added || whole.count > 1)) {
			menu.addItem((i) =>
				i
					.setTitle(t("Clean all links in this note ({{n}})", { n: whole.count }))
					.setIcon("eraser")
					.onClick(() => this.cleanWholeNote(editor))
			);
		}

		if (this.settings.expandShareLinks) {
			const scope = sel || editor.getLine(editor.getCursor().line) || "";
			const here = findShareUrls(scope);
			if (here.length) {
				menu.addItem((i) =>
					i
						.setTitle(t("Restore original URL (needs network)"))
						.setIcon("unfold-horizontal")
						.onClick(() => void this.restoreInEditor(editor, here))
				);
			}
			const all = findShareUrls(editor.getValue());
			if (all.length > here.length) {
				menu.addItem((i) =>
					i
						.setTitle(t("Restore all share links in this note ({{n}})", { n: all.length }))
						.setIcon("unfold-horizontal")
						.onClick(() => void this.restoreInEditor(editor, all))
				);
			}
		}
	}

	private linkAtCursor(editor: Editor, opt: CleanOptions) {
		const cur = editor.getCursor();
		const line = editor.getLine(cur.line) || "";
		const re = new RegExp(URL_IN_TEXT.source, "gi");
		let m: RegExpExecArray | null;
		while ((m = re.exec(line)) !== null) {
			const [url, tail] = splitUrlTrailing(m[0]);
			const from = m.index;
			const to = from + url.length;
			if (cur.ch < from || cur.ch > to + tail.length) continue;
			const cleaned = cleanUrl(url, opt);
			if (cleaned === url) return null;
			return { line: cur.line, from, to, cleaned };
		}
		return null;
	}

	private cleanWholeNote(editor: Editor) {
		const opt = this.cleanOptions();
		const changes: EditorTransaction["changes"] = [];
		let count = 0;
		for (let ln = 0; ln < editor.lineCount(); ln++) {
			const src = editor.getLine(ln);
			if (src.indexOf("http") < 0) continue;
			const r = cleanText(src, opt);
			if (!r.count) continue;
			count += r.count;
			changes.push({ from: { line: ln, ch: 0 }, to: { line: ln, ch: src.length }, text: r.text });
		}
		if (!changes.length) {
			new Notice(t("No tracking parameters found"));
			return;
		}
		editor.transaction({ changes });
		new Notice(tn(count, "Cleaned {{n}} link", "Cleaned {{n}} links"));
	}

	private async restoreInEditor(editor: Editor, shares: string[]) {
		const opt = this.cleanOptions();
		const pairs: [string, string][] = [];
		for (const s of shares) {
			const full = await resolveShareUrl(s, opt);
			if (full && full !== s) pairs.push([s, full]);
		}
		if (!pairs.length) return;

		const changes: EditorTransaction["changes"] = [];
		let n = 0;
		for (let ln = 0; ln < editor.lineCount(); ln++) {
			const src = editor.getLine(ln);
			if (src.indexOf("/share/") < 0) continue;
			let next = src;
			for (const [s, full] of pairs) {
				if (next.indexOf(s) < 0) continue;
				n += next.split(s).length - 1;
				next = next.split(s).join(full);
			}
			if (next !== src) changes.push({ from: { line: ln, ch: 0 }, to: { line: ln, ch: src.length }, text: next });
		}
		if (!changes.length) return;
		editor.transaction({ changes });
		new Notice(tn(n, "Restored {{n}} share link", "Restored {{n}} share links"));
	}

	/**
	 * Paste: strip tracking parameters, restore share links, optionally insert Threads post text.
	 * Left alone: pastes already handled by others, files/images, and rich HTML that isn't a bare URL.
	 */
	private onPaste(evt: ClipboardEvent, editor: Editor) {
		const s = this.settings;
		if (evt.defaultPrevented) return;
		const cd = evt.clipboardData;
		if (!cd || (cd.files && cd.files.length)) return;
		const text = cd.getData("text/plain");
		if (!text || text.indexOf("http") < 0) return;
		const isBareUrl = /^\s*https?:\/\/\S+\s*$/.test(text);

		if (s.threadsPasteInsert && isBareUrl && isMetaUrl(text.trim())) {
			const url = text.trim();
			window.setTimeout(() => {
				void (async () => {
					await this.ensure(url);
					const meta = this.getMeta(url);
					if (!meta?.description) return;
					const cur = editor.getCursor();
					editor.replaceRange("\n" + meta.description, { line: cur.line, ch: editor.getLine(cur.line).length });
				})();
			}, 100);
		}

		if (!s.cleanLinks || !s.cleanOnPaste) return;
		if (Array.from(cd.types || []).includes("text/html") && !isBareUrl) return;
		const r = cleanText(text, this.cleanOptions());
		const shares = s.expandShareLinks ? findShareUrls(r.text) : [];
		if (!r.count && !shares.length) return;

		evt.preventDefault();
		editor.replaceSelection(r.text);
		if (r.count) new Notice(tn(r.count, "Cleaned {{n}} link on paste", "Cleaned {{n}} links on paste"));
		// Share links need the network: paste first, swap in place once resolved.
		if (shares.length) void this.restoreInEditor(editor, shares);
	}

	/** Writes a cleaned URL back: through the editor in Live Preview, into the file otherwise. */
	async applyCleanToSource(url: string, cleaned: string, opts: CardOptions) {
		if (opts.lpView && opts.lpContainer) {
			try {
				const view = opts.lpView;
				const line = view.state.doc.lineAt(view.posAtDOM(opts.lpContainer));
				const next = line.text.split(url).join(cleaned);
				if (next !== line.text) {
					view.dispatch({ changes: { from: line.from, to: line.to, insert: next } });
					new Notice(tn(1, "Cleaned {{n}} link", "Cleaned {{n}} links"));
					return;
				}
			} catch {
				// fall through to rewriting the file
			}
		}
		const path = opts.sourcePath || this.app.workspace.getActiveFile()?.path;
		const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
		if (!(file instanceof TFile)) {
			new Notice(t("Could not locate the source note"));
			return;
		}
		try {
			await this.app.vault.process(file, (data) => data.split(url).join(cleaned));
			new Notice(tn(1, "Cleaned {{n}} link", "Cleaned {{n}} links"));
		} catch (e) {
			new Notice(t("Clean failed: {{msg}}", { msg: (e as Error).message }));
		}
	}
}

/** The link of a rendered line that contains nothing but one external http(s) link. */
function loneLink(nodes: ChildNode[]): LinkLine | null {
	const meaningful = nodes.filter((n) => !(n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()));
	if (!meaningful.length || meaningful.length > 2 || meaningful[0].nodeName !== "A") return null;
	const a = meaningful[0] as HTMLAnchorElement;
	if (!a.classList.contains("external-link")) return null;
	const href = a.getAttribute("href");
	if (!href || !/^https?:\/\//i.test(href)) return null;
	const label = a.textContent?.trim() ?? "";
	const isBare = !label || label === href || safeDecodeURI(label) === safeDecodeURI(href);

	// Autolinks leave trailing punctuation outside the link: "https://site/x/_" renders as <a>…/x/</a>"_".
	if (meaningful.length === 2) {
		const tail = meaningful[1];
		if (!isBare || tail.nodeType !== Node.TEXT_NODE || tail !== a.nextSibling) return null;
		const tailText = (tail.textContent ?? "").trimEnd();
		if (!/^[_.,:!?*~)]{1,3}$/.test(tailText)) return null;
		return { url: href + tailText };
	}
	return { url: href, text: isBare ? undefined : label };
}

class QuickLinkCardsSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: QuickLinkCardsPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();
		const save = (rerender = true) => this.plugin.saveSettings(rerender);

		new Setting(containerEl)
			.setName(t("Display mode"))
			.setDesc(
				t(
					"Minimal: favicon and address, almost no network requests. Full: title, description and address. Site data: only what the site returned, without the address."
				)
			)
			.addDropdown((d) =>
				d
					.addOptions({ minimal: t("Minimal"), full: t("Full"), site: t("Site data only") })
					.setValue(s.mode)
					.onChange(async (v) => {
						s.mode = v as Mode;
						await save();
						this.display();
					})
			);

		new Setting(containerEl)
			.setName(t("Show site image"))
			.setDesc(t("Works in Full and Site data modes. The image is shown above the card, uncropped."))
			.setDisabled(s.mode === "minimal")
			.addToggle((tg) =>
				tg.setValue(s.showImage).onChange(async (v) => {
					s.showImage = v;
					await save();
				})
			);

		new Setting(containerEl)
			.setName(t("Favicon source"))
			.setDesc(
				t(
					"Directly: requests go only to the linked site. Google and DuckDuckGo are more reliable but learn the list of domains in your notes."
				)
			)
			.addDropdown((d) =>
				d
					.addOptions({
						direct: t("Directly from the site"),
						google: "Google",
						duckduckgo: "DuckDuckGo",
						none: t("Don't load (globe icon)"),
					})
					.setValue(s.iconSource)
					.onChange(async (v) => {
						s.iconSource = v as IconSource;
						await save();
					})
			);

		new Setting(containerEl).setName(t("Cards in Live Preview")).addToggle((tg) =>
			tg.setValue(s.livePreview).onChange(async (v) => {
				s.livePreview = v;
				await save();
			})
		);

		new Setting(containerEl)
			.setName(t("Collapse card when the cursor is on its line"))
			.setDesc(t("Off: the card stays visible; use the pencil button to edit the link text."))
			.addToggle((tg) =>
				tg.setValue(s.collapseOnCursor).onChange(async (v) => {
					s.collapseOnCursor = v;
					await save();
				})
			);

		new Setting(containerEl).setName(t("Cards in Reading view")).addToggle((tg) =>
			tg.setValue(s.readingView).onChange(async (v) => {
				s.readingView = v;
				await save();
			})
		);

		new Setting(containerEl)
			.setName(t("Cards in Canvas"))
			.setDesc(t("Replace link nodes on canvases with cards."))
			.addToggle((tg) =>
				tg.setValue(s.canvasCards).onChange(async (v) => {
					s.canvasCards = v;
					await save();
					new Notice(t("Reopen open canvases to apply this setting."));
				})
			);

		new Setting(containerEl)
			.setName(t("Embed YouTube in Canvas"))
			.setDesc(t("Keep the native embedded player for YouTube links on Canvas instead of showing a card."))
			.addToggle((tg) =>
				tg.setValue(s.youtubeCanvasEmbed).onChange(async (v) => {
					s.youtubeCanvasEmbed = v;
					await save(false);
					new Notice(t("Reopen open canvases to apply this setting."));
				})
			);

		new Setting(containerEl)
			.setName(t("Cache"))
			.setDesc(
				t("Kept in memory only and cleared when Obsidian closes. Nothing is saved to disk. Links: {{links}}", {
					links: this.plugin.cacheSize,
				})
			)
			.addButton((b) =>
				b
					.setButtonText(t("Clear"))
					.setWarning()
					.onClick(() => {
						this.plugin.clearCache();
						new Notice(t("Link card cache cleared"));
						this.display();
					})
			);

		new Setting(containerEl).setName(t("Clean links")).setHeading();

		new Setting(containerEl)
			.setName(t("Enable clean links"))
			.setDesc(
				t(
					"Strips tracking parameters (utm_*, fbclid, igsh, gclid, si…) from URLs. Functional parameters like YouTube's ?v= are kept."
				)
			)
			.addToggle((tg) =>
				tg.setValue(s.cleanLinks).onChange(async (v) => {
					s.cleanLinks = v;
					await save(false);
					this.display();
				})
			);

		if (s.cleanLinks) {
			new Setting(containerEl)
				.setName(t("Clean links on paste"))
				.setDesc(
					t("Strips tracking parameters the moment you paste a link. Rich content copied from a web page is left alone.")
				)
				.addToggle((tg) =>
					tg.setValue(s.cleanOnPaste).onChange(async (v) => {
						s.cleanOnPaste = v;
						await save(false);
					})
				);

			new Setting(containerEl)
				.setName(t("Restore Threads / Instagram share links"))
				.setDesc(
					t(
						"Links like threads.com/share/XXXX hide the tracking code in the path; the real post URL can only be asked from the site. This is the only part of clean links that uses the network."
					)
				)
				.addToggle((tg) =>
					tg.setValue(s.expandShareLinks).onChange(async (v) => {
						s.expandShareLinks = v;
						await save(false);
					})
				);

			new Setting(containerEl)
				.setName(t("Extra parameters to remove"))
				.setDesc(t("Comma separated, e.g. my_ref, src_id"))
				.addText((tx) =>
					tx
						.setPlaceholder("my_ref, src_id")
						.setValue(s.cleanExtra)
						.onChange(async (v) => {
							s.cleanExtra = v;
							await save(false);
						})
				);

			new Setting(containerEl)
				.setName(t("Parameters to always keep"))
				.setDesc(t("Comma separated. Never removed, even if blacklisted."))
				.addText((tx) =>
					tx
						.setPlaceholder("ref, source")
						.setValue(s.cleanKeep)
						.onChange(async (v) => {
							s.cleanKeep = v;
							await save(false);
						})
				);
		}

		new Setting(containerEl)
			.setName(t("Auto-insert Threads post text"))
			.setDesc(t("When pasting a Threads link, fetch the post text and insert it on the line below."))
			.addToggle((tg) =>
				tg.setValue(s.threadsPasteInsert).onChange(async (v) => {
					s.threadsPasteInsert = v;
					await save(false);
				})
			);
	}
}

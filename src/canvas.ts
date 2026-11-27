/*
 * Canvas: replace the embedded web page of link nodes with a card.
 * Ported from Link Card Preview by Groundfic (MIT). Uses Canvas internals, so everything is
 * defensive: any failure leaves the node as Obsidian rendered it.
 */
import type { View, WorkspaceLeaf } from "obsidian";
import { renderCard } from "./card";
import type QuickLinkCardsPlugin from "./main";
import { isYouTubeUrl } from "./util";

interface CanvasNodeLike {
	getData?: () => { type?: string; url?: string } | undefined;
	contentEl?: HTMLElement;
	nodeEl?: HTMLElement;
}

interface CanvasViewLike extends View {
	canvas?: { canvasEl?: HTMLElement; nodes?: Map<string, CanvasNodeLike> };
	__qlcAttached?: boolean;
}

export class CanvasCards {
	private observers = new Map<CanvasViewLike, () => void>();

	constructor(private readonly plugin: QuickLinkCardsPlugin) {}

	start(): void {
		const sync = () => this.sync();
		this.plugin.registerEvent(this.plugin.app.workspace.on("layout-change", sync));
		this.plugin.registerEvent(this.plugin.app.workspace.on("active-leaf-change", sync));
		this.plugin.app.workspace.onLayoutReady(sync);
		this.plugin.register(() => this.stopAll());
	}

	private sync(): void {
		if (!this.plugin.settings.canvasCards) return;
		this.plugin.app.workspace.getLeavesOfType("canvas").forEach((leaf: WorkspaceLeaf) => {
			if (leaf.view) this.attach(leaf.view as CanvasViewLike);
		});
		// Only drop observers whose canvas DOM left the document (background tabs keep theirs).
		for (const [view, cleanup] of this.observers) {
			const root = view.canvas?.canvasEl || view.containerEl;
			if (!root || !root.isConnected) cleanup();
		}
	}

	stopAll(): void {
		for (const cleanup of Array.from(this.observers.values())) cleanup();
	}

	/** Re-render all canvas cards (settings changed). */
	refresh(): void {
		this.plugin.app.workspace.getLeavesOfType("canvas").forEach((leaf) => {
			const view = leaf.view as CanvasViewLike;
			view.canvas?.nodes?.forEach((node) => {
				const content = node.contentEl || node.nodeEl?.querySelector<HTMLElement>(".canvas-node-content");
				content?.querySelector(".qlc-card")?.remove();
				this.processNode(node);
			});
		});
	}

	private attach(view: CanvasViewLike): void {
		if (!view || !view.canvas || view.__qlcAttached) return;
		const root = view.canvas.canvasEl || view.containerEl;
		if (!root) return;
		view.__qlcAttached = true;

		const processAll = () => {
			try {
				view.canvas?.nodes?.forEach((node) => this.processNode(node));
			} catch {
				// canvas internals changed
			}
		};

		// One observer + debounce: panning/zooming virtualises nodes and fires lots of mutations.
		let pending: number | null = null;
		const schedule = () => {
			if (pending !== null) return;
			pending = window.setTimeout(() => {
				pending = null;
				processAll();
			}, 120);
		};
		const obs = new MutationObserver(schedule);
		obs.observe(root, { childList: true, subtree: true });

		const cleanup = () => {
			obs.disconnect();
			if (pending !== null) window.clearTimeout(pending);
			pending = null;
			view.__qlcAttached = false;
			this.observers.delete(view);
		};
		this.observers.set(view, cleanup);
		processAll();
	}

	/** Idempotent: removes the web view and adds a card if missing. */
	private processNode(node: CanvasNodeLike): void {
		try {
			const data = node.getData?.();
			if (!data || data.type !== "link" || !data.url) return;
			const content = node.contentEl || node.nodeEl?.querySelector<HTMLElement>(".canvas-node-content");
			if (!content) return;
			const nodeEl = node.nodeEl || content.closest<HTMLElement>(".canvas-node");

			if (!this.plugin.settings.canvasCards || (isYouTubeUrl(data.url) && this.plugin.settings.youtubeCanvasEmbed)) {
				nodeEl?.classList.remove("qlc-has-card");
				return;
			}

			content.querySelectorAll("iframe, webview").forEach((f) => {
				try {
					(f as HTMLIFrameElement).src = "about:blank";
				} catch {
					// ignore
				}
				f.remove();
			});

			if (!content.querySelector(".qlc-card")) {
				nodeEl?.classList.add("qlc-has-card");
				content.empty();
				const card = content.createDiv();
				renderCard(this.plugin, card, { url: data.url }, { canvas: true });
			}
		} catch {
			// leave the node as is
		}
	}
}

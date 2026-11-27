/*
 * Live Preview cards.
 * Block widgets provided by a StateField and the drag-selection stabiliser (incl. the iOS
 * "tap gets eaten" fix) are ported from Link Card Preview by Groundfic (MIT).
 */
import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, Extension, Range, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { renderCard } from "./card";
import type QuickLinkCardsPlugin from "./main";
import { parseLinkLine } from "./util";

/** Rebuild all cards (settings or cache changed, drag finished). */
export const refreshAnnotation = Annotation.define<boolean>();

/** Syntax nodes inside which a link line must stay plain text. */
const SKIP_NODES = /codeblock|code-block|frontmatter|math|comment|html|table/i;
/** Pointer must move this far (px) before a press counts as a drag. */
const DRAG_THRESHOLD = 4;

class CardWidget extends WidgetType {
	constructor(
		private readonly plugin: QuickLinkCardsPlugin,
		private readonly url: string,
		private readonly text: string | undefined,
		private readonly version: number
	) {
		super();
	}

	eq(other: CardWidget): boolean {
		return other.url === this.url && other.text === this.text && other.version === this.version;
	}

	toDOM(view: EditorView): HTMLElement {
		const container = createDiv({ cls: "qlc-lp" });
		const card = container.createDiv();
		renderCard(
			this.plugin,
			card,
			{ url: this.url, text: this.text },
			{
				lpView: view,
				lpContainer: container,
				onEdit: () => {
					try {
						const line = view.state.doc.lineAt(view.posAtDOM(container));
						// Reveal this one line's source until the cursor leaves it; select the link for quick replacing.
						this.plugin.editingLine = line.number;
						view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true });
						view.focus();
					} catch {
						// widget no longer in the document
					}
				},
			}
		);
		return container;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

export function cardsExtension(plugin: QuickLinkCardsPlugin): Extension {
	let pointerDown = false;
	let dragging = false;
	let stripped = false;
	let startX = 0;
	let startY = 0;

	const touches = (state: EditorState, from: number, to: number) =>
		state.selection.ranges.some((r) => r.from <= to && r.to >= from);

	function build(state: EditorState): DecorationSet {
		if (!plugin.settings.livePreview) return Decoration.none;
		if (state.field(editorLivePreviewField, false) === false) return Decoration.none;

		const doc = state.doc;
		const widgets: Range<Decoration>[] = [];
		let tree: ReturnType<typeof syntaxTree> | null = null;

		if (plugin.editingLine !== null) {
			const n = plugin.editingLine;
			if (n > doc.lines || !touches(state, doc.line(n).from, doc.line(n).to)) plugin.editingLine = null;
		}

		for (let i = 1; i <= doc.lines; i++) {
			const line = doc.line(i);
			const link = parseLinkLine(line.text);
			if (!link) continue;

			if (touches(state, line.from, line.to)) {
				// Default: the card stays. It turns into text only when asked to (pencil) or by the setting.
				if (plugin.settings.collapseOnCursor || plugin.editingLine === i) continue;
			}

			tree ??= syntaxTree(state);
			let skip = false;
			tree.iterate({
				from: line.from,
				to: line.to,
				enter: (node) => {
					if (SKIP_NODES.test(node.name)) skip = true;
					return !skip;
				},
			});
			if (skip) continue;

			widgets.push(
				Decoration.replace({
					widget: new CardWidget(plugin, link.url, link.text, plugin.version),
					block: true,
				}).range(line.from, line.to)
			);
		}
		return Decoration.set(widgets);
	}

	/** During a drag: only remove cards the selection reaches, never add – keeps the layout still. */
	function stripSelected(decos: DecorationSet, state: EditorState): DecorationSet {
		return decos.update({ filter: (from, to) => !touches(state, from, to) });
	}

	// Block widgets must come from a StateField (a ViewPlugin can't provide them).
	const field = StateField.define<DecorationSet>({
		create: build,
		update(value: DecorationSet, tr: Transaction) {
			if (tr.annotation(refreshAnnotation) || tr.docChanged) return build(tr.state);
			if (tr.selection) {
				if (plugin.settings.collapseOnCursor) {
					if (pointerDown && !dragging && !tr.state.selection.main.empty) dragging = true;
					if (dragging) {
						stripped = true;
						return stripSelected(value.map(tr.changes), tr.state);
					}
				}
				return build(tr.state);
			}
			return value.map(tr.changes);
		},
		provide: (f) => EditorView.decorations.from(f),
	});

	// Only movement beyond the threshold is a drag: a plain tap never dispatches on release (iOS fix).
	const begin = (x: number, y: number) => {
		pointerDown = true;
		dragging = false;
		stripped = false;
		startX = x;
		startY = y;
	};
	const move = (x: number, y: number) => {
		if (!pointerDown || dragging) return;
		if (Math.abs(x - startX) > DRAG_THRESHOLD || Math.abs(y - startY) > DRAG_THRESHOLD) dragging = true;
	};
	const dragWatch = EditorView.domEventHandlers({
		mousedown: (e) => {
			begin(e.clientX, e.clientY);
			return false;
		},
		mousemove: (e) => {
			move(e.clientX, e.clientY);
			return false;
		},
		touchstart: (e) => {
			const p = e.touches?.[0];
			if (p) begin(p.clientX, p.clientY);
			return false;
		},
		touchmove: (e) => {
			const p = e.touches?.[0];
			if (p) move(p.clientX, p.clientY);
			return false;
		},
	});

	/** Called by the plugin on mouseup/touchend/touchcancel anywhere in the document. */
	plugin.endDrag = () => {
		if (!pointerDown) return;
		const needsRefresh = dragging && stripped;
		pointerDown = false;
		dragging = false;
		stripped = false;
		// Next task: never between touchend and the synthetic click.
		if (needsRefresh) window.setTimeout(() => plugin.refreshEditors(), 0);
	};

	return [field, dragWatch];
}

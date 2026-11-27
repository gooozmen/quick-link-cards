import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { renderCard } from "./card";
import type QuickLinkCardsPlugin from "./main";
import { parseLinkLine } from "./parse";

/** Dispatched to force the decorations to be rebuilt (settings or cache changed). */
export const refreshEffect = StateEffect.define<null>();

/** Syntax nodes inside which a link line must stay plain text. */
const SKIP_NODES = /codeblock|code-block|frontmatter|math|comment|html|table/i;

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
		const el = createDiv();
		renderCard(this.plugin, el, { url: this.url, text: this.text }, () => {
			let pos: number;
			try {
				pos = view.posAtDOM(el);
			} catch {
				return;
			}
			const line = view.state.doc.lineAt(pos);
			// Reveal the source of this one line until the cursor leaves it.
			this.plugin.editingLine = line.number;
			view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
			view.focus();
		});
		return el;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

export function cardsExtension(plugin: QuickLinkCardsPlugin) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;

			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}

			update(u: ViewUpdate) {
				if (
					u.docChanged ||
					u.viewportChanged ||
					u.selectionSet ||
					u.startState.field(editorLivePreviewField) !== u.state.field(editorLivePreviewField) ||
					u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)))
				) {
					this.decorations = this.build(u.view);
				}
			}

			build(view: EditorView): DecorationSet {
				const builder = new RangeSetBuilder<Decoration>();
				if (!plugin.settings.livePreview || !view.state.field(editorLivePreviewField)) return builder.finish();

				const { doc, selection } = view.state;
				const tree = syntaxTree(view.state);
				let lastLine = -1;

				for (const { from, to } of view.visibleRanges) {
					let pos = from;
					while (pos <= to) {
						const line = doc.lineAt(pos);
						pos = line.to + 1;
						if (line.number <= lastLine) continue;
						lastLine = line.number;

						const link = parseLinkLine(line.text);
						if (!link) continue;

						const cursorOnLine = selection.ranges.some((r) => r.from <= line.to && r.to >= line.from);
						if (cursorOnLine) {
							if (plugin.settings.collapseOnCursor || plugin.editingLine === line.number) continue;
						} else if (plugin.editingLine === line.number) {
							plugin.editingLine = null;
						}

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

						builder.add(
							line.from,
							line.to,
							Decoration.replace({ widget: new CardWidget(plugin, link.url, link.text, plugin.version) })
						);
					}
				}
				return builder.finish();
			}
		},
		{ decorations: (v) => v.decorations }
	);
}

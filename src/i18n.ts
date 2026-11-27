/*
 * Strings are written in English in the code: t("Copy link"). English is the key itself,
 * so a missing translation can never break the UI. The language follows Obsidian's interface
 * language (localStorage "language"; empty = English). Approach taken from Link Card Preview.
 */

const RU: Record<string, string> = {
	// card
	"Edit link": "Изменить",
	"Open in browser": "Открыть в браузере",
	"Copy link": "Скопировать ссылку",
	"Link copied": "Ссылка скопирована",
	"Could not copy the link": "Не удалось скопировать ссылку",

	// commands & notices
	"Refresh link previews in current note": "Обновить превью ссылок в текущей заметке",
	"Refreshing previews: {{n}}": "Обновляю превью: {{n}}",
	"This note has no link cards": "В заметке нет ссылок-карточек",
	"Clear link card cache": "Очистить кэш карточек",
	"Link card cache cleared": "Кэш карточек очищен",
	"Reopen open canvases to apply this setting.": "Откройте холсты заново, чтобы применить настройку.",

	// clean links
	"Clean this link": "Очистить эту ссылку",
	"Copy cleaned link": "Скопировать очищенную ссылку",
	"Copied cleaned link": "Очищенная ссылка скопирована",
	"Restore original URL": "Восстановить исходный адрес",
	"Restore original URL (needs network)": "Восстановить исходный адрес (нужна сеть)",
	"Clean links in selection ({{n}})": "Очистить ссылки в выделении ({{n}})",
	"Clean all links in this note ({{n}})": "Очистить все ссылки в заметке ({{n}})",
	"Restore all share links in this note ({{n}})": "Восстановить все share-ссылки в заметке ({{n}})",
	"Clean tracking links in this note": "Очистить ссылки в заметке от трекеров",
	"Restore share links in this note": "Восстановить share-ссылки в заметке",
	"Cleaned {{n}} link": "Очищено ссылок: {{n}}",
	"Cleaned {{n}} links": "Очищено ссылок: {{n}}",
	"Cleaned {{n}} link on paste": "При вставке очищено ссылок: {{n}}",
	"Cleaned {{n}} links on paste": "При вставке очищено ссылок: {{n}}",
	"Restored {{n}} share link": "Восстановлено share-ссылок: {{n}}",
	"Restored {{n}} share links": "Восстановлено share-ссылок: {{n}}",
	"No tracking parameters found": "Трекеров в ссылках не найдено",
	"No share links found": "Share-ссылок не найдено",
	"Could not resolve this share link": "Не удалось восстановить эту share-ссылку",
	"Could not locate the source note": "Не удалось найти заметку с этой карточкой",
	"Clean failed: {{msg}}": "Ошибка очистки: {{msg}}",

	// settings – cards
	"Cards": "Карточки",
	"Display mode": "Режим отображения",
	"Minimal: favicon and address, almost no network requests. Full: title, description and address. Site data: only what the site returned, without the address.":
		"Минимальный — фавикон и адрес, почти без сетевых запросов. Полный — заголовок, описание и адрес. Данные сайта — только то, что вернул сайт, без адреса.",
	"Minimal": "Минимальный",
	"Full": "Полный",
	"Site data only": "Только данные сайта",
	"Show site image": "Показывать картинку сайта",
	"Works in Full and Site data modes. The image is shown above the card, uncropped.":
		"Работает в полном режиме и режиме «данные сайта». Картинка показывается над карточкой целиком, без обрезки.",
	"Favicon source": "Источник фавиконов",
	"Directly: requests go only to the linked site. Google and DuckDuckGo are more reliable but learn the list of domains in your notes.":
		"«Напрямую с сайта» — запрос идёт только на сам сайт. Google и DuckDuckGo надёжнее, но узнают список доменов из ваших заметок.",
	"Directly from the site": "Напрямую с сайта",
	"Don't load (globe icon)": "Не загружать (значок глобуса)",
	"Cards in Live Preview": "Карточки в Live Preview",
	"Cards in Reading view": "Карточки в режиме чтения",
	"Cards in Canvas": "Карточки на холсте (Canvas)",
	"Replace link nodes on canvases with cards.": "Заменять узлы-ссылки на холстах карточками.",
	"Embed YouTube in Canvas": "Оставлять YouTube-плеер на холсте",
	"Keep the native embedded player for YouTube links on Canvas instead of showing a card.":
		"Для ссылок YouTube на холсте оставлять встроенный плеер вместо карточки.",
	"Collapse card when the cursor is on its line": "Сворачивать карточку при курсоре на строке",
	"Off: the card stays visible; use the pencil button to edit the link text.":
		"Выключено: карточка не сворачивается, текст ссылки правится кнопкой карандаша.",
	"Cache": "Кэш",
	"Kept in memory only and cleared when Obsidian closes. Nothing is saved to disk. Links: {{links}}":
		"Хранится только в памяти и стирается при закрытии Obsidian, на диск ничего не сохраняется. Ссылок: {{links}}",
	"Clear": "Очистить",

	// settings – clean links
	"Clean links": "Очистка ссылок",
	"Enable clean links": "Включить очистку ссылок",
	"Strips tracking parameters (utm_*, fbclid, igsh, gclid, si…) from URLs. Functional parameters like YouTube's ?v= are kept.":
		"Убирает из адресов трекеры (utm_*, fbclid, igsh, gclid, si…). Нужные параметры, например ?v= у YouTube, остаются.",
	"Clean links on paste": "Очищать при вставке",
	"Strips tracking parameters the moment you paste a link. Rich content copied from a web page is left alone.":
		"Убирает трекеры сразу при вставке ссылки. Форматированный текст, скопированный со страницы, не трогается.",
	"Restore Threads / Instagram share links": "Восстанавливать share-ссылки Threads / Instagram",
	"Links like threads.com/share/XXXX hide the tracking code in the path; the real post URL can only be asked from the site. This is the only part of clean links that uses the network.":
		"В ссылках вида threads.com/share/XXXX трекер спрятан в пути; настоящий адрес поста можно узнать только у сайта. Это единственная часть очистки, которой нужна сеть.",
	"Extra parameters to remove": "Дополнительные параметры для удаления",
	"Comma separated, e.g. my_ref, src_id": "Через запятую, например: my_ref, src_id",
	"Parameters to always keep": "Параметры, которые не удалять никогда",
	"Comma separated. Never removed, even if blacklisted.": "Через запятую. Не удаляются, даже если они в чёрном списке.",
	"Auto-insert Threads post text": "Вставлять текст поста Threads",
	"When pasting a Threads link, fetch the post text and insert it on the line below.":
		"При вставке ссылки на Threads загружать текст поста и вставлять его строкой ниже.",
};

function language(): string {
	try {
		return window.localStorage.getItem("language") || "en";
	} catch {
		return "en";
	}
}

export function t(key: string, vars?: Record<string, string | number>): string {
	const dict = /^ru/i.test(language()) ? RU : null;
	let out = (dict && dict[key]) || key;
	if (vars) for (const k of Object.keys(vars)) out = out.split(`{{${k}}}`).join(String(vars[k]));
	return out;
}

/** Plural helper: English needs "1 link" / "2 links". */
export function tn(n: number, one: string, many: string): string {
	return t(n === 1 ? one : many, { n });
}

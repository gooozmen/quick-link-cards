import { moment } from "obsidian";

const en = {
	edit: "Edit",
	openInBrowser: "Open in browser",
	copyLink: "Copy link",
	linkCopied: "Link copied",
	copyFailed: "Could not copy the link",
	cmdRefresh: "Refresh link previews in current note",
	refreshing: (n: number) => `Refreshing previews: ${n}`,
	noCards: "This note has no link cards",

	modeName: "Display mode",
	modeDesc:
		"Minimal: favicon and address, almost no network requests. Full: title, description and address. Site data: only what the site returned, without the address.",
	modeMinimal: "Minimal",
	modeFull: "Full",
	modeSite: "Site data only",
	imageName: "Show site image",
	imageDesc: "Works in Full and Site data modes. The image is shown above the card and loads lazily.",
	iconName: "Favicon source",
	iconDesc:
		"Directly: requests go only to the linked site. Google and DuckDuckGo are more reliable but learn the list of domains in your notes.",
	iconDirect: "Directly from the site",
	iconNone: "Don't load (globe icon)",
	livePreviewName: "Cards in Live Preview",
	readingName: "Cards in Reading view",
	collapseName: "Collapse card when the cursor is on its line",
	collapseDesc: "Off: the card stays visible; use the pencil button to edit the link text.",
	cacheName: "Cache",
	cacheDesc: (links: number, icons: number) =>
		`Kept in memory only and cleared when Obsidian closes. Nothing is saved to disk. Links: ${links}, icons: ${icons}`,
	cacheClear: "Clear",
	cacheCleared: "Cache cleared",
};

type Strings = typeof en;

const ru: Strings = {
	edit: "Изменить",
	openInBrowser: "Открыть в браузере",
	copyLink: "Скопировать ссылку",
	linkCopied: "Ссылка скопирована",
	copyFailed: "Не удалось скопировать ссылку",
	cmdRefresh: "Обновить превью ссылок в текущей заметке",
	refreshing: (n) => `Обновляю превью: ${n}`,
	noCards: "В заметке нет ссылок-карточек",

	modeName: "Режим отображения",
	modeDesc:
		"Минимальный — фавикон и адрес, почти без сетевых запросов. Полный — заголовок, описание и адрес. Данные сайта — только то, что вернул сайт, без адреса.",
	modeMinimal: "Минимальный",
	modeFull: "Полный",
	modeSite: "Только данные сайта",
	imageName: "Показывать картинку сайта",
	imageDesc: "Работает в полном режиме и режиме «данные сайта». Картинка показывается над карточкой и грузится лениво.",
	iconName: "Источник фавиконов",
	iconDesc:
		"«Напрямую с сайта» — запрос идёт только на сам сайт. Google и DuckDuckGo надёжнее, но узнают список доменов из ваших заметок.",
	iconDirect: "Напрямую с сайта",
	iconNone: "Не загружать (значок глобуса)",
	livePreviewName: "Карточки в Live Preview",
	readingName: "Карточки в режиме чтения",
	collapseName: "Сворачивать карточку при курсоре на строке",
	collapseDesc: "Выключено: карточка не сворачивается, текст ссылки правится кнопкой карандаша.",
	cacheName: "Кэш",
	cacheDesc: (links, icons) =>
		`Хранится только в памяти и стирается при закрытии Obsidian, на диск ничего не сохраняется. Ссылок: ${links}, иконок: ${icons}`,
	cacheClear: "Очистить",
	cacheCleared: "Кэш очищен",
};

export const t: Strings = moment.locale().toLowerCase().startsWith("ru") ? ru : en;

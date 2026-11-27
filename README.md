# Quick Link Cards

Turn a link that sits on its own line into a rich preview card — in **Live Preview**, **Reading view** and on **Canvas**, on desktop and mobile.

```
https://www.youtube.com/watch?v=dQw4w9WgXcQ
[My favourite article](https://example.com/article)
```

Each card shows the site's preview image (on top, never cropped), favicon, title and description, plus three buttons:

- ✏️ **Edit** — reveal and select the Markdown source of that line
- ↗️ **Open in browser**
- 📋 **Copy link**

## Features

- **The card stays put** when the cursor reaches its line (optionally collapse it to text instead).
- **Finds a preview image almost everywhere**: Open Graph / Twitter tags, `image_src`, JSON-LD, video posters, lazy-loaded page images; if a site hides its tags from browsers, it asks again as a link-preview bot (Facebook, Slack). Special handling for YouTube & Shorts, Instagram, Threads, Pinterest short links and Yandex Video.
- Correct titles for pages in any encoding (windows-1251, Shift_JIS, GBK…).
- Images a CDN refuses to hotlink are downloaded by the plugin and kept in memory.
- Consecutive link lines, links ending with `_` and other autolink quirks work in Reading view.
- **Canvas**: link nodes become cards (optionally keep YouTube's native player).
- **Clean links**: strips tracking parameters (`utm_*`, `fbclid`, `igsh`, `gclid`, YouTube `si`…) on paste, from the editor menu or for the whole note; restores Threads / Instagram `/share/` links to the real post URL.
- Three display modes: *Minimal*, *Full*, *Site data only*.
- English and Russian interface (follows Obsidian's language).

Only lines that contain a single link become cards — links inside text, lists, tables, quotes, code blocks and frontmatter are left alone.

## Privacy & network use

- The plugin requests **only the links that are in your notes**, and only when their card is on screen: the page (to read its title, description and image), the preview image, and the favicon.
- Favicons come **directly from the linked site** by default; you can switch to Google or DuckDuckGo (they then see the domains you link to) or turn them off.
- *Minimal* mode with favicons off makes no requests at all. Cleaning tracking parameters works offline; only restoring `/share/` links asks the site.
- Fetched data is **kept in memory only** and is gone when Obsidian closes. Only settings are saved (`data.json`). No analytics, no accounts.

## Installation

**Community plugins:** Settings → Community plugins → Browse → “Quick Link Cards”.

**Manually:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest) into `<vault>/.obsidian/plugins/quick-link-cards/`.

## Development

```bash
npm install
npm run dev     # watch
npm run build   # production build -> main.js
```

## Credits

The metadata engine, Live Preview block widgets with drag-selection stabilisation, Canvas cards and the link cleaner are based on [Link Card Preview](https://github.com/groundfic/link-card-preview) by Groundfic (MIT). Card design, reading-view handling and the in-memory cache are this plugin's own.

## License

[MIT](LICENSE)

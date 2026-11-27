# Quick Link Cards

Turn a link that sits on its own line into a preview card — in Live Preview and Reading view.

```
https://www.youtube.com/watch?v=dQw4w9WgXcQ
[My favourite article](https://example.com/article)
```

Each card shows the site image (on top, never cropped), favicon, title, description and address, plus three buttons:

- ✏️ **Edit** — reveal the Markdown source of that line
- ↗️ **Open in browser**
- 📋 **Copy link**

## Features

- Works in **Live Preview** and **Reading view**, on desktop and mobile.
- The card **stays visible when the cursor reaches its line** (optional: collapse to source instead).
- Three display modes: *Minimal* (favicon + address), *Full* (title, description, address), *Site data only*.
- Finds a preview image even when a page has no `og:image`: retries as a link-preview bot, reads JSON-LD, video posters and lazy-loaded page images, YouTube/Shorts, Yandex Video, Instagram and Threads thumbnails; follows short-link redirects (`pin.it`, etc.).
- Images that a CDN refuses to show directly are downloaded by the plugin and kept in memory.
- Titles, descriptions and favicons are cached **in memory only** — nothing is written to disk, and the cache is cleared when Obsidian closes.
- Command: **Refresh link previews in current note**.
- Interface in English and Russian (follows Obsidian's language).

Only lines that contain a single link are turned into cards — links inside text, lists, tables, code blocks and frontmatter are left alone.

## Network use

To build a card the plugin makes requests **only for links that are in your notes**:

- In *Full* / *Site data* modes it downloads the linked page's `<head>` to read its title, description and preview image (YouTube links use YouTube's public oEmbed endpoint).
- Favicons are loaded **directly from the linked site** by default. You can switch to Google or DuckDuckGo favicon services in settings — those services will then see the domains you link to — or turn favicons off.
- *Minimal* mode with favicons off makes no network requests at all.

No analytics, no accounts, nothing is sent anywhere else. Only the plugin settings are saved (in `data.json`); fetched link data is never written to disk.

## Installation

**From Community plugins:** Settings → Community plugins → Browse → search “Quick Link Cards”.

**Manually:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest) into `<vault>/.obsidian/plugins/quick-link-cards/` and enable the plugin.

## Development

```bash
npm install
npm run dev     # watch mode
npm run build   # production build -> main.js
```

## Credits

Several metadata techniques (link-preview User-Agent fallbacks, charset detection, image fallbacks, Instagram/Threads oEmbed) are adapted from [Link Card Preview](https://github.com/groundfic/link-card-preview) by Groundfic, MIT License.

## License

[MIT](LICENSE)
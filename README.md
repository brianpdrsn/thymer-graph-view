# Graph View for Thymer

An interactive, force-directed graph of every page in your [Thymer](https://thymer.com) workspace and the links between them, in the spirit of Obsidian's graph view.

![The global graph, hovering a page](docs/global.png)

## Features

- **Global graph** of all pages, coloured by collection.
- **Local graph** of the page you have open plus its neighbours (1–4 links away). It follows you as you navigate.
- **Live updates**: the graph changes as you add or remove links.
- **Field links** as well as text links: linked-record fields such as Author, Host or Guest count as links, and you can toggle each kind.
- **Hover card** with the page's fields, such as Author, Status or Year, and when it was last edited.
- **Find path**: the shortest chain of links between two pages.
- **Explore mode**: walk the graph one link at a time with the mouse or the arrow keys.
- **Search and colour groups** with a small query language.
- **Obsidian-style settings drawer** for filters, groups, collection colours, display and forces.
- Follows your Thymer theme, light or dark.

| Local graph | Settings | Light theme |
|---|---|---|
| ![Local graph](docs/local.png) | ![Settings drawer](docs/settings.png) | ![Light theme](docs/light.png) |

## Install

**From a URL (recommended):**
1. As a workspace administrator, open the command palette (Ctrl/Cmd+P) and choose **Plugins**.
2. Choose **Add plugin → Install from URL** and paste `https://github.com/brianpdrsn/thymer-graph-view`.
3. Choose **Load Plugin**, then **Install**.

To update later, choose **Plugins → Check for updates**.

**Manually:**
1. In **Plugins**, choose **Add plugin → Create a Plugin** to make a new global plugin.
2. In its code editor, paste `plugin.js` under **Custom Code**, `plugin.json` under **Configuration** and `plugin.css` under the CSS tab.
3. Choose **Preview**, then **Save**.

Manual copies aren't included in update checks.

## Using it

- Open it from the sidebar (**Graph view**) or the command palette (**Graph view: Open**, **Graph view: Open local graph**).
- **Navigate:** scroll to zoom, drag the background to pan, and drag nodes to move them. Double-click the background to fit everything on screen.
- **Hover** a page to highlight its links and see a card with its collection, number of links, filled-in fields and when it was last edited. You can turn the fields off under **Display → Page details on hover**.
- **Open** a page by clicking it; it opens in your other panel. Cmd/Ctrl-click opens it in a new panel.
- **Find a path** with the route button at the bottom right, or **Graph view: Find path between pages** in the command palette. Type two page names or click two pages on the graph. The graph highlights the shortest chain of links between them, and the bar lists each step: → means the page links to the next one, ← the other way round, ↔ both. It uses your current link and collection filters, and always shows the path even when the search would hide it. Esc closes it.
- **Explore** with the compass button at the bottom right, by Alt/Option-clicking a page, or with **Graph view: Explore from this page**. The camera follows one page and shows the names of the pages it links to:
  - Click a linked page, or use the arrow keys, to move to it. The arrow keys pick the linked page that lies most nearly in that direction.
  - **Backspace** goes back. The bar at the bottom shows your trail, and you can click any step to return to it.
  - **Enter** opens the page in your other panel. **Esc** stops exploring.
- **Search** with the box at the top. The search and colour groups understand a small query language:
  - `word` matches page titles
  - `tag:#name` matches pages with that tag
  - `collection:Books` matches a collection
  - `-word` excludes matches
  - Terms combine with AND.

### Settings

The button at the top right opens the settings drawer:

| Section | Settings |
|---|---|
| **Filters** | Links in text, links in fields, tags as nodes, orphans, journal pages. In local mode also: depth (1–4) and incoming, outgoing and neighbour links. |
| **Groups** | Custom colour groups, each a query plus a colour. The first matching group wins. |
| **Collections** | Colour by collection, a colour per collection (click the dot to change it), and show/hide per collection. |
| **Display** | Arrows, page details on hover, text fade threshold, text size, node size, link thickness, animate. |
| **Forces** | Centre, repel, link force, link distance. |

Every slider shows its value. **Reset** restores the defaults but keeps your groups and colours. Settings are saved per device.

## How links are found

- When the graph loads, it asks the plugin SDK for every page's back-references. These cover inline `[[links]]`, links to lines, and linked-record fields such as Author.
- When you edit a page, its outgoing links are recalculated about a second after you stop typing.
- Tags are hashtags in page content and in hashtag fields. Showing them as nodes is optional.

## Development

| File | Purpose |
|---|---|
| `plugin.js` | Plugin code: a standalone `class Plugin extends AppPlugin`, so it needs no build step. |
| `plugin.css` | Styles. |
| `plugin.json` | Plugin configuration. |
| `thymer-plugin.json` | Manifest for installing and updating from a URL. Increase `version` with each release. |
| `icon/` | The custom sidebar icon (`ti-gv-graph`), drawn with a CSS mask so it follows the theme. |
| `test/` | An offline test page (`harness.html`) with a stand-in for the Thymer SDK (`mock.js`) and made-up demo data (`data.js`, built by `make-demo-data.py`). |

### Offline test page

Open `test/harness.html` in a browser, or render it headless:

```sh
firefox --headless --screenshot out.png "file://$PWD/test/harness.html?interact=1"
```

It takes these query options:
- `interact=1` runs checks for zoom, hover, open, drag, pan, search, filters, groups, the local graph, the hover card, the path finder and explore mode.
- `mode=local` and `center=<guid>` show the local graph.
- `light=1` uses the light theme.
- `hover=<n>` hovers the n-th most linked page, or `hover=<title>` hovers a page by title.
- `path=<title>,<title>` shows the path between two pages.
- `explore=<title>` starts explore mode on a page; add `step=1` to take one step.
- `zoom=<factor>` zooms in.
- `s=<settings json>` sets settings.

### Notes on Thymer's layout

- **Custom panel size:** custom panels render inside a centred, content-sized column. The graph therefore positions itself absolutely against the panel's scroll container.
- **Panel title bar:** it is drawn over the top of the panel content. The plugin measures the overlap and moves its controls down by that much.
- **Open panels after a reload:** graph panels that were open when the plugin reloads aren't re-mounted by Thymer, so the plugin re-attaches them on load.
- **Paused animation:** animation frames can pause while the window is unfocused, so a timer fallback keeps the layout settling.

## License

[MIT](LICENSE)

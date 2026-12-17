/*
 * Graph View for Thymer
 * ---------------------
 * An interactive, force-directed graph of every page in the workspace and the
 * links between them (inline [[references]], linked-record properties, and
 * optionally #tags) — in the spirit of Obsidian's graph view.
 *
 * Open it from the sidebar ("Graph view") or the command palette
 * ("Graph view: Open" / "Graph view: Open local graph").
 *
 * Global graph: every page.  Local graph: the page open in your other panel and
 * its neighbours, up to N links away; it follows you as you navigate.
 */

const GV_PANEL_TYPE = 'graph-view';
const GV_STORE_KEY = 'thymer-graph-view:settings:v1';
const GV_PALETTE = ['#e8875e', '#5e9ee8', '#7cc47f', '#c983d9', '#e3b75a', '#4fc3c3', '#e3709f', '#a3ad5c', '#8f92ec', '#c29468', '#5fb38f', '#d9675f'];
const GV_DEFAULTS = {
	mode: 'global',          // 'global' | 'local'
	localDepth: 1,
	search: '',
	showOrphans: true,
	showJournal: true,
	showTags: false,
	showInline: true,        // links written in page content ([[refs]])
	showProperty: true,      // links from record fields (Author, Host, Guest, Page Link…)
	localIncoming: true,     // local graph: pages that link to the open page
	localOutgoing: true,     // local graph: pages the open page links to
	localNeighbours: true,   // local graph: links between the surrounding pages
	hidden: {},              // collectionGuid -> true (hidden)
	colors: {},              // collectionGuid -> '#rrggbb'
	colorByCollection: true,
	groups: [],              // custom colour groups: [{id, query, color}], first match wins
	arrows: false,
	showDetails: true,       // hover card lists the page's fields (Author, Status, …)
	textSize: 12,           // label font size in px
	textFade: 1.0,           // 0..3 — higher means labels appear only when zoomed in further
	nodeSize: 1.0,           // 0.3..3
	linkWidth: 1.0,          // 0.2..4
	centerForce: 0.5,        // 0..1
	repelForce: 10,          // 0..20
	linkForce: 1.0,          // 0..1
	linkDistance: 60,        // 20..300
	drawerOpen: false,
	sections: { filters: true, groups: true, collections: false, display: false, forces: false },
};

/* ------------------------------------------------------------------------ */
/* Settings persistence                                                     */
/* ------------------------------------------------------------------------ */

function gvLoadSettings() {
	let saved = {};
	try { saved = JSON.parse(localStorage.getItem(GV_STORE_KEY) || '{}') || {}; } catch (e) { saved = {}; }
	const s = Object.assign({}, GV_DEFAULTS, saved);
	s.hidden = Object.assign({}, saved.hidden || {});
	s.colors = Object.assign({}, saved.colors || {});
	s.groups = Array.isArray(saved.groups) ? saved.groups.filter(g => g && typeof g === 'object') : [];
	s.sections = Object.assign({}, GV_DEFAULTS.sections, saved.sections || {});
	return s;
}

function gvSaveSettings(s) {
	try { localStorage.setItem(GV_STORE_KEY, JSON.stringify(s)); } catch (e) { /* storage unavailable */ }
}

/* Hover card: which field types to show, and Thymer's built-in fields to leave out
   (the title is drawn on the graph, and the edit date gets its own line). */
const GV_CARD_TYPES = new Set(['text', 'number', 'choice', 'datetime', 'record', 'url', 'hashtag', 'dynamic']);
const GV_CARD_SKIP_IDS = new Set(['title', 'updated_at', 'created_at', 'banner', 'collection', 'icon']);
const GV_CARD_MAX_FIELDS = 6;

function gvFmtDate(d) {
	if (!(d instanceof Date) || isNaN(d)) return '';
	try { return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return d.toISOString().slice(0, 10); }
}

/** Readable text for one field of a record, or '' when it is empty. */
function gvFieldText(rec, field) {
	let p = null;
	try { p = rec.prop(field.label); } catch (e) { p = null; }
	if (!p) return '';
	const tryList = fn => { try { return (fn() || []).filter(v => v !== null && v !== undefined && v !== ''); } catch (e) { return []; } };
	let vals;
	switch (field.type) {
		case 'choice': vals = tryList(() => p.selectedChoiceLabels()); if (!vals.length) vals = tryList(() => [p.choiceLabel()]); break;
		case 'number': vals = tryList(() => p.numbers()).map(n => String(n)); break;
		case 'datetime': vals = tryList(() => p.dates()).map(gvFmtDate); break;
		case 'record': vals = tryList(() => p.linkedRecords()).map(r => { try { return r.getName(); } catch (e) { return ''; } }); break;
		default: vals = tryList(() => p.texts()); if (!vals.length) vals = tryList(() => [p.text()]);
	}
	const out = vals.filter(Boolean).join(', ').replace(/\s+/g, ' ').trim();
	return out.length > 160 ? out.slice(0, 158) + '…' : out;
}

/**
 * Shortest path between two nodes, following links in either direction.
 * `adj` maps id -> Set(ids). Returns the list of ids from `from` to `to`, or null.
 */
function gvShortestPath(adj, from, to) {
	if (from === to) return [from];
	const prev = new Map([[from, null]]);
	let frontier = [from];
	while (frontier.length) {
		const next = [];
		for (const id of frontier) {
			for (const nb of adj.get(id) || []) {
				if (prev.has(nb)) continue;
				prev.set(nb, id);
				if (nb === to) {
					const path = [to];
					let cur = id;
					while (cur !== null) { path.push(cur); cur = prev.get(cur); }
					return path.reverse();
				}
				next.push(nb);
			}
		}
		frontier = next;
	}
	return null;
}

function gvClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function gvEsc(s) {
	return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------------------------------------------------ */
/* Queries (search box and colour groups)                                    */
/* ------------------------------------------------------------------------ */

/**
 * Parse a graph query. Terms are separated by spaces and must all match:
 *   word / "two words"   – the page title contains it
 *   tag:#idea  (tag:idea) – the page uses that tag
 *   collection:Books      – the page is in a collection whose name contains it
 *   -term                 – exclude pages matching the term
 */
function gvParseQuery(query) {
	const terms = [];
	const re = /(-?)(?:(tag|collection|col):)?(?:"([^"]*)"|(\S+))/gi;
	let m;
	while ((m = re.exec(query || '')) !== null) {
		let value = (m[3] !== undefined ? m[3] : m[4] || '').trim().toLowerCase();
		if (!value) continue;
		let type = (m[2] || 'text').toLowerCase();
		if (type === 'col') type = 'collection';
		if (type === 'tag' && value[0] !== '#') value = '#' + value;
		terms.push({ neg: m[1] === '-', type, value });
	}
	return terms;
}

function gvQueryUsesTags(terms) { return terms.some(t => t.type === 'tag'); }

/** Does a graph node match all parsed terms? `tagsByPage` maps page guid -> Set of tags. */
function gvMatches(terms, node, data, tagsByPage) {
	for (const t of terms) {
		let ok;
		if (t.type === 'tag') {
			ok = node.kind === 'tag' ? node.label === t.value : !!(tagsByPage.get(node.id) || new Set()).has(t.value);
		} else if (t.type === 'collection') {
			const c = data.collections.get(node.coll);
			ok = node.kind === 'page' && !!c && c.name.toLowerCase().includes(t.value);
		} else {
			ok = node.label.toLowerCase().includes(t.value);
		}
		if (ok === t.neg) return false;
	}
	return true;
}

/* ------------------------------------------------------------------------ */
/* Graph data: nodes (pages + tags) and edges, shared by all graph panels    */
/* ------------------------------------------------------------------------ */

class GVGraphData {
	constructor(plugin) {
		this.plugin = plugin;
		this.nodes = new Map();        // id -> {id, label, kind:'page'|'tag', coll, journal, degree}
		this.edges = new Map();        // 's>t' -> {s, t, kind:'link'|'tag'}
		this.collections = new Map();  // guid -> {guid, name, icon, journal, recordFields:[labels]}
		this.loaded = false;
		this.loadingPromise = null;
		this.tagsLoaded = false;
		this.tagsLoading = null;
		this.version = 0;
		this.listeners = new Set();
		this.progress = { done: 0, total: 0 };
	}

	onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

	notify() {
		this.version++;
		this.recomputeDegrees();
		for (const fn of this.listeners) { try { fn(); } catch (e) { console.error('[graph-view]', e); } }
	}

	recomputeDegrees() {
		for (const n of this.nodes.values()) n.degree = 0;
		for (const e of this.edges.values()) {
			const a = this.nodes.get(e.s), b = this.nodes.get(e.t);
			if (a) a.degree++;
			if (b) b.degree++;
		}
	}

	ensureLoaded(onProgress) {
		if (this.loaded) return Promise.resolve();
		if (!this.loadingPromise) this.loadingPromise = this.load(onProgress).finally(() => { this.loadingPromise = null; });
		return this.loadingPromise;
	}

	async load(onProgress) {
		const data = this.plugin.data;
		const collections = await data.getAllCollections();
		const records = [];
		this.nodes.clear();
		this.edges.clear();
		this.collections.clear();
		for (const c of collections) {
			let conf = {};
			try { conf = c.getConfiguration() || {}; } catch (e) { conf = {}; }
			const guid = c.getGuid();
			const recordFields = (conf.fields || []).filter(f => f.type === 'record' && f.active !== false).map(f => f.label);
			// Fields worth showing in the hover card, in the collection's own order.
			const cardFields = (conf.fields || [])
				.filter(f => f && f.label && f.active !== false && GV_CARD_TYPES.has(f.type) && !GV_CARD_SKIP_IDS.has(f.id))
				.map(f => ({ label: f.label, type: f.type }));
			let journal = false;
			try { journal = !!c.isJournalPlugin(); } catch (e) { journal = false; }
			this.collections.set(guid, { guid, name: c.getName() || conf.name || 'Untitled', icon: conf.icon || '', journal, recordFields, cardFields });
			let recs = [];
			try { recs = await c.getAllRecords(); } catch (e) { recs = []; }
			for (const r of recs) {
				if (!r || !r.guid || this.nodes.has(r.guid)) continue;
				this.nodes.set(r.guid, { id: r.guid, label: this.recordLabel(r), kind: 'page', coll: guid, journal, degree: 0 });
				records.push(r);
			}
		}

		// Edges from back-references: every record that links to `r` (inline refs, line refs, linked properties).
		this.progress = { done: 0, total: records.length };
		let idx = 0;
		const worker = async () => {
			while (idx < records.length) {
				const r = records[idx++];
				try {
					const refs = await r.getBackReferences();
					for (const br of refs || []) {
						const src = br && br.record && br.record.guid;
						if (src && src !== r.guid && this.nodes.has(src)) this.addEdge(src, r.guid, 'link', br.kind === 'property' ? 'prop' : 'line');
					}
				} catch (e) { /* skip unreadable record */ }
				this.progress.done++;
				if (onProgress && (this.progress.done % 10 === 0 || this.progress.done === records.length)) onProgress(this.progress);
			}
		};
		await Promise.all(Array.from({ length: 8 }, worker));
		this.loaded = true;
		if (this.plugin.settings.showTags) await this.loadTags();
		this.notify();
	}

	recordLabel(r) {
		let name = '';
		try { name = r.getName() || ''; } catch (e) { name = ''; }
		if (!name) {
			try {
				const jd = r.getJournalDetails && r.getJournalDetails();
				if (jd && jd.date) name = jd.date.toISOString().slice(0, 10);
			} catch (e) { /* ignore */ }
		}
		return name || 'Untitled';
	}

	/** @param {'link'|'tag'} kind  @param {'line'|'prop'} [via] how a page link was made */
	addEdge(s, t, kind, via) {
		const key = s + '>' + t;
		let e = this.edges.get(key);
		if (!e) { e = { s, t, kind, line: false, prop: false }; this.edges.set(key, e); }
		if (via === 'prop') e.prop = true;
		else if (kind === 'link') e.line = true;
		return e;
	}

	/** Tags used by a page (only known once tags have been scanned). */
	tagsOf(guid) {
		const out = [];
		for (const e of this.edges.values()) if (e.kind === 'tag' && e.s === guid) out.push(e.t.slice(4));
		return out;
	}

	/* --- Tags ------------------------------------------------------------ */

	ensureTags() {
		if (this.tagsLoaded) return Promise.resolve();
		if (!this.tagsLoading) this.tagsLoading = this.loadTags().finally(() => { this.tagsLoading = null; });
		return this.tagsLoading;
	}

	async loadTags() {
		const ids = Array.from(this.nodes.values()).filter(n => n.kind === 'page').map(n => n.id);
		let idx = 0;
		const worker = async () => {
			while (idx < ids.length) {
				const id = ids[idx++];
				await this.scanTagsFor(id);
			}
		};
		await Promise.all(Array.from({ length: 6 }, worker));
		this.tagsLoaded = true;
	}

	async scanTagsFor(guid) {
		const rec = this.plugin.data.getRecord(guid);
		if (!rec) return;
		const tags = new Set();
		try {
			const items = await rec.getLineItems(false);
			for (const li of items || []) {
				for (const seg of li.segments || []) {
					if (seg && seg.type === 'hashtag' && typeof seg.text === 'string') tags.add(seg.text.trim().toLowerCase());
				}
			}
		} catch (e) { /* ignore */ }
		try {
			for (const p of rec.getAllProperties() || []) {
				// hashtag properties expose their values as texts
				let vals = [];
				try { vals = p.texts() || []; } catch (e) { vals = []; }
				for (const v of vals) if (typeof v === 'string' && /^#[^\s#]+$/.test(v.trim())) tags.add(v.trim().toLowerCase());
			}
		} catch (e) { /* ignore */ }
		// replace this record's tag edges
		for (const [k, e] of this.edges) if (e.kind === 'tag' && e.s === guid) this.edges.delete(k);
		for (const tag of tags) {
			const tid = 'tag:' + tag;
			if (!this.nodes.has(tid)) this.nodes.set(tid, { id: tid, label: tag, kind: 'tag', coll: '__tags', journal: false, degree: 0 });
			this.addEdge(guid, tid, 'tag');
		}
	}

	pruneOrphanTags() {
		const used = new Set();
		for (const e of this.edges.values()) if (e.kind === 'tag') used.add(e.t);
		for (const [id, n] of this.nodes) if (n.kind === 'tag' && !used.has(id)) this.nodes.delete(id);
	}

	/* --- Incremental updates ---------------------------------------------- */

	/** Recompute the outgoing links of one record (after it was edited). */
	async refreshOutgoing(guid) {
		const rec = this.plugin.data.getRecord(guid);
		const node = this.nodes.get(guid);
		if (!rec) {
			if (node) this.removeNode(guid);
			return;
		}
		if (node) node.label = this.recordLabel(rec);
		const targets = new Set();      // links written in the page content
		const propTargets = new Set();  // links set through record fields
		try {
			const items = await rec.getLineItems(false);
			const lineRefs = [];
			for (const li of items || []) {
				for (const seg of li.segments || []) {
					if (!seg || seg.type !== 'ref') continue;
					const tg = seg.text && typeof seg.text === 'object' ? seg.text.guid : (typeof seg.text === 'string' ? seg.text : null);
					if (!tg) continue;
					if (this.nodes.has(tg) && this.nodes.get(tg).kind === 'page') targets.add(tg);
					else lineRefs.push(tg);
				}
			}
			for (const lg of lineRefs) {
				try {
					const li = await this.plugin.data.getLineItem(lg);
					const rg = li && (li.record ? li.record.guid : (li.getRecord && li.getRecord().guid));
					if (rg && this.nodes.has(rg)) targets.add(rg);
				} catch (e) { /* ignore */ }
			}
		} catch (e) { /* ignore */ }
		if (node) {
			const coll = this.collections.get(node.coll);
			for (const label of (coll && coll.recordFields) || []) {
				try {
					for (const lr of rec.linkedRecords(label) || []) if (lr && this.nodes.has(lr.guid)) propTargets.add(lr.guid);
				} catch (e) { /* ignore */ }
			}
		}
		targets.delete(guid);
		propTargets.delete(guid);
		for (const [k, e] of this.edges) {
			if (e.kind !== 'link' || e.s !== guid) continue;
			e.line = targets.has(e.t);
			e.prop = propTargets.has(e.t);
			if (!e.line && !e.prop) this.edges.delete(k);
		}
		for (const t of targets) this.addEdge(guid, t, 'link', 'line');
		for (const t of propTargets) this.addEdge(guid, t, 'link', 'prop');
		if (this.tagsLoaded) { await this.scanTagsFor(guid); this.pruneOrphanTags(); }
	}

	addRecord(guid, collGuid) {
		if (this.nodes.has(guid)) return;
		const rec = this.plugin.data.getRecord(guid);
		if (!rec) return;
		const coll = this.collections.get(collGuid);
		this.nodes.set(guid, { id: guid, label: this.recordLabel(rec), kind: 'page', coll: collGuid || '__unknown', journal: !!(coll && coll.journal), degree: 0 });
	}

	removeNode(guid) {
		this.nodes.delete(guid);
		for (const [k, e] of this.edges) if (e.s === guid || e.t === guid) this.edges.delete(k);
		this.pruneOrphanTags();
	}
}

/* ------------------------------------------------------------------------ */
/* Force simulation (velocity Verlet with Barnes–Hut repulsion)              */
/* ------------------------------------------------------------------------ */

function gvCell(x, y, s) { return { x, y, s, m: 0, cx: 0, cy: 0, body: null, extra: null, kids: null }; }

function gvChild(cell, n) {
	const h = cell.s / 2;
	const i = (n.x >= cell.x + h ? 1 : 0) + (n.y >= cell.y + h ? 2 : 0);
	if (!cell.kids[i]) cell.kids[i] = gvCell(cell.x + (i & 1 ? h : 0), cell.y + (i & 2 ? h : 0), h);
	return cell.kids[i];
}

function gvInsert(cell, n, depth) {
	const m = cell.m + 1;
	cell.cx = (cell.cx * cell.m + n.x) / m;
	cell.cy = (cell.cy * cell.m + n.y) / m;
	cell.m = m;
	if (cell.kids) { gvInsert(gvChild(cell, n), n, depth + 1); return; }
	if (!cell.body) { cell.body = n; return; }
	if (depth > 24) { (cell.extra || (cell.extra = [])).push(n); return; }
	const old = cell.body;
	const olderExtras = cell.extra;
	cell.body = null; cell.extra = null;
	cell.kids = [null, null, null, null];
	gvInsert(gvChild(cell, old), old, depth + 1);
	if (olderExtras) for (const o of olderExtras) gvInsert(gvChild(cell, o), o, depth + 1);
	gvInsert(gvChild(cell, n), n, depth + 1);
}

function gvRepel(cell, n, k, theta2) {
	if (!cell || cell.m === 0) return;
	let dx = cell.cx - n.x, dy = cell.cy - n.y;
	let d2 = dx * dx + dy * dy;
	if (cell.kids) {
		if ((cell.s * cell.s) / theta2 < d2) {
			if (d2 < 1) d2 = 1;
			const f = k * cell.m / d2;
			n.vx += dx * f; n.vy += dy * f;
			return;
		}
		for (let i = 0; i < 4; i++) if (cell.kids[i]) gvRepel(cell.kids[i], n, k, theta2);
		return;
	}
	const bodies = cell.extra ? [cell.body].concat(cell.extra) : [cell.body];
	for (const b of bodies) {
		if (!b || b === n) continue;
		dx = b.x - n.x; dy = b.y - n.y;
		if (dx === 0 && dy === 0) { dx = (Math.random() - 0.5) * 1e-3; dy = (Math.random() - 0.5) * 1e-3; }
		d2 = dx * dx + dy * dy;
		if (d2 < 1) d2 = 1;
		const f = k / d2;
		n.vx += dx * f; n.vy += dy * f;
	}
}

class GVSimulation {
	constructor() {
		this.nodes = [];      // sim nodes {id, x, y, vx, vy, fx, fy, deg}
		this.links = [];      // {source, target} sim nodes
		this.alpha = 1;
		this.alphaTarget = 0;
		this.alphaMin = 0.002;
		this.alphaDecay = 1 - Math.pow(0.001, 1 / 300);
		this.velocityDecay = 0.6;
		this.params = { center: 0.5, repel: 10, link: 1, distance: 60 };
	}

	setGraph(nodes, links) {
		this.nodes = nodes;
		this.links = links;
		for (const n of nodes) n.deg = 0;
		for (const l of links) { l.source.deg++; l.target.deg++; }
	}

	running() { return this.alpha > this.alphaMin || this.alphaTarget > 0; }

	reheat(a) { this.alpha = Math.max(this.alpha, a == null ? 0.5 : a); }

	tick() {
		const nodes = this.nodes;
		if (!nodes.length) { this.alpha = 0; return; }
		this.alpha += (this.alphaTarget - this.alpha) * this.alphaDecay;
		const alpha = this.alpha;
		const p = this.params;

		// Link springs
		const dist = p.distance;
		for (const l of this.links) {
			const s = l.source, t = l.target;
			let x = t.x + t.vx - s.x - s.vx, y = t.y + t.vy - s.y - s.vy;
			let len = Math.sqrt(x * x + y * y) || 1e-6;
			const strength = p.link / Math.max(1, Math.min(s.deg, t.deg));
			len = (len - dist) / len * alpha * strength;
			x *= len; y *= len;
			const b = s.deg / ((s.deg + t.deg) || 1);
			t.vx -= x * b; t.vy -= y * b;
			s.vx += x * (1 - b); s.vy += y * (1 - b);
		}

		// Repulsion (Barnes–Hut)
		if (p.repel > 0) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			for (const n of nodes) {
				if (n.x < x0) x0 = n.x; if (n.x > x1) x1 = n.x;
				if (n.y < y0) y0 = n.y; if (n.y > y1) y1 = n.y;
			}
			const size = Math.max(x1 - x0, y1 - y0, 1) + 1;
			const root = gvCell(x0, y0, size);
			for (const n of nodes) gvInsert(root, n, 0);
			const k = -p.repel * 5 * alpha;
			const theta2 = 0.81;
			for (const n of nodes) gvRepel(root, n, k, theta2);
		}

		// Centering (pull every node gently towards the origin, keeps islands in view)
		const cs = p.center * 0.06 * alpha;
		if (cs > 0) for (const n of nodes) { n.vx -= n.x * cs; n.vy -= n.y * cs; }

		// Integrate
		const vd = this.velocityDecay;
		for (const n of nodes) {
			if (n.fx != null) { n.x = n.fx; n.vx = 0; } else { n.vx *= vd; n.x += n.vx; }
			if (n.fy != null) { n.y = n.fy; n.vy = 0; } else { n.vy *= vd; n.y += n.vy; }
		}
	}
}

/* ------------------------------------------------------------------------ */
/* One graph panel                                                          */
/* ------------------------------------------------------------------------ */

class GVView {
	constructor(plugin, panel) {
		this.plugin = plugin;
		this.panel = panel;
		this.data = plugin.graph;
		this.settings = plugin.settings;
		this.sim = new GVSimulation();
		this.positions = new Map();   // id -> sim node (keeps layout across filter changes)
		this.visible = [];            // sim nodes currently shown
		this.visibleLinks = [];
		this.neighbours = new Map();  // id -> Set(ids)
		this.view = { k: 1, x: 0, y: 0 };
		this.hover = null;
		this.drag = null;
		this.pointers = new Map();
		this.raf = 0;
		this.needsDraw = true;
		this.fitPending = true;
		this.destroyed = false;
		this.theme = null;
		this.centerId = null;
		this.explore = null;          // explore mode: {id, trail:[ids], free:boolean}
		this.pathOpen = false;        // path finder bar shown
		this.pathFrom = null;         // path finder endpoints (page ids)
		this.pathTo = null;
		this.path = null;             // ids along the found path, or null
		this.pathEdges = new Set();   // 'a|b' keys of links on the path (both orders)
		this.cardCache = new Map();   // id -> hover card HTML (cleared when the graph data changes)
		this.cardVersion = -1;
		this.build();
		this.unsub = this.data.onChange(() => this.rebuild(false));
		this.start();
	}

	/* --- DOM ---------------------------------------------------------------- */

	build() {
		const root = this.panel.getElement();
		this.root = root;
		root.classList.add('gv-host');
		root.innerHTML = '';
		const wrap = document.createElement('div');
		wrap.className = 'gv-root';
		wrap.innerHTML = `
			<canvas class="gv-canvas"></canvas>
			<div class="gv-top">
				<div class="gv-modes" role="tablist">
					<button class="gv-mode" data-mode="global" title="All pages">Global</button>
					<button class="gv-mode" data-mode="local" title="The open page and its neighbours">Local</button>
				</div>
				<input class="gv-search" type="search" placeholder="Search pages…" spellcheck="false">
				<span class="gv-stats"></span>
			</div>
			<button class="gv-gear" title="Graph settings"><i class="ti ti-adjustments-horizontal"></i></button>
			<div class="gv-drawer"></div>
			<div class="gv-path" hidden>
				<div class="gv-path-fields">
					<div class="gv-path-field"><i class="ti ti-circle-dot"></i>
						<input data-end="from" type="text" placeholder="From page…" spellcheck="false" autocomplete="off">
						<div class="gv-suggest" hidden></div></div>
					<button class="gv-icon-btn gv-path-swap" title="Swap"><i class="ti ti-arrows-up-down"></i></button>
					<div class="gv-path-field"><i class="ti ti-flag"></i>
						<input data-end="to" type="text" placeholder="To page…" spellcheck="false" autocomplete="off">
						<div class="gv-suggest" hidden></div></div>
					<button class="gv-icon-btn gv-path-close" title="Close (Esc)"><i class="ti ti-x"></i></button>
				</div>
				<div class="gv-path-result"></div>
			</div>
			<div class="gv-explore" hidden>
				<div class="gv-explore-trail"></div>
				<div class="gv-explore-btns">
					<button class="gv-explore-back" title="Back (Backspace)"><i class="ti ti-arrow-back-up"></i> Back</button>
					<button class="gv-explore-open" title="Open this page (Enter)"><i class="ti ti-external-link"></i> Open</button>
					<button class="gv-explore-exit" title="Stop exploring (Esc)"><i class="ti ti-x"></i></button>
				</div>
				<div class="gv-explore-hint">Click a linked page or use the arrow keys to move</div>
			</div>
			<div class="gv-zoom">
				<button data-z="explore" title="Explore: walk from page to page"><i class="ti ti-compass"></i></button>
				<button data-z="path" title="Find the path between two pages"><i class="ti ti-route"></i></button>
				<button data-z="in" title="Zoom in"><i class="ti ti-plus"></i></button>
				<button data-z="out" title="Zoom out"><i class="ti ti-minus"></i></button>
				<button data-z="fit" title="Fit to screen"><i class="ti ti-focus-centered"></i></button>
			</div>
			<div class="gv-message" hidden></div>
			<div class="gv-tip" hidden></div>`;
		root.appendChild(wrap);
		wrap.tabIndex = -1;           // focusable, so it receives keys while exploring
		this.wrap = wrap;
		this.canvas = wrap.querySelector('.gv-canvas');
		this.ctx = this.canvas.getContext('2d');
		this.msg = wrap.querySelector('.gv-message');
		this.tip = wrap.querySelector('.gv-tip');
		this.stats = wrap.querySelector('.gv-stats');
		this.drawer = wrap.querySelector('.gv-drawer');
		this.searchEl = wrap.querySelector('.gv-search');
		this.searchEl.value = this.settings.search || '';

		let searchTimer = 0;
		this.searchEl.addEventListener('input', () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => { this.setSetting('search', this.searchEl.value, 'filter'); }, 150);
		});
		wrap.querySelectorAll('.gv-mode').forEach(b => b.addEventListener('click', () => {
			this.setSetting('mode', b.dataset.mode, 'filter');
			this.fitPending = true;
		}));
		wrap.querySelector('.gv-gear').addEventListener('click', () => {
			this.settings.drawerOpen = !this.settings.drawerOpen;
			gvSaveSettings(this.settings);
			this.renderDrawer();
		});
		wrap.querySelectorAll('.gv-zoom button').forEach(b => b.addEventListener('click', () => {
			const z = b.dataset.z;
			if (z === 'fit') this.fit(true);
			else if (z === 'explore') { if (this.explore) this.stopExplore(); else this.startExplore(); }
			else if (z === 'path') { if (this.pathOpen) this.closePath(); else this.openPath(); }
			else this.zoomAt(this.w / 2, this.h / 2, z === 'in' ? 1.3 : 1 / 1.3);
		}));

		this.bindPath();
		this.bindExplore();
		this.bindPointer();
		this.resizeObs = new ResizeObserver(() => this.resize());
		this.resizeObs.observe(wrap);
		this.resize();
		this.renderTop();
		this.renderDrawer();
	}

	renderTop() {
		this.wrap.querySelectorAll('.gv-mode').forEach(b => b.classList.toggle('is-active', b.dataset.mode === this.settings.mode));
		try { this.panel.setTitle(this.settings.mode === 'local' ? 'Local graph' : 'Graph view'); } catch (e) { /* ignore */ }
	}

	renderDrawer() {
		const s = this.settings;
		const d = this.drawer;
		d.classList.toggle('is-open', !!s.drawerOpen);
		this.wrap.querySelector('.gv-gear').classList.toggle('is-active', !!s.drawerOpen);
		if (!s.drawerOpen) { d.innerHTML = ''; return; }
		const local = s.mode === 'local';

		const fmt = (key, v) => key === 'textSize' || key === 'localDepth' || key === 'linkDistance' ? String(Math.round(v)) : Number(v).toFixed(2);
		const slider = (key, label, min, max, step) => `
			<label class="gv-slider"><span class="gv-slider-label">${label}</span>
				<span class="gv-slider-row"><output data-out="${key}">${fmt(key, s[key])}</output>
				<input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${s[key]}"></span></label>`;
		const toggle = (key, label, hint) => `
			<label class="gv-row gv-toggle"${hint ? ` title="${gvEsc(hint)}"` : ''}><span>${label}</span>
				<input type="checkbox" data-key="${key}" ${s[key] ? 'checked' : ''}><i></i></label>`;
		const section = (id, title, body) => `
			<div class="gv-section ${s.sections[id] ? 'is-open' : ''}" data-section="${id}">
				<button class="gv-section-head"><i class="ti ti-chevron-right"></i>${title}</button>
				<div class="gv-section-body">${body}</div>
			</div>`;

		const customGroups = (s.groups || []).map((g, i) => `
			<div class="gv-row gv-cgroup" data-gid="${gvEsc(g.id)}">
				<input type="color" data-gcolor="${gvEsc(g.id)}" value="${gvEsc(g.color)}" title="Group colour">
				<input type="text" class="gv-gquery" data-gquery="${gvEsc(g.id)}" value="${gvEsc(g.query)}" placeholder="e.g. tag:#idea or collection:Books" spellcheck="false">
				<span class="gv-group-count" data-gcount="${gvEsc(g.id)}"></span>
				<button class="gv-icon-btn" data-gup="${i}" title="Move up (first matching group wins)" ${i === 0 ? 'disabled' : ''}><i class="ti ti-arrow-up"></i></button>
				<button class="gv-icon-btn" data-gdel="${gvEsc(g.id)}" title="Delete group"><i class="ti ti-trash"></i></button>
			</div>`).join('');

		const collections = this.groupList().map(g => `
			<div class="gv-row gv-group ${s.hidden[g.guid] ? 'is-hidden' : ''}">
				<input type="color" data-color="${g.guid}" value="${this.collColor(g.guid)}" title="Change colour">
				<span class="gv-group-name">${gvEsc(g.name)}</span>
				<span class="gv-group-count">${g.count}</span>
				<button class="gv-eye" data-eye="${g.guid}" title="${s.hidden[g.guid] ? 'Show' : 'Hide'}">
					<i class="ti ${s.hidden[g.guid] ? 'ti-eye-off' : 'ti-eye'}"></i></button>
			</div>`).join('');

		d.innerHTML = `
			<div class="gv-drawer-head"><span>Graph settings</span>
				<span class="gv-head-btns">
					<button class="gv-icon-btn gv-reset" title="Restore default settings (keeps your groups and colours)"><i class="ti ti-restore"></i></button>
					<button class="gv-icon-btn gv-close" title="Close settings"><i class="ti ti-x"></i></button>
				</span></div>
			${section('filters', 'Filters',
				(local ? slider('localDepth', 'Depth', 1, 4, 1) +
					toggle('localIncoming', 'Incoming links', 'Pages that link to the open page') +
					toggle('localOutgoing', 'Outgoing links', 'Pages the open page links to') +
					toggle('localNeighbours', 'Neighbour links', 'Links between the surrounding pages') : '') +
				toggle('showInline', 'Links in text', 'References written in page content') +
				toggle('showProperty', 'Links in fields', 'Links from fields such as Author, Host, Guest and Page Link') +
				toggle('showTags', 'Tags', 'Show #tags as their own nodes') +
				toggle('showOrphans', 'Orphans', 'Pages without any links') +
				toggle('showJournal', 'Journal pages'))}
			${section('groups', 'Groups',
				customGroups +
				'<button class="gv-wide-btn gv-new-group"><i class="ti ti-plus"></i> New group</button>' +
				'<div class="gv-hint">Colour pages that match a search. Use words from the title, <code>tag:#name</code>, <code>collection:Books</code>, or <code>-word</code> to exclude. The first matching group wins.</div>')}
			${section('collections', 'Collections',
				toggle('colorByCollection', 'Colour by collection') +
				(collections || '<div class="gv-row gv-muted">No collections</div>'))}
			${section('display', 'Display',
				toggle('arrows', 'Arrows') + toggle('showDetails', 'Page details on hover', 'Show fields such as Author and Status in the hover card') + slider('textFade', 'Text fade threshold', 0, 3, 0.1) +
				slider('textSize', 'Text size', 9, 20, 1) +
				slider('nodeSize', 'Node size', 0.3, 3, 0.05) + slider('linkWidth', 'Link thickness', 0.2, 4, 0.1) +
				'<button class="gv-wide-btn gv-animate"><i class="ti ti-player-play"></i> Animate</button>')}
			${section('forces', 'Forces',
				slider('centerForce', 'Centre force', 0, 1, 0.01) + slider('repelForce', 'Repel force', 0, 20, 0.5) +
				slider('linkForce', 'Link force', 0, 1, 0.01) + slider('linkDistance', 'Link distance', 20, 300, 1))}`;

		d.querySelectorAll('.gv-section-head').forEach(h => h.addEventListener('click', () => {
			const id = h.parentElement.dataset.section;
			s.sections[id] = !s.sections[id];
			gvSaveSettings(s);
			h.parentElement.classList.toggle('is-open', s.sections[id]);
		}));
		const kindOf = key => ({
			localDepth: 'filter', localIncoming: 'filter', localOutgoing: 'filter', localNeighbours: 'filter',
			showInline: 'filter', showProperty: 'filter', showTags: 'tags', showOrphans: 'filter', showJournal: 'filter',
			colorByCollection: 'draw', arrows: 'draw', showDetails: 'draw', textFade: 'draw', textSize: 'draw', nodeSize: 'draw', linkWidth: 'draw',
			centerForce: 'force', repelForce: 'force', linkForce: 'force', linkDistance: 'force',
		}[key] || 'draw');
		d.querySelectorAll('input[type=range]').forEach(inp => inp.addEventListener('input', () => {
			const key = inp.dataset.key;
			const out = d.querySelector(`output[data-out="${key}"]`);
			if (out) out.textContent = fmt(key, parseFloat(inp.value));
			this.setSetting(key, parseFloat(inp.value), kindOf(key));
		}));
		d.querySelectorAll('input[type=checkbox]').forEach(inp => inp.addEventListener('change', () => {
			this.setSetting(inp.dataset.key, inp.checked, kindOf(inp.dataset.key));
		}));
		d.querySelectorAll('input[data-color]').forEach(inp => inp.addEventListener('input', () => {
			s.colors[inp.dataset.color] = inp.value;
			gvSaveSettings(s);
			this.plugin.broadcast('draw');
		}));
		d.querySelectorAll('.gv-eye').forEach(b => b.addEventListener('click', () => {
			const g = b.dataset.eye;
			if (s.hidden[g]) delete s.hidden[g]; else s.hidden[g] = true;
			gvSaveSettings(s);
			this.plugin.broadcast('filter');
			this.plugin.broadcast('drawer');
		}));

		// Custom groups
		const groupById = id => (s.groups || []).find(g => g.id === id);
		d.querySelector('.gv-new-group').addEventListener('click', () => {
			const used = new Set((s.groups || []).map(g => g.color));
			const color = GV_PALETTE.find(c => !used.has(c)) || GV_PALETTE[(s.groups || []).length % GV_PALETTE.length];
			s.groups = (s.groups || []).concat([{ id: 'g' + Date.now().toString(36), query: '', color }]);
			gvSaveSettings(s);
			s.sections.groups = true;
			this.plugin.broadcast('drawer');
			const inputs = d.querySelectorAll('.gv-gquery');
			if (inputs.length) inputs[inputs.length - 1].focus();
		});
		let queryTimer = 0;
		d.querySelectorAll('.gv-gquery').forEach(inp => inp.addEventListener('input', () => {
			const g = groupById(inp.dataset.gquery);
			if (!g) return;
			g.query = inp.value;
			gvSaveSettings(s);
			clearTimeout(queryTimer);
			queryTimer = setTimeout(() => this.plugin.broadcast('groups', null, this), 250);
		}));
		d.querySelectorAll('input[data-gcolor]').forEach(inp => inp.addEventListener('input', () => {
			const g = groupById(inp.dataset.gcolor);
			if (!g) return;
			g.color = inp.value;
			gvSaveSettings(s);
			this.plugin.broadcast('groups', null, this);
		}));
		d.querySelectorAll('[data-gdel]').forEach(b => b.addEventListener('click', () => {
			s.groups = (s.groups || []).filter(g => g.id !== b.dataset.gdel);
			gvSaveSettings(s);
			this.plugin.broadcast('groups');
			this.plugin.broadcast('drawer');
		}));
		d.querySelectorAll('[data-gup]').forEach(b => b.addEventListener('click', () => {
			const i = parseInt(b.dataset.gup, 10);
			if (i < 1) return;
			const arr = s.groups.slice();
			[arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
			s.groups = arr;
			gvSaveSettings(s);
			this.plugin.broadcast('groups');
			this.plugin.broadcast('drawer');
		}));
		this.updateGroupCounts();

		const anim = d.querySelector('.gv-animate');
		if (anim) anim.addEventListener('click', () => this.animate());
		d.querySelector('.gv-close').addEventListener('click', () => {
			s.drawerOpen = false;
			gvSaveSettings(s);
			this.renderDrawer();
		});
		d.querySelector('.gv-reset').addEventListener('click', () => {
			const keep = { drawerOpen: true, sections: s.sections, groups: s.groups, colors: s.colors };
			Object.keys(s).forEach(k => delete s[k]);
			Object.assign(s, JSON.parse(JSON.stringify(GV_DEFAULTS)), keep);
			gvSaveSettings(s);
			this.searchEl.value = '';
			this.plugin.broadcast('all');
		});
	}

	groupList() {
		const counts = new Map();
		for (const n of this.data.nodes.values()) counts.set(n.coll, (counts.get(n.coll) || 0) + 1);
		const out = [];
		for (const c of this.data.collections.values()) if (counts.get(c.guid)) out.push({ guid: c.guid, name: c.name, count: counts.get(c.guid) });
		out.sort((a, b) => a.name.localeCompare(b.name));
		if (counts.get('__tags')) out.push({ guid: '__tags', name: 'Tags', count: counts.get('__tags') });
		return out;
	}

	collColor(guid) {
		const s = this.settings;
		if (s.colors[guid]) return s.colors[guid];
		if (guid === '__tags') return '#9aa0a6';
		const keys = Array.from(this.data.collections.keys()).sort();
		const i = keys.indexOf(guid);
		return GV_PALETTE[(i < 0 ? 0 : i) % GV_PALETTE.length];
	}

	/** Colour of a node: first matching custom group, else its collection (or neutral when collection colours are off). */
	nodeColor(sn) {
		if (sn.groupColor) return sn.groupColor;
		const coll = sn.node ? sn.node.coll : '';
		if (this.settings.colorByCollection || coll === '__tags') return this.collColor(coll);
		return this.theme ? this.theme.muted : '#888';
	}

	setSetting(key, value, kind) {
		this.settings[key] = value;
		gvSaveSettings(this.settings);
		this.plugin.broadcast(kind, key);
	}

	/** React to a settings change made in any graph panel. */
	apply(kind, key, origin) {
		if (this.destroyed) return;
		if (kind === 'all') {
			this.searchEl.value = this.settings.search || '';
			this.renderTop();
			this.renderDrawer();
			this.applyForces();
			if (this.settings.showTags) this.loadTags(); else this.rebuild(true);
			return;
		}
		if (kind === 'drawer') { this.renderDrawer(); return; }
		if (kind === 'groups') {
			// Re-colour; other open graphs also refresh their drawer (not this one, to keep typing focus).
			if (origin && origin !== this && this.drawer.classList.contains('is-open')) this.renderDrawer();
			this.rebuild(false);
			return;
		}
		if (kind === 'filter') {
			this.renderTop();
			// Only re-render the drawer when its layout changes (the depth slider appears in local mode);
			// re-rendering while a slider is being dragged would interrupt the drag.
			if (key === 'mode' && this.drawer.classList.contains('is-open')) this.renderDrawer();
			if (key === 'mode') this.selected = null;
			this.rebuild(true);
			return;
		}
		if (kind === 'tags') {
			if (this.settings.showTags) this.loadTags(); else this.rebuild(true);
			return;
		}
		if (kind === 'force') { this.applyForces(); this.sim.reheat(0.4); this.wake(); return; }
		this.needsDraw = true; this.wake();
	}

	async loadTags() {
		this.showMessage('Scanning tags…');
		try { await this.data.ensureTags(); this.data.notify(); } finally { this.showMessage(null); }
		this.rebuild(true);
	}

	applyForces() {
		const s = this.settings;
		// The local graph has few nodes, so give it more room to keep labels apart.
		const spread = s.mode === 'local' ? 2 : 1;
		this.sim.params = { center: s.centerForce, repel: s.repelForce * spread, link: s.linkForce, distance: s.linkDistance * spread };
	}

	showMessage(text) {
		if (!text) { this.msg.hidden = true; this.msg.textContent = ''; return; }
		this.msg.hidden = false;
		this.msg.textContent = text;
	}

	/* --- Visible subgraph --------------------------------------------------- */

	rebuild(reheat) {
		if (this.destroyed) return;
		const s = this.settings;
		const data = this.data;
		const q = (s.search || '').trim();
		const searchTerms = gvParseQuery(q);
		const groups = (s.groups || []).map(g => ({ g, terms: gvParseQuery(g.query) })).filter(x => x.terms.length);
		// tag: queries need the tags of every page; scan them once in the background.
		if ((gvQueryUsesTags(searchTerms) || groups.some(x => gvQueryUsesTags(x.terms))) && data.loaded && !data.tagsLoaded && !data.tagsLoading) {
			data.ensureTags().then(() => data.notify());
		}
		const tagsByPage = new Map();
		for (const e of data.edges.values()) if (e.kind === 'tag') {
			if (!tagsByPage.has(e.s)) tagsByPage.set(e.s, new Set());
			tagsByPage.get(e.s).add(e.t.slice(4));
		}
		this.tagsByPage = tagsByPage;
		this.computePath();
		const pathIds = new Set(this.path || []);

		// 1. node filter
		const allowed = new Set();
		for (const n of data.nodes.values()) {
			if (n.kind === 'tag' && !s.showTags) continue;
			if (s.hidden[n.coll]) continue;
			if (n.journal && !s.showJournal) continue;
			if (searchTerms.length && !gvMatches(searchTerms, n, data, tagsByPage)) continue;
			allowed.add(n.id);
		}

		// The open page is always part of the local graph, even if filtered out.
		this.centerId = s.mode === 'local' ? this.plugin.currentRecordGuid : null;
		if (this.centerId && data.nodes.has(this.centerId)) allowed.add(this.centerId);
		// So is a found path, even through pages the search would hide.
		for (const id of pathIds) allowed.add(id);

		// 2. adjacency among allowed nodes
		const adj = new Map();
		const links = [];
		const outAdj = new Map(), inAdj = new Map();
		for (const e of data.edges.values()) {
			if (e.kind === 'tag' && !s.showTags) continue;
			if (e.kind === 'link' && !((e.line && s.showInline) || (e.prop && s.showProperty))) continue;
			if (!allowed.has(e.s) || !allowed.has(e.t)) continue;
			links.push(e);
			if (!adj.has(e.s)) adj.set(e.s, new Set());
			if (!adj.has(e.t)) adj.set(e.t, new Set());
			adj.get(e.s).add(e.t); adj.get(e.t).add(e.s);
			if (!outAdj.has(e.s)) outAdj.set(e.s, new Set());
			if (!inAdj.has(e.t)) inAdj.set(e.t, new Set());
			outAdj.get(e.s).add(e.t); inAdj.get(e.t).add(e.s);
		}

		// 3. local mode: breadth-first from the open page, following outgoing and/or incoming links
		let keep = allowed;
		const level = new Map();
		if (s.mode === 'local') {
			keep = new Set();
			if (this.centerId && data.nodes.has(this.centerId)) {
				keep.add(this.centerId);
				level.set(this.centerId, 0);
				let frontier = [this.centerId];
				for (let d = 0; d < s.localDepth; d++) {
					const next = [];
					for (const id of frontier) {
						const nbs = [];
						if (s.localOutgoing) for (const nb of outAdj.get(id) || []) nbs.push(nb);
						if (s.localIncoming) for (const nb of inAdj.get(id) || []) nbs.push(nb);
						for (const nb of nbs) if (!keep.has(nb)) { keep.add(nb); level.set(nb, d + 1); next.push(nb); }
					}
					frontier = next;
				}
			}
			for (const id of pathIds) keep.add(id);
		}
		// In the local graph, only show links that fit the direction settings:
		// away from the centre = outgoing, towards it = incoming, same distance = a neighbour link.
		const localLinkOk = e => {
			if (s.mode !== 'local') return true;
			if (this.pathEdges.has(e.s + '|' + e.t)) return true;
			const ls = level.get(e.s), lt = level.get(e.t);
			if (ls === undefined || lt === undefined) return false;
			if (lt > ls) return s.localOutgoing;
			if (ls > lt) return s.localIncoming;
			return s.localNeighbours;
		};

		// 4. orphans
		if (!s.showOrphans) {
			const linked = new Set();
			for (const e of links) if (keep.has(e.s) && keep.has(e.t) && localLinkOk(e)) { linked.add(e.s); linked.add(e.t); }
			keep = new Set(Array.from(keep).filter(id => linked.has(id) || id === this.centerId || pathIds.has(id)));
		}

		// 5. sim nodes — reuse positions, spawn new nodes next to a neighbour
		const prevCount = this.visible.length;
		const simNodes = [];
		const neighbours = new Map();
		let spawnIndex = 0;
		for (const id of keep) {
			let sn = this.positions.get(id);
			if (!sn) {
				let anchor = null;
				for (const nb of adj.get(id) || []) { const p = this.positions.get(nb); if (p) { anchor = p; break; } }
				const i = spawnIndex++ + this.positions.size;
				const r = anchor ? 20 + Math.random() * 20 : 12 * Math.sqrt(0.5 + i);
				const a = anchor ? Math.random() * Math.PI * 2 : i * Math.PI * (3 - Math.sqrt(5));
				sn = { id, x: (anchor ? anchor.x : 0) + r * Math.cos(a), y: (anchor ? anchor.y : 0) + r * Math.sin(a), vx: 0, vy: 0, fx: null, fy: null, deg: 0 };
				this.positions.set(id, sn);
			}
			sn.node = data.nodes.get(id);
			sn.groupColor = null;
			for (const x of groups) if (gvMatches(x.terms, sn.node, data, tagsByPage)) { sn.groupColor = x.g.color; break; }
			simNodes.push(sn);
			neighbours.set(id, new Set());
		}
		const simLinks = [];
		for (const e of links) {
			if (!keep.has(e.s) || !keep.has(e.t) || !localLinkOk(e)) continue;
			const a = this.positions.get(e.s), b = this.positions.get(e.t);
			if (!a || !b) continue;
			simLinks.push({ source: a, target: b, kind: e.kind });
			neighbours.get(e.s).add(e.t); neighbours.get(e.t).add(e.s);
		}
		this.visible = simNodes;
		this.visibleLinks = simLinks;
		this.neighbours = neighbours;
		this.applyForces();
		this.sim.setGraph(simNodes, simLinks);
		if (this.centerId && s.mode === 'local') {
			const c = this.positions.get(this.centerId);
			if (c) { c.fx = null; c.fy = null; }
		}
		if (reheat || simNodes.length !== prevCount) this.sim.reheat(prevCount === 0 ? 1 : 0.35);

		// stats + messages
		const pages = simNodes.filter(n => n.node && n.node.kind === 'page').length;
		const tags = simNodes.length - pages;
		const linkCount = simLinks.filter(l => l.kind === 'link').length;
		this.stats.textContent = `${pages} page${pages === 1 ? '' : 's'}${tags ? ` · ${tags} tag${tags === 1 ? '' : 's'}` : ''} · ${linkCount} link${linkCount === 1 ? '' : 's'}`;
		if (!data.loaded) { /* loading message is handled by start() */ }
		else if (s.mode === 'local' && !this.centerId) this.showMessage('Open a page in another panel to see its local graph.');
		else if (!simNodes.length) this.showMessage(q ? `No pages match “${q}”.` : 'Nothing to show with the current filters.');
		else this.showMessage(null);

		if (this.hover && !this.positions.get(this.hover.id)) this.hover = null;
		if (this.explore && !neighbours.has(this.explore.id)) this.stopExplore();
		else if (this.explore) this.renderExplore();
		if (this.pathOpen) this.renderPathResult();
		// Refresh the Groups list when collections appear (e.g. after the first load) or counts change.
		const groupSig = this.groupList().map(g => g.guid).join(',');
		if (this.drawer.classList.contains('is-open')) {
			if (groupSig !== this.groupSig) this.renderDrawer();
			else this.updateGroupCounts();
		}
		this.groupSig = groupSig;
		this.needsDraw = true;
		this.wake();
	}

	updateGroupCounts() {
		const counts = new Map(this.groupList().map(g => [g.guid, g.count]));
		this.drawer.querySelectorAll('.gv-group').forEach(row => {
			const inp = row.querySelector('input[data-color]');
			const el = row.querySelector('.gv-group-count');
			if (inp && el) el.textContent = counts.get(inp.dataset.color) || 0;
		});
		// custom groups: how many visible pages each group colours
		const byGroup = new Map();
		for (const sn of this.visible) if (sn.groupColor) {
			const g = (this.settings.groups || []).find(x => x.color === sn.groupColor && gvMatches(gvParseQuery(x.query), sn.node, this.data, this.tagsByPage || new Map()));
			if (g) byGroup.set(g.id, (byGroup.get(g.id) || 0) + 1);
		}
		this.drawer.querySelectorAll('[data-gcount]').forEach(el => {
			const g = (this.settings.groups || []).find(x => x.id === el.dataset.gcount);
			el.textContent = g && g.query.trim() ? (byGroup.get(g.id) || 0) : '';
		});
	}

	/* --- Path finder ---------------------------------------------------------- */

	/** Find the shortest path between the chosen pages, using the current link and collection filters. */
	computePath() {
		this.path = null;
		this.pathEdges = new Set();
		const from = this.pathFrom, to = this.pathTo;
		if (!from || !to) return;
		const s = this.settings, data = this.data;
		if (!data.nodes.has(from) || !data.nodes.has(to)) return;
		const ok = id => {
			if (id === from || id === to) return true;
			const n = data.nodes.get(id);
			if (!n) return false;
			if (n.kind === 'tag' && !s.showTags) return false;
			if (s.hidden[n.coll]) return false;
			if (n.journal && !s.showJournal) return false;
			return true;
		};
		const adj = new Map();
		const add = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
		for (const e of data.edges.values()) {
			if (e.kind === 'tag' && !s.showTags) continue;
			if (e.kind === 'link' && !((e.line && s.showInline) || (e.prop && s.showProperty))) continue;
			if (!ok(e.s) || !ok(e.t)) continue;
			add(e.s, e.t); add(e.t, e.s);
		}
		const path = gvShortestPath(adj, from, to);
		if (!path) return;
		this.path = path;
		for (let i = 0; i < path.length - 1; i++) {
			this.pathEdges.add(path[i] + '|' + path[i + 1]);
			this.pathEdges.add(path[i + 1] + '|' + path[i]);
		}
	}

	openPath() {
		if (this.explore) this.stopExplore();
		this.pathOpen = true;
		this.pathEl.hidden = false;
		this.wrap.querySelector('[data-z="path"]').classList.add('is-active');
		// Start from the selected page, or the page open in the other panel.
		const start = (this.selected && this.selected.node && this.selected.node.kind === 'page' && this.selected.id)
			|| (this.data.nodes.has(this.plugin.currentRecordGuid) ? this.plugin.currentRecordGuid : null);
		if (start && !this.pathFrom) this.setPathEnd('from', start, true);
		this.renderPathResult();
		const empty = this.pathEl.querySelector(this.pathFrom ? 'input[data-end="to"]' : 'input[data-end="from"]');
		try { empty.focus({ preventScroll: true }); } catch (e) { empty.focus(); }
	}

	closePath() {
		this.pathOpen = false;
		this.pathFrom = this.pathTo = null;
		this.path = null;
		this.pathEdges = new Set();
		this.pathEl.hidden = true;
		this.pathEl.querySelectorAll('input').forEach(i => { i.value = ''; });
		this.pathEl.querySelectorAll('.gv-suggest').forEach(el => { el.hidden = true; });
		this.wrap.querySelector('[data-z="path"]').classList.remove('is-active');
		this.rebuild(false);
	}

	/** Set one end of the path ('from' or 'to') to a page id (or null). */
	setPathEnd(end, id, quiet) {
		if (end === 'from') this.pathFrom = id; else this.pathTo = id;
		const inp = this.pathEl.querySelector(`input[data-end="${end}"]`);
		const n = id && this.data.nodes.get(id);
		inp.value = n ? n.label : '';
		inp.parentElement.querySelector('.gv-suggest').hidden = true;
		if (quiet) return;
		this.rebuild(false);
		if (this.path) {
			const ns = this.path.map(x => this.positions.get(x)).filter(Boolean);
			this.fitPending = false;
			this.fit(true, ns);
		} else if (!this.pathFrom || !this.pathTo) {
			const other = this.pathEl.querySelector(`input[data-end="${end === 'from' ? 'to' : 'from'}"]`);
			if (!other.value) try { other.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
		}
	}

	renderPathResult() {
		const el = this.pathEl.querySelector('.gv-path-result');
		const label = id => { const n = this.data.nodes.get(id); return n ? n.label : '?'; };
		if (!this.pathFrom || !this.pathTo) {
			el.innerHTML = '<span class="gv-muted">Type two page names, or click two pages on the graph.</span>';
			return;
		}
		if (!this.path) {
			el.innerHTML = `<span class="gv-muted">No connection between <b>${gvEsc(label(this.pathFrom))}</b> and <b>${gvEsc(label(this.pathTo))}</b> with the current filters.</span>`;
			return;
		}
		const steps = this.path.length - 1;
		const parts = [];
		this.path.forEach((id, i) => {
			if (i > 0) {
				const a = this.path[i - 1];
				const fwd = this.data.edges.has(a + '>' + id), back = this.data.edges.has(id + '>' + a);
				const arrow = fwd && back ? '↔' : back ? '←' : '→';
				const how = fwd && back ? 'They link to each other' : back ? `${label(id)} links to ${label(a)}` : `${label(a)} links to ${label(id)}`;
				parts.push(`<span class="gv-path-arrow" title="${gvEsc(how)}">${arrow}</span>`);
			}
			parts.push(`<button class="gv-chip" data-open="${gvEsc(id)}" title="Open page">${gvEsc(label(id))}</button>`);
		});
		el.innerHTML = `<span class="gv-muted">${steps === 0 ? 'Same page' : steps + ' step' + (steps === 1 ? '' : 's')}:</span> ${parts.join(' ')}`;
		el.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', ev => {
			this.plugin.openRecord(b.dataset.open, this.panel, ev.metaKey || ev.ctrlKey);
		}));
	}

	/** Pages whose title contains the text: titles starting with it first, then the most linked. */
	suggestPages(text) {
		const q = text.trim().toLowerCase();
		if (!q) return [];
		const out = [];
		for (const n of this.data.nodes.values()) {
			if (n.kind !== 'page') continue;
			const i = n.label.toLowerCase().indexOf(q);
			if (i >= 0) out.push({ n, score: (i === 0 ? 0 : 1) });
		}
		out.sort((a, b) => a.score - b.score || b.n.degree - a.n.degree || a.n.label.localeCompare(b.n.label));
		return out.slice(0, 8).map(x => x.n);
	}

	bindPath() {
		const bar = this.wrap.querySelector('.gv-path');
		this.pathEl = bar;
		bar.querySelector('.gv-path-close').addEventListener('click', () => this.closePath());
		bar.querySelector('.gv-path-swap').addEventListener('click', () => {
			const f = this.pathFrom, t = this.pathTo;
			this.setPathEnd('from', t, true);
			this.setPathEnd('to', f);
		});
		bar.querySelectorAll('input[data-end]').forEach(inp => {
			const end = inp.dataset.end;
			const box = inp.parentElement.querySelector('.gv-suggest');
			let items = [], active = 0;
			const show = () => {
				items = this.suggestPages(inp.value);
				active = 0;
				if (!items.length) { box.hidden = true; return; }
				box.innerHTML = items.map((n, i) => {
					const c = this.data.collections.get(n.coll);
					return `<button data-i="${i}" class="${i === active ? 'is-active' : ''}"><span>${gvEsc(n.label)}</span><small>${gvEsc(c ? c.name : '')}</small></button>`;
				}).join('');
				box.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', ev => {
					ev.preventDefault();   // keep focus in the input until the choice is made
					this.setPathEnd(end, items[+b.dataset.i].id);
				}));
				box.hidden = false;
			};
			const mark = () => box.querySelectorAll('button').forEach((b, i) => b.classList.toggle('is-active', i === active));
			inp.addEventListener('input', () => {
				// Typing replaces a chosen page.
				if ((end === 'from' ? this.pathFrom : this.pathTo)) {
					if (end === 'from') this.pathFrom = null; else this.pathTo = null;
					this.rebuild(false);
				}
				show();
			});
			inp.addEventListener('focus', () => { if (!(end === 'from' ? this.pathFrom : this.pathTo)) show(); });
			inp.addEventListener('blur', () => { setTimeout(() => { box.hidden = true; }, 100); });
			inp.addEventListener('keydown', ev => {
				ev.stopPropagation();   // keep Thymer's own shortcuts out of the text field
				if (ev.key === 'ArrowDown' && items.length) { active = (active + 1) % items.length; mark(); ev.preventDefault(); }
				else if (ev.key === 'ArrowUp' && items.length) { active = (active - 1 + items.length) % items.length; mark(); ev.preventDefault(); }
				else if (ev.key === 'Enter') { if (!box.hidden && items[active]) this.setPathEnd(end, items[active].id); ev.preventDefault(); }
				else if (ev.key === 'Escape') { if (!box.hidden) box.hidden = true; else this.closePath(); ev.preventDefault(); }
			});
		});
	}

	/* --- Explore mode ------------------------------------------------------------ */

	/** Walk the graph one link at a time, starting from a page (or the selected / open / most linked page). */
	startExplore(id) {
		const visible = x => x && this.neighbours.has(x);
		if (!visible(id)) {
			id = [this.selected && this.selected.id, this.centerId, this.plugin.currentRecordGuid].find(visible) || null;
			if (!id && this.visible.length) id = this.visible.reduce((a, b) => ((b.node && b.node.degree) > (a.node && a.node.degree) ? b : a)).id;
		}
		if (!visible(id)) return;
		if (this.pathOpen) this.closePath();
		this.explore = { id, trail: [], free: false };
		this.selected = null;
		this.fitPending = false;
		try { this.wrap.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
		this.exploreEl.hidden = false;
		this.wrap.querySelector('[data-z="explore"]').classList.add('is-active');
		this.renderExplore();
		this.followExplore(true);
	}

	stopExplore() {
		if (!this.explore) return;
		this.explore = null;
		this.exploreEl.hidden = true;
		this.wrap.querySelector('[data-z="explore"]').classList.remove('is-active');
		this.needsDraw = true;
		this.wake();
	}

	exploreTo(id) {
		const ex = this.explore;
		if (!ex || id === ex.id || !this.neighbours.has(id)) return;
		ex.trail.push(ex.id);
		if (ex.trail.length > 100) ex.trail.shift();
		ex.id = id;
		ex.free = false;
		this.renderExplore();
		this.followExplore(true);
	}

	exploreBack(toIndex) {
		const ex = this.explore;
		if (!ex || !ex.trail.length) return;
		const i = toIndex == null ? ex.trail.length - 1 : toIndex;
		const id = ex.trail[i];
		ex.trail = ex.trail.slice(0, i);
		if (!this.neighbours.has(id)) { this.renderExplore(); return; }
		ex.id = id;
		ex.free = false;
		this.renderExplore();
		this.followExplore(true);
	}

	/** Move to the linked page that lies most nearly in the direction (dx, dy) on screen. */
	exploreDir(dx, dy) {
		const ex = this.explore;
		const cur = ex && this.positions.get(ex.id);
		if (!cur) return;
		let best = null, bestScore = Infinity;
		for (const id of this.neighbours.get(ex.id) || []) {
			const n = this.positions.get(id);
			if (!n) continue;
			const vx = n.x - cur.x, vy = n.y - cur.y;
			const len = Math.hypot(vx, vy) || 1;
			const cos = (vx * dx + vy * dy) / len;
			if (cos < 0.25) continue;                 // more than ~75° off: not in that direction
			const score = (1 - cos) * 4 + len / 1000;   // mostly the angle, then the closer page
			if (score < bestScore) { bestScore = score; best = id; }
		}
		if (best) this.exploreTo(best);
	}

	/** Centre the camera on the explored page (smoothly, or one easing step while the layout moves). */
	followExplore(smooth) {
		const ex = this.explore;
		const sn = ex && this.positions.get(ex.id);
		if (!sn) return;
		const k = smooth ? gvClamp(Math.max(this.view.k, 1.1), 0.05, 2.5) : this.view.k;
		const top = (this.topInset || 0) + 44;
		const bottom = this.exploreEl.offsetHeight + 20;
		const cy = top + Math.max(80, this.h - top - bottom) / 2;
		const target = { k, x: this.w / 2 - sn.x * k, y: cy - sn.y * k };
		if (smooth) { this.animateView(target); return; }
		this.view.x += (target.x - this.view.x) * 0.2;
		this.view.y += (target.y - this.view.y) * 0.2;
	}

	renderExplore() {
		const ex = this.explore;
		if (!ex) return;
		const label = id => { const n = this.data.nodes.get(id); return n ? n.label : '?'; };
		const from = Math.max(0, ex.trail.length - 4);
		const crumbs = [];
		if (from > 0) crumbs.push('<span class="gv-muted">…</span>');
		for (let i = from; i < ex.trail.length; i++) crumbs.push(`<button class="gv-crumb" data-back="${i}" title="Go back here">${gvEsc(label(ex.trail[i]))}</button>`);
		const links = (this.neighbours.get(ex.id) || new Set()).size;
		crumbs.push(`<b>${gvEsc(label(ex.id))}</b><span class="gv-muted"> · ${links} link${links === 1 ? '' : 's'}</span>`);
		const trail = this.exploreEl.querySelector('.gv-explore-trail');
		trail.innerHTML = crumbs.join('<i class="ti ti-chevron-right gv-muted"></i>');
		trail.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => this.exploreBack(+b.dataset.back)));
		this.exploreEl.querySelector('.gv-explore-back').disabled = !ex.trail.length;
		const node = this.data.nodes.get(ex.id);
		this.exploreEl.querySelector('.gv-explore-open').disabled = !node || node.kind !== 'page';
		this.needsDraw = true;
		this.wake();
	}

	bindExplore() {
		this.exploreEl = this.wrap.querySelector('.gv-explore');
		this.exploreEl.querySelector('.gv-explore-back').addEventListener('click', () => this.exploreBack());
		this.exploreEl.querySelector('.gv-explore-exit').addEventListener('click', () => this.stopExplore());
		this.exploreEl.querySelector('.gv-explore-open').addEventListener('click', ev => {
			if (this.explore) this.plugin.openRecord(this.explore.id, this.panel, ev.metaKey || ev.ctrlKey);
		});
		this.wrap.addEventListener('keydown', ev => {
			if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
			let handled = true;
			if (this.explore) {
				switch (ev.key) {
					case 'ArrowLeft': this.exploreDir(-1, 0); break;
					case 'ArrowRight': this.exploreDir(1, 0); break;
					case 'ArrowUp': this.exploreDir(0, -1); break;
					case 'ArrowDown': this.exploreDir(0, 1); break;
					case 'Backspace': this.exploreBack(); break;
					case 'Enter': { const n = this.data.nodes.get(this.explore.id); if (n && n.kind === 'page') this.plugin.openRecord(n.id, this.panel, ev.metaKey || ev.ctrlKey); break; }
					case 'Escape': this.stopExplore(); break;
					default: handled = false;
				}
			} else if (ev.key === 'Escape' && this.pathOpen) this.closePath();
			else handled = false;
			if (handled) { ev.preventDefault(); ev.stopPropagation(); }
		});
	}

	/** Re-centre the local graph on a newly opened page. */
	setCenter() {
		if (this.settings.mode !== 'local') return;
		this.fitPending = true;
		this.rebuild(true);
	}

	animate() {
		let i = 0;
		for (const sn of this.visible) {
			const r = 8 * Math.sqrt(0.5 + i);
			const a = i * Math.PI * (3 - Math.sqrt(5));
			sn.x = r * Math.cos(a); sn.y = r * Math.sin(a); sn.vx = 0; sn.vy = 0; sn.fx = null; sn.fy = null;
			i++;
		}
		this.sim.alpha = 1;
		this.fitPending = true;
		this.wake();
	}

	/* --- Lifecycle ------------------------------------------------------------ */

	async start() {
		if (!this.data.loaded) {
			this.showMessage('Building graph…');
			try {
				await this.data.ensureLoaded(p => { if (!this.destroyed) this.showMessage(`Building graph… ${p.done} / ${p.total} pages`); });
			} catch (e) {
				console.error('[graph-view]', e);
				this.showMessage('Could not load the graph: ' + (e && e.message ? e.message : e));
				return;
			}
		}
		if (this.destroyed) return;
		this.showMessage(null);
		this.fitPending = true;
		if (this.settings.showTags && !this.data.tagsLoaded) await this.loadTags();
		else this.rebuild(true);
		if (this.destroyed) return;
		this.ready = true;
		if (this.onReady) { const fn = this.onReady; this.onReady = null; try { fn(this); } catch (e) { console.error('[graph-view]', e); } }
	}

	destroy() {
		this.destroyed = true;
		cancelAnimationFrame(this.raf);
		clearTimeout(this.fallbackTimer);
		cancelAnimationFrame(this.anim);
		if (this.unsub) this.unsub();
		if (this.resizeObs) this.resizeObs.disconnect();
		if (this.onKey) window.removeEventListener('keydown', this.onKey);
	}

	/**
	 * How far the panel's own title bar (back/forward, title, split, close) reaches over the graph.
	 * Thymer draws that bar on top of the panel content, so the graph's controls must sit below it.
	 */
	measureTopInset() {
		let inset = 0;
		try {
			const wrapTop = this.wrap.getBoundingClientRect().top;
			const panel = this.wrap.closest('.panel') || (this.panel.getElement && this.panel.getElement().closest('.panel'));
			if (panel) {
				for (const bar of panel.querySelectorAll('.panel-bar, .panel-titlebar, .panel-header')) {
					if (bar.contains(this.wrap) || this.wrap.contains(bar)) continue;
					const br = bar.getBoundingClientRect();
					if (br.height > 0 && br.top <= wrapTop + 4) inset = Math.max(inset, br.bottom - wrapTop);
				}
			}
		} catch (e) { inset = 0; }
		return Math.max(0, Math.round(inset));
	}

	resize() {
		const r = this.wrap.getBoundingClientRect();
		const inset = this.measureTopInset();
		if (inset !== this.topInset) {
			this.topInset = inset;
			this.wrap.style.setProperty('--gv-top-inset', inset + 'px');
		}
		this.w = Math.max(1, r.width);
		this.h = Math.max(1, r.height);
		this.dpr = window.devicePixelRatio || 1;
		this.canvas.width = Math.round(this.w * this.dpr);
		this.canvas.height = Math.round(this.h * this.dpr);
		this.canvas.style.width = this.w + 'px';
		this.canvas.style.height = this.h + 'px';
		this.theme = null;
		this.needsDraw = true;
		this.wake();
	}

	wake() {
		if (this.destroyed || this.raf) return;
		this.raf = requestAnimationFrame(() => this.frame());
		// Animation frames can be paused (e.g. an unfocused desktop window); keep the layout settling anyway.
		clearTimeout(this.fallbackTimer);
		this.fallbackTimer = setTimeout(() => {
			if (!this.raf) return;
			cancelAnimationFrame(this.raf);
			this.raf = 0;
			this.frame();
		}, 120);
	}

	frame() {
		this.raf = 0;
		clearTimeout(this.fallbackTimer);
		if (this.destroyed) return;
		this.frames = (this.frames || 0) + 1;
		try { this.frameInner(); } catch (e) {
			this.lastError = String(e && e.stack || e);
			console.error('[graph-view]', e);
		}
	}

	frameInner() {
		if (!this.root.isConnected) { this.plugin.dropView(this); return; }
		let active = false;
		if (this.sim.running()) {
			const t0 = performance.now();
			let steps = 0;
			do { this.sim.tick(); steps++; } while (this.sim.running() && steps < 3 && performance.now() - t0 < 8);
			active = true;
			if (this.fitPending && this.visible.length) this.fit(false);
			if (this.fitPending && this.visible.length && this.sim.alpha < 0.08) this.fitPending = false;
			if (this.explore && !this.explore.free && !this.anim) this.followExplore(false);
		}
		if (active || this.needsDraw) { this.draw(); this.needsDraw = false; }
		if (active || this.anim) this.wake();
	}

	/* --- Camera ------------------------------------------------------------------ */

	/** Fit the view to all visible nodes, or to `nodes` when given. */
	fit(smooth, nodes) {
		const ns = nodes && nodes.length ? nodes : this.visible;
		if (!ns.length) return;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const n of ns) { if (n.x < x0) x0 = n.x; if (n.x > x1) x1 = n.x; if (n.y < y0) y0 = n.y; if (n.y > y1) y1 = n.y; }
		const pad = 60;
		const bw = Math.max(x1 - x0, 40), bh = Math.max(y1 - y0, 40);
		const top = (this.topInset || 0) + 44;   // keep clear of the title bar and the graph's own top controls
		const availH = Math.max(80, this.h - top);
		const k = gvClamp(Math.min((this.w - pad * 2) / bw, (availH - pad * 2) / bh), 0.05, 1.6);
		const target = { k, x: this.w / 2 - ((x0 + x1) / 2) * k, y: top + availH / 2 - ((y0 + y1) / 2) * k };
		if (smooth) this.animateView(target);
		else {
			const t = 0.25;
			this.view.k += (target.k - this.view.k) * t;
			this.view.x += (target.x - this.view.x) * t;
			this.view.y += (target.y - this.view.y) * t;
		}
		this.needsDraw = true;
		this.wake();
	}

	animateView(target) {
		const from = Object.assign({}, this.view);
		const t0 = performance.now();
		const dur = 350;
		const step = () => {
			if (this.destroyed) return;
			const t = Math.min(1, (performance.now() - t0) / dur);
			const e = 1 - Math.pow(1 - t, 3);
			this.view.k = from.k + (target.k - from.k) * e;
			this.view.x = from.x + (target.x - from.x) * e;
			this.view.y = from.y + (target.y - from.y) * e;
			this.needsDraw = true;
			if (t < 1) { this.anim = requestAnimationFrame(step); } else { this.anim = 0; }
			this.wake();
		};
		cancelAnimationFrame(this.anim);
		this.anim = requestAnimationFrame(step);
	}

	zoomAt(sx, sy, factor) {
		this.fitPending = false;
		const k = gvClamp(this.view.k * factor, 0.03, 6);
		const wx = (sx - this.view.x) / this.view.k, wy = (sy - this.view.y) / this.view.k;
		this.view.k = k;
		this.view.x = sx - wx * k;
		this.view.y = sy - wy * k;
		this.needsDraw = true;
		this.wake();
	}

	toWorld(sx, sy) { return { x: (sx - this.view.x) / this.view.k, y: (sy - this.view.y) / this.view.k }; }

	/** Node radius on screen: grows with zoom, but only half as fast past 1x so close-ups stay readable. */
	screenRadius(sn) {
		const k = this.view.k;
		const r = this.radius(sn);
		return Math.max(1.5, k <= 1 ? r * k : r * (1 + (k - 1) * 0.5));
	}

	radius(sn) {
		const deg = sn.node ? sn.node.degree : 0;
		const base = sn.node && sn.node.kind === 'tag' ? 3.5 : 5;
		return (base + Math.sqrt(deg) * 2.2) * this.settings.nodeSize;
	}

	nodeAt(sx, sy) {
		const p = this.toWorld(sx, sy);
		let best = null, bestD = Infinity;
		const slack = 4 / this.view.k;
		for (const n of this.visible) {
			const dx = n.x - p.x, dy = n.y - p.y;
			const d = Math.sqrt(dx * dx + dy * dy);
			const r = this.screenRadius(n) / this.view.k + slack;
			if (d <= r && d < bestD) { best = n; bestD = d; }
		}
		return best;
	}

	/* --- Input ------------------------------------------------------------------ */

	bindPointer() {
		const c = this.canvas;
		const pos = ev => { const r = c.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };

		c.addEventListener('wheel', ev => {
			ev.preventDefault();
			const p = pos(ev);
			const delta = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
			this.zoomAt(p.x, p.y, Math.exp(-delta * (ev.ctrlKey ? 0.01 : 0.0015)));
		}, { passive: false });

		c.addEventListener('pointerdown', ev => {
			try { c.setPointerCapture(ev.pointerId); } catch (e) { /* synthetic or already-released pointer */ }
			const p = pos(ev);
			this.pointers.set(ev.pointerId, p);
			if (this.pointers.size === 2) {
				const [a, b] = Array.from(this.pointers.values());
				this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: this.view.k };
				this.drag = null;
				return;
			}
			try { this.wrap.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
			const n = this.nodeAt(p.x, p.y);
			this.drag = { node: n, start: p, last: p, moved: false, button: ev.button, mod: ev.metaKey || ev.ctrlKey, alt: ev.altKey };
			if (n) { n.fx = n.x; n.fy = n.y; }
			this.fitPending = false;
		});

		c.addEventListener('pointermove', ev => {
			const p = pos(ev);
			if (this.pointers.has(ev.pointerId)) this.pointers.set(ev.pointerId, p);
			if (this.pinch && this.pointers.size === 2) {
				const [a, b] = Array.from(this.pointers.values());
				const d = Math.hypot(a.x - b.x, a.y - b.y);
				const factor = (this.pinch.k * d / this.pinch.d) / this.view.k;
				this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, factor);
				return;
			}
			const dr = this.drag;
			if (dr) {
				if (!dr.moved && Math.hypot(p.x - dr.start.x, p.y - dr.start.y) > 4) dr.moved = true;
				if (dr.node) {
					if (dr.moved) {
						const w = this.toWorld(p.x, p.y);
						dr.node.fx = w.x; dr.node.fy = w.y;
						this.sim.alphaTarget = 0.25;
						this.sim.reheat(0.25);
					}
				} else if (dr.moved) {
					if (this.explore) this.explore.free = true;   // the user took the camera
					this.view.x += p.x - dr.last.x;
					this.view.y += p.y - dr.last.y;
				}
				dr.last = p;
				this.needsDraw = true;
				this.wake();
				return;
			}
			const n = this.nodeAt(p.x, p.y);
			if (n !== this.hover) {
				this.hover = n;
				c.style.cursor = n ? 'pointer' : 'grab';
				this.needsDraw = true;
				this.wake();
			}
			this.updateTip(n, p);
		});

		const end = ev => {
			this.pointers.delete(ev.pointerId);
			if (this.pinch) { if (this.pointers.size < 2) this.pinch = null; return; }
			const dr = this.drag;
			this.drag = null;
			if (!dr) return;
			if (dr.node) {
				dr.node.fx = null; dr.node.fy = null;
				this.sim.alphaTarget = 0;
				if (!dr.moved && ev.type === 'pointerup' && dr.button === 0) {
					if (dr.alt || ev.altKey) this.startExplore(dr.node.id);   // Alt/Option-click: explore from here
					else this.open(dr.node, dr.mod || ev.metaKey || ev.ctrlKey);
				}
			} else if (!dr.moved && ev.type === 'pointerup' && this.selected && !this.explore) {
				this.selected = null;
			}
			this.needsDraw = true;
			this.wake();
		};
		c.addEventListener('pointerup', end);
		c.addEventListener('pointercancel', end);
		c.addEventListener('pointerleave', () => {
			if (this.drag) return;
			if (this.hover) { this.hover = null; this.needsDraw = true; this.wake(); }
			this.updateTip(null);
		});
		c.addEventListener('dblclick', ev => {
			const p = pos(ev);
			if (!this.nodeAt(p.x, p.y)) this.fit(true);
		});
	}

	/** Contents of the hover card: collection, number of links, the page's filled-in fields and when it was edited. */
	cardHtml(node) {
		const coll = this.data.collections.get(node.coll);
		const where = node.kind === 'tag' ? 'Tag' : (coll ? coll.name : '');
		let html = `<span>${gvEsc(where)} · ${node.degree} link${node.degree === 1 ? '' : 's'}</span>`;
		if (node.kind !== 'page' || !this.settings.showDetails) return html;
		let rec = null;
		try { rec = this.plugin.data.getRecord(node.id); } catch (e) { rec = null; }
		if (!rec) return html;
		const rows = [];
		for (const f of (coll && coll.cardFields) || []) {
			const v = gvFieldText(rec, f);
			// skip empty fields and ones that only repeat the page title
			if (v && v.toLowerCase() !== node.label.toLowerCase()) rows.push(`<dt>${gvEsc(f.label)}</dt><dd>${gvEsc(v)}</dd>`);
			if (rows.length >= GV_CARD_MAX_FIELDS) break;
		}
		if (rows.length) html += `<dl class="gv-tip-fields">${rows.join('')}</dl>`;
		let updated = null;
		try { updated = rec.getUpdatedAt && rec.getUpdatedAt(); } catch (e) { updated = null; }
		const when = gvFmtDate(updated);
		if (when) html += `<span class="gv-tip-date">Edited ${gvEsc(when)}</span>`;
		return html;
	}

	/** Info card under the hovered page's label. */
	updateTip(n) {
		if (!n || !n.node) { this.tip.hidden = true; return; }
		if (this.cardVersion !== this.data.version) { this.cardCache.clear(); this.cardVersion = this.data.version; }
		const key = n.id + (this.settings.showDetails ? '+' : '-');
		let html = this.cardCache.get(key);
		if (html === undefined) { html = this.cardHtml(n.node); this.cardCache.set(key, html); }
		if (this.tip.dataset.key !== key) { this.tip.innerHTML = html; this.tip.dataset.key = key; }
		this.tip.hidden = false;
		const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
		const k = this.view.k;
		const sx = n.x * k + this.view.x, sy = n.y * k + this.view.y;
		// Below the dot, far enough down to clear the mouse pointer (the title is drawn above the dot).
		const r = this.screenRadius(n);
		let x = sx - tw / 2, y = sy + Math.max(r, 20) + 8;
		if (y + th > this.h - 8) {
			// No room below: put the card beside the dot instead.
			y = sy - th / 2;
			x = sx + r + 14;
			if (x + tw > this.w - 4) x = sx - r - 14 - tw;
		}
		x = gvClamp(x, 4, Math.max(4, this.w - tw - 4));
		this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(4, y))}px)`;
	}

	open(sn, newPanel) {
		const node = sn.node;
		if (!node) return;
		// While exploring, a click moves to that page instead of opening it.
		if (this.explore) { this.exploreTo(sn.id); return; }
		// While choosing a path, clicks fill in the missing end.
		if (this.pathOpen && node.kind === 'page' && (!this.pathFrom || !this.pathTo)) {
			this.setPathEnd(this.pathFrom ? 'to' : 'from', sn.id);
			return;
		}
		// Keep the clicked node highlighted with its neighbours until the background is clicked.
		this.selected = sn;
		this.needsDraw = true;
		this.wake();
		if (node.kind === 'tag') return;
		const now = performance.now();
		if (this.lastOpen && this.lastOpen.id === node.id && now - this.lastOpen.t < 500) return; // ignore double-click
		this.lastOpen = { id: node.id, t: now };
		this.plugin.openRecord(node.id, this.panel, newPanel);
	}

	/* --- Rendering ------------------------------------------------------------- */

	readTheme() {
		const cs = getComputedStyle(this.root);
		const v = (name, fb) => { const x = (cs.getPropertyValue(name) || '').trim(); return x || fb; };
		const text = v('--text-color', v('--ed-text-color', v('--text-default', '#d0d0d0')));
		return {
			text,
			muted: v('--text-muted', '#888'),
			line: v('--text-muted', '#888'),
			accent: v('--color-primary-500', v('--link-color', '#7aa2f7')),
			bg: v('--panel-bg-color', v('--bg-color', '#1a1a1a')),
			font: cs.fontFamily || 'system-ui, sans-serif',
		};
	}

	draw() {
		const ctx = this.ctx;
		if (!this.theme || (this.themeAt || 0) < performance.now() - 2000) { this.theme = this.readTheme(); this.themeAt = performance.now(); }
		const th = this.theme;
		const s = this.settings;
		const { k, x: tx, y: ty } = this.view;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		ctx.clearRect(0, 0, this.w, this.h);

		if (this.selected && !this.positions.has(this.selected.id)) this.selected = null;
		if (this.selected && !this.visible.includes(this.selected)) this.selected = null;
		const dragNode = this.drag && this.drag.node ? this.drag.node : null;
		const ex = this.explore ? this.positions.get(this.explore.id) || null : null;
		const focus = dragNode || this.hover || ex || this.selected;
		const near = focus ? this.neighbours.get(focus.id) || new Set() : null;
		const exNear = ex ? this.neighbours.get(ex.id) || new Set() : null;
		// A found path is highlighted on its own unless a page is hovered, dragged or explored.
		const pathSet = this.path ? new Set(this.path) : null;
		const usePath = !!pathSet && !dragNode && !this.hover && !ex;
		const dim = usePath || !!focus;
		const isHot = n => usePath ? pathSet.has(n.id) : (!focus || n === focus || near.has(n.id));
		const isHotLink = l => usePath ? this.pathEdges.has(l.source.id + '|' + l.target.id) : !!focus && (l.source === focus || l.target === focus);
		const seg = l => { ctx.moveTo(l.source.x * k + tx, l.source.y * k + ty); ctx.lineTo(l.target.x * k + tx, l.target.y * k + ty); };

		// links
		const lw = Math.max(0.3, s.linkWidth * Math.min(1.4, Math.max(0.5, k)));
		ctx.lineWidth = lw;
		ctx.strokeStyle = th.line;
		ctx.globalAlpha = dim ? 0.12 : 0.45;
		ctx.beginPath();
		for (const l of this.visibleLinks) if (!isHotLink(l)) seg(l);
		ctx.stroke();
		if (dim) {
			ctx.globalAlpha = 0.95;
			ctx.strokeStyle = th.accent;
			ctx.lineWidth = lw * (usePath ? 2.4 : 1.6);
			ctx.beginPath();
			for (const l of this.visibleLinks) if (isHotLink(l)) seg(l);
			ctx.stroke();
		}
		// a path stays faintly visible while another page is hovered
		if (pathSet && !usePath) {
			ctx.globalAlpha = 0.45;
			ctx.strokeStyle = th.accent;
			ctx.lineWidth = lw * 2;
			ctx.beginPath();
			for (const l of this.visibleLinks) if (this.pathEdges.has(l.source.id + '|' + l.target.id)) seg(l);
			ctx.stroke();
		}
		// explore: the trail walked so far, as a dashed line
		if (ex && this.explore.trail.length) {
			const pts = this.explore.trail.concat([ex.id]).map(id => this.positions.get(id)).filter(Boolean);
			ctx.globalAlpha = 0.7;
			ctx.strokeStyle = th.accent;
			ctx.lineWidth = Math.max(1.5, lw * 1.4);
			ctx.setLineDash([5, 5]);
			ctx.beginPath();
			pts.forEach((p, i) => { const x = p.x * k + tx, y = p.y * k + ty; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
			ctx.stroke();
			ctx.setLineDash([]);
		}

		// arrows
		if (s.arrows && k > 0.25) {
			for (const l of this.visibleLinks) {
				const hot = isHotLink(l);
				ctx.globalAlpha = dim ? (hot ? 0.95 : 0.12) : 0.6;
				ctx.fillStyle = hot ? th.accent : th.line;
				const sx = l.source.x * k + tx, sy = l.source.y * k + ty;
				const ex = l.target.x * k + tx, ey = l.target.y * k + ty;
				const ang = Math.atan2(ey - sy, ex - sx);
				const r = this.screenRadius(l.target) + 1.5;
				const ax = ex - Math.cos(ang) * r, ay = ey - Math.sin(ang) * r;
				const size = Math.max(4, 5 * Math.min(1.5, k));
				ctx.beginPath();
				ctx.moveTo(ax, ay);
				ctx.lineTo(ax - Math.cos(ang - 0.45) * size, ay - Math.sin(ang - 0.45) * size);
				ctx.lineTo(ax - Math.cos(ang + 0.45) * size, ay - Math.sin(ang + 0.45) * size);
				ctx.closePath();
				ctx.fill();
			}
		}

		// nodes
		for (const n of this.visible) {
			const r = this.screenRadius(n);
			const x = n.x * k + tx, y = n.y * k + ty;
			if (x < -r || y < -r || x > this.w + r || y > this.h + r) continue;
			ctx.globalAlpha = isHot(n) ? 1 : 0.18;
			ctx.fillStyle = n === focus && !usePath ? th.accent : this.nodeColor(n);
			ctx.beginPath();
			ctx.arc(x, y, r, 0, Math.PI * 2);
			ctx.fill();
			const ring = n.id === this.centerId || n === ex || (pathSet && (n.id === this.pathFrom || n.id === this.pathTo));
			if (ring) {
				ctx.globalAlpha = 1;
				ctx.lineWidth = 2;
				ctx.strokeStyle = th.accent;
				ctx.beginPath();
				ctx.arc(x, y, r + 3, 0, Math.PI * 2);
				ctx.stroke();
			}
		}

		// labels
		// Labels fade in as you zoom in; well-connected pages get their label a little earlier.
		const fullAt = 0.6 + s.textFade * 0.6;          // zoom at which an average label is fully visible
		const fontSize = this.settings.textSize || 12;
		ctx.font = `${fontSize}px ${th.font}`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		ctx.fillStyle = th.text;
		for (const n of this.visible) {
			const isCenter = n.id === this.centerId;
			const deg = n.node ? n.node.degree : 0;
			const at = fullAt / (1 + 0.18 * Math.sqrt(deg));
			let a = gvClamp((k - at * 0.75) / (at * 0.25), 0, 1);
			if (isCenter) a = Math.max(a, 1);
			// A path shows the labels along it; explore shows the current page and where you can go next.
			// Otherwise, while a page is hovered (or selected), show only that page's own label.
			if (usePath) a = pathSet.has(n.id) ? 1 : 0;
			else if (ex) a = (n === ex || exNear.has(n.id) || n === this.hover) ? 1 : 0;
			else if (focus) a = n === focus ? 1 : 0;
			if (a <= 0.02) continue;
			const r = this.screenRadius(n);
			// The hovered page's title goes above its dot, out of the way of the mouse pointer.
			const above = n === focus && n === this.hover;
			const x = n.x * k + tx, y = above ? n.y * k + ty - r - 6 : n.y * k + ty + r + 3;
			if (x < -200 || y < -20 || x > this.w + 200 || y > this.h + 20) continue;
			ctx.globalAlpha = a;
			let label = n.node ? n.node.label : n.id;
			if (label.length > 48 && n !== focus) label = label.slice(0, 46) + '…';
			if (above) {
				ctx.textBaseline = 'bottom';
				// a halo in the background colour keeps the title readable over the highlighted links
				ctx.lineJoin = 'round';
				ctx.lineWidth = 4;
				ctx.strokeStyle = th.bg;
				ctx.strokeText(label, x, y);
				ctx.fillText(label, x, y);
				ctx.textBaseline = 'top';
			} else {
				ctx.fillText(label, x, y);
			}
		}
		ctx.globalAlpha = 1;
		// keep the info card attached to the hovered page while the layout moves
		if (this.hover && !this.drag && !this.tip.hidden) this.updateTip(this.hover);
	}
}

/* ------------------------------------------------------------------------ */
/* Plugin                                                                   */
/* ------------------------------------------------------------------------ */

class Plugin extends AppPlugin {
	onLoad() {
		this.settings = gvLoadSettings();
		this.graph = new GVGraphData(this);
		this.views = new Set();
		this.dirty = new Set();
		this.dirtyTimer = 0;
		this.currentRecordGuid = null;
		this.pendingMode = null;

		this.ui.registerCustomPanelType(GV_PANEL_TYPE, panel => this.mountPanel(panel));
		// Graph panels left open from before a reload (app restart, plugin update) still show the old,
		// frozen graph: re-attach a live view to each of them.
		try {
			const suffix = this.getGuid() + '-' + GV_PANEL_TYPE;
			for (const p of this.ui.getPanels() || []) {
				let nav = null;
				try { nav = p.getNavigation(); } catch (e) { nav = null; }
				if (nav && nav.type === 'custom' && typeof nav.subId === 'string' && nav.subId.endsWith(suffix) && p.getElement()) {
					try { this.mountPanel(p); } catch (e) { console.error('[graph-view]', e); }
				}
			}
		} catch (e) { console.error('[graph-view] could not re-attach graph panels', e); }

		this.ui.addSidebarItem({
			label: 'Graph view',
			icon: 'ti-gv-graph',
			tooltip: 'Open the graph of all your pages',
			onClick: () => this.openGraph('global'),
		});
		this.ui.addCommandPaletteCommand({ label: 'Graph view: Open', icon: 'ti-gv-graph', onSelected: () => this.openGraph('global') });
		this.ui.addCommandPaletteCommand({ label: 'Graph view: Open local graph', icon: 'ti-gv-graph', onSelected: () => this.openGraph('local') });
		this.ui.addCommandPaletteCommand({ label: 'Graph view: Explore from this page', icon: 'ti-compass', onSelected: () => this.openGraph(null, v => v.startExplore(this.currentRecordGuid)) });
		this.ui.addCommandPaletteCommand({ label: 'Graph view: Find path between pages', icon: 'ti-route', onSelected: () => this.openGraph(null, v => v.openPath()) });

		this.trackActiveRecord(this.ui.getActivePanel());
		this.events.on('panel.navigated', ev => this.onPanelChange(ev.panel));
		this.events.on('panel.focused', ev => this.onPanelChange(ev.panel));
		this.events.on('panel.closed', ev => {
			for (const v of Array.from(this.views)) if (v.panel === ev.panel || (ev.panel && v.panel.getId && v.panel.getId() === ev.panel.getId())) this.dropView(v);
		});

		const touch = ev => { if (ev && ev.recordGuid) this.markDirty(ev.recordGuid, ev); };
		this.events.on('record.created', ev => {
			if (!this.graph.loaded || !ev.recordGuid) return;
			this.graph.addRecord(ev.recordGuid, ev.collectionGuid);
			this.markDirty(ev.recordGuid, ev);
		});
		this.events.on('record.updated', touch);
		this.events.on('record.moved', ev => {
			if (!this.graph.loaded || !ev.recordGuid) return;
			const n = this.graph.nodes.get(ev.recordGuid);
			if (n && ev.collectionGuid) {
				n.coll = ev.collectionGuid;
				const c = this.graph.collections.get(ev.collectionGuid);
				n.journal = !!(c && c.journal);
			}
			this.markDirty(ev.recordGuid, ev);
		});
		this.events.on('lineitem.created', touch);
		this.events.on('lineitem.updated', touch);
		this.events.on('lineitem.deleted', touch);
		this.events.on('lineitem.moved', touch);
		this.events.on('lineitem.undeleted', touch);
		this.events.on('collection.created', () => this.reloadAll());
		this.events.on('collection.updated', ev => {
			// collection renamed or trashed: refresh names/fields cheaply via full reload when a graph is open
			if (this.views.size) this.reloadAll();
		});
	}

	onUnload() {
		for (const v of Array.from(this.views)) v.destroy();
		this.views.clear();
		clearTimeout(this.dirtyTimer);
	}

	/* --- Panels ---------------------------------------------------------------- */

	mountPanel(panel) {
		for (const v of Array.from(this.views)) if (v.panel === panel || v.root === panel.getElement()) this.dropView(v);
		if (this.pendingMode) { this.settings.mode = this.pendingMode; this.pendingMode = null; gvSaveSettings(this.settings); }
		const view = new GVView(this, panel);
		if (this.pendingAction) { view.onReady = this.pendingAction; this.pendingAction = null; }
		this.views.add(view);
	}

	dropView(v) {
		v.destroy();
		this.views.delete(v);
	}

	isGraphPanel(panel) {
		if (!panel) return false;
		for (const v of this.views) {
			if (v.panel === panel) return true;
			try { if (v.panel.getId() === panel.getId()) return true; } catch (e) { /* ignore */ }
		}
		return false;
	}

	/** Open (or switch to) the graph. `then(view)` runs once the graph has been built. */
	async openGraph(mode, then) {
		// Re-use an open graph panel if there is one.
		for (const v of this.views) {
			if (v.root && v.root.isConnected) {
				if (mode && this.settings.mode !== mode) v.setSetting('mode', mode, 'filter');
				try { this.ui.setActivePanel(v.panel); } catch (e) { /* ignore */ }
				if (then) { if (v.ready) then(v); else v.onReady = then; }
				return;
			}
		}
		this.pendingMode = mode || null;
		this.pendingAction = then || null;
		const active = this.ui.getActivePanel();
		let panel = null;
		try { panel = await this.ui.createPanel(active ? { afterPanel: active } : undefined); } catch (e) { panel = null; }
		if (!panel) panel = active;
		if (!panel) return;
		panel.navigateToCustomType(GV_PANEL_TYPE);
		try { this.ui.setActivePanel(panel); } catch (e) { /* ignore */ }
	}

	async openRecord(guid, fromPanel, newPanel) {
		let target = null;
		if (!newPanel) {
			const panels = (this.ui.getPanels() || []).filter(p => !this.isGraphPanel(p) && !(p.isSidebar && p.isSidebar()));
			const active = this.lastContentPanel && panels.find(p => p.getId() === this.lastContentPanel);
			target = active || panels[0] || null;
		}
		if (!target) {
			try { target = await this.ui.createPanel({ afterPanel: fromPanel }); } catch (e) { target = null; }
		}
		if (!target) target = fromPanel;
		target.navigateTo({ type: 'edit_panel', rootId: guid, subId: null, workspaceGuid: this.getWorkspaceGuid() });
		try { this.ui.setActivePanel(target); } catch (e) { /* ignore */ }
	}

	onPanelChange(panel) {
		if (!panel || this.isGraphPanel(panel)) return;
		this.trackActiveRecord(panel);
	}

	trackActiveRecord(panel) {
		if (!panel || this.isGraphPanel(panel)) return;
		let rec = null;
		try { rec = panel.getActiveRecord(); } catch (e) { rec = null; }
		try { this.lastContentPanel = panel.getId(); } catch (e) { /* ignore */ }
		const guid = rec ? rec.guid : null;
		if (!guid || guid === this.currentRecordGuid) return;
		this.currentRecordGuid = guid;
		for (const v of this.views) v.setCenter();
	}

	broadcast(kind, key, origin) {
		for (const v of this.views) v.apply(kind, key, origin);
	}

	/* --- Live updates ------------------------------------------------------------- */

	markDirty(guid, ev) {
		if (!this.graph.loaded) return;
		if (ev && ev.trashed) { this.graph.removeNode(guid); this.graph.notify(); return; }
		this.dirty.add(guid);
		clearTimeout(this.dirtyTimer);
		this.dirtyTimer = setTimeout(() => this.flushDirty(), 1200);
	}

	async flushDirty() {
		const ids = Array.from(this.dirty);
		this.dirty.clear();
		for (const id of ids) {
			try { await this.graph.refreshOutgoing(id); } catch (e) { console.error('[graph-view]', e); }
		}
		this.graph.notify();
	}

	async reloadAll() {
		if (!this.graph.loaded) return;
		this.graph.loaded = false;
		this.graph.tagsLoaded = false;
		try { await this.graph.ensureLoaded(); } catch (e) { console.error('[graph-view]', e); }
	}
}

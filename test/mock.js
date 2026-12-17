// Minimal stand-in for the Thymer plugin SDK, for local testing only.
(function () {
	const D = window.GV_TEST_DATA;
	const byGuid = new Map();
	const incoming = new Map();
	const collOf = new Map(D.records.map(r => [r.guid, (D.collections.find(c => c.guid === r.coll) || {}).name]));
	for (const e of D.edges) { if (!incoming.has(e[1])) incoming.set(e[1], []); incoming.get(e[1]).push(e[0]); }
	// Test data doesn't say how a link was made: treat Books/Media -> People as field links, the rest as text links.
	const viaOf = (src) => ['Books', 'Media'].includes(collOf.get(src)) ? 'property' : 'line';
	// Made-up fields for the hover card, per collection name.
	const outgoing = new Map();
	for (const e of D.edges) { if (!outgoing.has(e[0])) outgoing.set(e[0], []); outgoing.get(e[0]).push(e[1]); }
	const hash = s => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
	const FIELDS = {
		Books: [{ id: 'title', label: 'title', type: 'text' }, { id: 'updated_at', label: 'Modified', type: 'datetime' }, { label: 'Author', type: 'record' }, { label: 'Year', type: 'number' }, { label: 'Reading status', type: 'choice' }],
		Media: [{ label: 'Type', type: 'choice' }, { label: 'Guest', type: 'record' }, { label: 'Status', type: 'choice' }, { label: 'Description', type: 'text' }],
		People: [{ label: 'Website', type: 'url' }],
	};
	const fieldValue = (r, f) => {
		const h = hash(r.guid + f.label);
		const people = () => (outgoing.get(r.guid) || []).filter(g => collOf.get(g) === 'People').map(g => byGuid.get(g));
		switch (f.label) {
			case 'title': return { texts: [r.name] };
			case 'Author': case 'Guest': return { records: people() };
			case 'Year': return { numbers: [1960 + h % 64] };
			case 'Reading status': return { choices: [['Read', 'Reading', 'Not read'][h % 3]] };
			case 'Type': return { choices: [['Podcast', 'Video', 'Article'][h % 3]] };
			case 'Status': return { choices: [['Done', 'Pending'][h % 2]] };
			case 'Description': return { texts: ['A made-up description of ' + r.name + ' for the offline test page, long enough to wrap onto a second line.'] };
			default: return { texts: [] };
		}
	};
	const mkProp = (r, f) => {
		const v = fieldValue(r, f);
		return {
			name: f.label,
			texts: () => v.texts || [], text: () => (v.texts || [])[0] || null,
			numbers: () => v.numbers || [], number: () => (v.numbers || [])[0] ?? null,
			selectedChoiceLabels: () => v.choices || [], choiceLabel: () => (v.choices || [])[0] || null,
			dates: () => [], linkedRecords: () => v.records || [],
		};
	};
	const mkRecord = r => ({
		guid: r.guid,
		getName: () => r.name,
		getJournalDetails: () => null,
		getBackReferences: () => Promise.resolve((incoming.get(r.guid) || []).map(g => ({ record: byGuid.get(g), kind: viaOf(g), lineItemGuid: null, propertyId: null }))),
		getLineItems: () => Promise.resolve([{ segments: (D.tags[r.guid] || []).map(t => ({ type: 'hashtag', text: t })) }]),
		getAllProperties: () => [],
		prop: label => { const f = (FIELDS[collOf.get(r.guid)] || []).find(x => x.label === label); return f ? mkProp(r, f) : null; },
		getUpdatedAt: () => new Date(Date.UTC(2026, 10, 1 + hash(r.guid) % 40)),
		linkedRecords: () => [],
	});
	for (const r of D.records) byGuid.set(r.guid, mkRecord(r));
	const collections = D.collections.map(c => ({
		getGuid: () => c.guid,
		getName: () => c.name,
		getConfiguration: () => ({ name: c.name, icon: c.icon, fields: FIELDS[c.name] || [] }),
		isJournalPlugin: () => c.journal,
		getAllRecords: () => Promise.resolve(D.records.filter(r => r.coll === c.guid).map(r => byGuid.get(r.guid))),
	}));
	window.GV_MOCK = { byGuid, opened: [], toasts: [] };
	const panels = [];
	const mkPanel = (el, rec) => ({
		id: 'p' + panels.length,
		getId() { return this.id; },
		getNavigation() { return { type: 'edit_panel', subId: null }; },
		getType: () => 'x',
		isSidebar: () => false,
		getElement: () => el,
		setTitle(t) { this.title = t; },
		getActiveRecord: () => rec || null,
		navigateTo(nav) { window.GV_MOCK.opened.push(nav.rootId); },
		navigateToCustomType(id) { window.GV_MOCK.panelFns[id](this); },
	});
	window.GV_MOCK.panelFns = {};
	const contentPanel = mkPanel(document.getElementById('content'), byGuid.get(window.GV_CENTER || D.records[0].guid));
	panels.push(contentPanel);
	window.AppPlugin = class {
		constructor() {
			this.ui = {
				registerCustomPanelType: (id, fn) => { window.GV_MOCK.panelFns[id] = fn; },
				addSidebarItem: () => {}, addCommandPaletteCommand: () => {}, addToaster: t => window.GV_MOCK.toasts.push(t),
				getActivePanel: () => contentPanel,
				getPanels: () => panels.slice(),
				setActivePanel: () => {},
				createPanel: async () => { const p = mkPanel(document.getElementById('graph'), null); panels.push(p); return p; },
			};
			this.data = {
				getAllCollections: () => Promise.resolve(collections),
				getRecord: g => byGuid.get(g) || null,
				getLineItem: () => Promise.resolve(null),
			};
			this.events = { on: () => 'h', off: () => {} };
		}
		getWorkspaceGuid() { return 'WS'; }
		getGuid() { return 'GVPLUGIN'; }
	};
})();

// Copyright 2026 Zyvor AI Labs · https://zyvor.dev
// SPDX-License-Identifier: LicenseRef-Zyvor-Production-2.0

const $ = (s) => document.querySelector(s);
/* ---------- feedback ----------
   saveState(): the persistent state in #status ("Editing…", "Saved", "Not saved"), which is not announced on every keystroke.
   say(): one-off messages. They show in #status for a few seconds then give way to the save state, are announced to screen readers through #sr,
   and failures also raise a toast that stays until dismissed (optionally with an action, e.g. Undo). */
const SAVE = { text: '', title: '' };
let sayTimer = 0, SAY_MS = 6000;
const isErrorMessage = (m) => /^(Could not|Save failed|Upload failed|Rename failed|Backup failed|History failed|Stopped)|\bfailed\b|^Changed elsewhere/i.test(m);
let sayShown = '';                                                     // the one-off message currently in #status, if any
function saveState(text, title = '', quiet = false) {                  // quiet: a background update (e.g. "Saved") must not replace a message nobody has read yet
  SAVE.text = text; SAVE.title = title;
  if (quiet && sayShown) return;
  clearTimeout(sayTimer); sayShown = '';
  const st = $('#status'); if (!st) return; st.textContent = text; st.title = title || text; st.classList.remove('err');
}
function say(msg, opts = {}) {
  const st = $('#status'); if (!st) return; msg = String(msg);
  const kind = opts.kind || (isErrorMessage(msg) ? 'error' : 'info');
  clearTimeout(sayTimer); sayShown = msg; st.textContent = msg; st.title = msg; st.classList.toggle('err', kind === 'error');
  const sr = $('#sr'); if (sr && msg) sr.textContent = msg;
  if (msg && (kind === 'error' || opts.toast || opts.action)) PNUI.toast(msg, { kind, action: opts.action });
  if (msg && kind !== 'error') sayTimer = setTimeout(() => { if (st.textContent === msg) { sayShown = ''; st.textContent = SAVE.text; st.title = SAVE.title || SAVE.text; } }, SAY_MS);
}
let notesVer = 0;                                                  // bumped whenever a note is added, removed or renamed: derived indexes rebuild when it changes
class NoteMap extends Map { set(k, v) { notesVer++; return super.set(k, v); } delete(k) { notesVer++; return super.delete(k); } clear() { notesVer++; super.clear(); } }
let notes = new NoteMap();   // name -> {text, mtime}
/* Encrypted notes: the file on disk holds an armored envelope (n.cipher). While locked, n.text is '' so search, the graph, backlinks and
   find-and-replace see nothing; while unlocked n.text is the plaintext and n.enc the in-memory key (see crypto.js). */
const keyring = new Map();                                          // note name -> unlocked session (never persisted)
const isLocked = (n) => !!(n && n.cipher && !n.enc);
// Every save of an existing note goes through here, so an encrypted note is never written as plaintext, and a locked one is never overwritten.
async function noteBody(n, text) {
  if (!n.cipher) return text;
  if (!n.enc) throw new Error('this note is locked');
  return PNCrypto.encrypt(text, n.enc);
}
async function putNote(n, text, base) {
  const body = await noteBody(n, text);
  const r = await api('/api/note?name=' + encodeURIComponent(n.name), { method: 'PUT', body, headers: base === undefined ? undefined : { 'x-base-mtime': String(base) } });
  if (n.cipher) n.cipher = body;
  return r;
}
let activeTag = null;
let graphOn = false, gRaf = 0, graphScope = 0;   // graphScope: 0 = all notes, 1/2 = neighbourhood of the open note
let cur = null, preview = false, timer = null, dirty = false;
const unsaved = new Set();                   // names of notes with edits that are not on disk yet (dirty is true while this is non-empty)

const api = async (url, opt) => {
  const r = await fetch(url, opt);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
  return r.json();
};
const { esc, linkRe, tagsOf } = MD;
/* Per-note derived data (lowercased text, tags, aliases, resolved link targets) is cached on the note object and recomputed only when that note's text changes.
   This is what keeps search, the tag list and the backlinks panel fast on vaults with thousands of notes. */
const lowerOf = (n) => (n._lwText === n.text ? n._lw : (n._lwText = n.text, n._lw = n.text.toLowerCase()));
const tagsCached = (n) => (n._tgText === n.text ? n._tg : (n._tgText = n.text, n._tg = tagsOf(n.text)));
const aliasesCached = (n) => (n._alText === n.text ? n._al : (n._alText = n.text, n._al = n.text.startsWith('---') ? MD.aliasesOf(n.text) : []));
let aliasMap = null, aliasAt = 0, aliasVer = 0, aliasSig = '';        // frontmatter aliases -> note name (rebuilt lazily; aliasVer changes only when the set of aliases does)
const aliases = () => {
  if (aliasMap && Date.now() - aliasAt < 2000) return aliasMap;
  aliasMap = new Map(); aliasAt = Date.now();
  for (const n of notes.values()) for (const a of aliasesCached(n)) aliasMap.set(a.toLowerCase(), n.name);
  const sig = [...aliasMap].map((e) => e.join('>')).join('|'); if (sig !== aliasSig) { aliasSig = sig; aliasVer++; }
  return aliasMap;
};
// name -> canonical name by lowercase full name or lowercase last path part: the first note in list order wins, as before, but in O(1)
let nameIdx = null, nameIdxVer = -1, nameIdxOf = null;
const nameIndex = () => {
  if (nameIdx && nameIdxVer === notesVer && nameIdxOf === notes) return nameIdx;
  nameIdx = new Map(); nameIdxVer = notesVer; nameIdxOf = notes;
  for (const nm of notes.keys()) { const l = nm.toLowerCase(), b = l.slice(l.lastIndexOf('/') + 1); if (!nameIdx.has(l)) nameIdx.set(l, nm); if (!nameIdx.has(b)) nameIdx.set(b, nm); }
  return nameIdx;
};
const resolve = (t, self = cur) => { t = t.trim(); if (!t) return self; if (notes.has(t)) return t;
  const l = t.toLowerCase(); return nameIndex().get(l) || aliases().get(l) || null; };
// a link target as written, e.g. "Note#Heading", "Note^id", "#Heading" (current note) or an alias -> note name or null
const resolveLink = (t, self = cur) => { const r = resolve(t, self); if (r) return r; const sp = MD.splitTarget(t); return sp.name ? resolve(sp.name, self) : (sp.heading || sp.block) ? self : null; };
// the notes a note links to (as canonical names, in order of first appearance), cached until its text, the set of notes or the aliases change
const targetsOf = (n) => {
  aliases(); const key = notesVer + ':' + aliasVer;                          // refresh the alias index first so the key reflects it
  if (n._tgtText === n.text && n._tgtKey === key) return n._tgt;
  const set = new Set(); for (const m of n.text.matchAll(linkRe)) { const r = resolveLink(m[1], n.name); if (r) set.add(r); }
  n._tgtText = n.text; n._tgtKey = key; n._tgt = set; return set;
};

let folders = [];
// Reloads run one after another: overlapping ones (a window-focus reload plus an explicit one) could finish out of order and let an older, staler result overwrite a newer one.
let loadChain = Promise.resolve();
function load() { const p = loadChain.then(loadNow, loadNow); loadChain = p.catch(() => {}); return p; }
let lastSyncAt = 0;                                                  // when this window last synced, for the footer
let metaOK = true;                                                   // false once we learn the server only has the full /api/notes (e.g. the iPhone app's built-in one)
async function loadNow() {
  const foldersP = api('/api/folders').catch(() => folders);
  let list = null;
  if (metaOK) { try { list = await api('/api/notes?meta=1'); } catch { list = null; } }
  if (!list) list = await api('/api/notes');
  const full = list.length > 0 && typeof list[0].text === 'string';       // an older server ignored ?meta=1 and sent everything
  if (full) metaOK = false;
  folders = await foldersP;
  const keep = [...unsaved].map((nm) => notes.get(nm)).filter(Boolean);      // never replace text the user typed but hasn't saved yet (in any note)
  aliasMap = null;
  const old = notes, next = new NoteMap(), fresh = [], need = [];
  for (const m of list) {
    const prev = old.get(m.name);
    if (full) { const n = { ...m, base: m.mtime }; next.set(m.name, n); fresh.push(n); }
    else if (prev && prev.base === m.mtime && !unsaved.has(m.name)) next.set(m.name, prev);      // unchanged on disk: keep it as it is, parsed (and decrypted, if unlocked)
    else need.push(m.name);
  }
  if (need.length) {                                                     // fetch only what is new or changed, a few requests at a time
    const chunks = []; for (let k = 0; k < need.length; k += 200) chunks.push(need.slice(k, k + 200));
    for (let k = 0; k < chunks.length; k += 3) {
      const got = await Promise.all(chunks.slice(k, k + 3).map((names) => api('/api/notes/read', { method: 'POST', body: JSON.stringify({ names }) })));
      for (const n of got.flat()) { const nn = { ...n, base: n.mtime }; next.set(n.name, nn); fresh.push(nn); }
    }
  }
  notes = next;
  for (const n of fresh) {                                               // encrypted notes: the file holds an envelope; unlock again if this session already knows the key
    if (!PNCrypto.isEnvelope(n.text)) { keyring.delete(n.name); continue; }
    n.cipher = n.text; n.text = '';
    const sess = keyring.get(n.name);
    if (sess) { try { n.text = (await PNCrypto.decrypt(n.cipher, sess)).text; n.enc = sess; } catch { keyring.delete(n.name); } }   // changed elsewhere with another passphrase: lock it
  }
  for (const k of keep) notes.set(k.name, k);
  renderList();
}

const { md, inline: mdInline } = MD.create({ resolve: (t) => resolve(t), embed: (name, h) => {
  const n = notes.get(name); if (!n) return null;
  if (n.cipher) return '*🔒 Encrypted note*';
  const body = MD.frontmatter(n.text).body;
  return h ? MD.section(body, h) : body;
} });

/* ---------- UI ---------- */
let tagsOpen = false;
const savedSearches = () => { try { return JSON.parse(localStorage.getItem('searches') || '[]').filter((x) => typeof x === 'string'); } catch { return []; } };
const setSearches = (a) => { try { localStorage.setItem('searches', JSON.stringify(a.slice(0, 20))); } catch {} };
function renderTags() {
  const counts = new Map();
  for (const n of notes.values()) for (const t of tagsCached(n)) counts.set(t, (counts.get(t) || 0) + 1);
  if (activeTag && !counts.has(activeTag)) activeTag = null;
  const all = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40), cap = tagsOpen ? 40 : 8;
  let shown = all.slice(0, cap);
  if (activeTag && !shown.some(([t]) => t === activeTag)) shown = [...shown.slice(0, cap - 1), all.find(([t]) => t === activeTag)];
  const saved = savedSearches(), cq = $('#q').value.trim();
  const ssHtml = saved.map((x, i) => `<span class="chip ss" data-ss="${i}" title="${esc(x)}">⌕ ${esc(x.length > 18 ? x.slice(0, 17) + '…' : x)}<span class="x" data-ssdel="${i}" title="Remove">×</span></span>`).join('')
    + (cq && !saved.includes(cq) ? `<span class="chip ss" id="sssave" title="Save this search">+ Save search</span>` : '');
  $('#tags').innerHTML = ssHtml + shown.map(([t, c]) => `<span class="chip${t === activeTag ? ' on' : ''}" data-tag="${esc(t)}">#${esc(t)} ${c}</span>`).join('')
    + (all.length > 8 ? `<span class="chip more" id="tagmore">${tagsOpen ? 'Fewer' : `+${all.length - shown.length} more`}</span>` : '');
}
let pins = new Set(); try { pins = new Set(JSON.parse(localStorage.getItem('pins') || '[]')); } catch {}
function savePins() { try { localStorage.setItem('pins', JSON.stringify([...pins])); } catch {} }
function renderPin() { const on = !!cur && pins.has(cur); $('#pin').disabled = $('#exp').disabled = !cur; const b = $('#pin'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.title = on ? 'Unpin from the top of the list' : 'Pin to top of the list'; b.setAttribute('aria-label', on ? 'Unpin' : 'Pin'); }
function notePreview(text, name) {                                 // first line of real content, markdown stripped; headings only if there is nothing else
  const clean = (l) => l.replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)/, '').replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/[*_`=~]/g, '').trim();
  const lines = MD.frontmatter(text).body.split('\n'), title = (name || '').split('/').pop().toLowerCase();
  const ok = (t) => t && !/^(-{3,}|\*{3,})$/.test(t) && t.toLowerCase() !== title;
  for (const l of lines) if (!/^\s*#{1,6}\s/.test(l)) { const t = clean(l); if (ok(t)) return t.slice(0, 120); }
  for (const l of lines) { const t = clean(l); if (ok(t)) return t.slice(0, 120); }
  return '';
}
function relTime(ms) {
  const d = Date.now() - ms, m = 60e3, h = 60 * m, day = 24 * h;
  if (d < m) return 'now'; if (d < h) return Math.floor(d / m) + 'm'; if (d < day) return Math.floor(d / h) + 'h';
  const dt = new Date(ms), now = new Date(); if (d < 2 * day && dt.getDate() !== now.getDate()) return 'Yesterday';
  if (d < 7 * day) return dt.toLocaleDateString(undefined, { weekday: 'short' });
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(dt.getFullYear() !== now.getFullYear() ? { year: '2-digit' } : {}) });
}
// The list is rebuilt on every save and reload; a keyboard user on a row must not lose their place each time, so focus is put back on the same row.
function renderList() {
  const ae = document.activeElement, inList = ae && ae !== document.body && $('#list').contains(ae);
  const key = inList ? (ae.dataset.note !== undefined ? ['data-note', ae.dataset.note] : ae.dataset.folder !== undefined ? ['data-folder', ae.dataset.folder] : ae.id ? ['id', ae.id] : null) : null;
  renderListNow();
  if (key && !$('#list').contains(document.activeElement)) {
    const el = key[0] === 'id' ? document.getElementById(key[1]) : $('#list').querySelector(`[${key[0]}="${CSS.escape(key[1])}"]`);
    if (el && $('#list').contains(el)) { el.tabIndex = 0; el.focus({ preventScroll: true }); }
  }
}
function renderListNow() {
  if (trashMode) return;
  renderTags();
  const pq = MD.parseQuery($('#q').value), q = !MD.emptyQuery(pq);
  let rows = [...notes.values()];
  if (activeTag) rows = rows.filter((n) => tagsCached(n).has(activeTag));
  if (q) rows = rows.filter((n) => MD.searchMatch(pq, n.name, n.text, lowerOf(n)));
  if (view === 'files' && !q && !activeTag) { $('#list').innerHTML = treeHtml(MD.buildTree([...notes.keys()], folders), 0) || '<div class="empty">No notes</div>'; return; }
  rows.sort((a, b) => pins.has(b.name) - pins.has(a.name) || (settings.sort === 'name' ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) : b.mtime - a.mtime));   // pinned first, then by your chosen order
  const listKey = $('#q').value + '|' + activeTag + '|' + view; if (listKey !== renderList.key) { renderList.key = listKey; listLimit = LIST_PAGE; }      // a new search or filter starts from the first page again
  const total = rows.length; if (total > listLimit) rows = rows.slice(0, listLimit);                                                                   // thousands of rows cost real time: show a page, then more on request
  $('#list').innerHTML = rows.map((n) => {
    let snip = '';
    if (q) { const i = MD.searchSnippetAt(pq, n.text);
      if (i >= 0) snip = `<span class="snip">${esc(n.text.slice(Math.max(0, i - 20), i + 50).replace(/\n/g, ' '))}</span>`; }
    if (!isTouch() && !snip && settings.listPreview && !n.cipher) { const pv = notePreview(n.text, n.name); if (pv) snip = `<span class="snip">${esc(pv)}</span>`; }
    if (isTouch() && !snip) snip = `<span class="snip">${n.cipher && !n.enc ? 'Encrypted' : esc(notePreview(n.text, n.name))}</span>`;
    const inner = isTouch() ? `<div class="r1"><span class="nm">${pins.has(n.name) ? '📌 ' : ''}${n.cipher ? '🔒 ' : ''}${esc(n.name.split('/').pop())}</span><span class="tm">${esc(relTime(n.mtime))}</span></div>` : `${pins.has(n.name) ? '📌 ' : ''}${n.cipher ? '🔒 ' : ''}${esc(n.name)}`;
    return `<div class="item${n.name === cur ? ' on' : ''}" data-note="${esc(n.name)}">${inner}${snip}</div>`;
  }).join('') + (!total && q && !/[:"\/-]/.test($('#q').value.trim()) ? `<div class="empty">No notes match “${esc($('#q').value.trim())}”<button id="createFromQuery" class="pri">Create “${esc($('#q').value.trim())}”</button></div>` : '') + (total > rows.length ? `<div class="item more" id="moreRows" role="button">Show ${Math.min(MORE_STEP, total - rows.length)} more · ${total - rows.length} not shown</div>` : '') || '<div class="empty">No notes</div>';
}
const LIST_PAGE = 200, MORE_STEP = 400; let listLimit = LIST_PAGE;
$('#list').addEventListener('click', (e) => {
  if (e.target.closest('#createFromQuery')) { const name = $('#q').value.trim(); $('#q').value = ''; renderList(); open(name, true); return; }
  if (!e.target.closest('#moreRows')) return;
  const shown = $('#list').querySelectorAll('.item:not(.more)').length; listLimit += MORE_STEP; renderList();
  const next = $('#list').querySelectorAll('.item')[shown]; if (next) { next.tabIndex = 0; next.focus(); }          // keyboard users land on the first new row (tabindex first: the a11y layer adds it a moment later)
});
function renderBack() {
  if (!cur) { $('#back').innerHTML = ''; return; }
  const me = notes.get(cur), hits = [];
  for (const n of notes.values()) if (n.name !== cur && targetsOf(n).has(cur)) hits.push(n.name);
  const out = me ? [...targetsOf(me)].filter((r) => r !== cur) : [];
  const short = cur.split('/').pop().toLowerCase();                          // only notes whose text contains the name at all can mention it: a cheap filter before the regex scan
  const um = short.length < 3 ? [] : MD.unlinkedMentions([...notes.values()].filter((n) => n.name !== cur && lowerOf(n).includes(short)), cur);
  const emptyBack = !hits.length && !out.length && !um.length;
  $('#back').style.display = isTouch() && emptyBack ? 'none' : '';
  $('#back').innerHTML = (hits.length ? 'Linked from: ' + hits.map((h) => `<a data-note="${esc(h)}">${esc(h)}</a>`).join('') : isTouch() ? '' : 'No backlinks')
    + (out.length ? `<span class="um" id="outgoing"><b>Links to:</b> ` + out.map((h) => `<a data-note="${esc(h)}">${esc(h)}</a>`).join(' ') + '</span>' : '')
    + (um.length ? `<span class="um" id="um"><b>Unlinked mentions:</b> ` + um.map((u) => `<a data-note="${esc(u.name)}">${esc(u.name)}</a><a data-link="${esc(u.name)}" title="Turn the mention into a [[link]]">link</a>`).join(' ') + '</span>' : '');
}
async function linkMention(from) {
  const n = notes.get(from); if (!n || !cur) return;
  const um = MD.unlinkedMentions([n], cur)[0]; if (!um) return;
  const short = cur.split('/').pop(), orig = n.text.slice(um.index, um.index + short.length);
  const link = n.text.slice(0, um.index) + (cur === orig ? `[[${cur}]]` : `[[${cur}|${orig}]]`) + n.text.slice(um.index + short.length);
  try {
    const r = await putNote(n, link, n.base ?? 0);
    n.text = link; n.base = r.mtime; say(`Linked in ${from}`); renderBack();
  } catch (e) { say('Could not link: ' + e.message); }
}
/* outline: headings of the open note (ignoring fenced code); click to jump */
function headingsOf(text) {
  const out = []; let fence = false, off = 0;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence) { const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/); if (m) out.push({ level: m[1].length, text: m[2], off }); }
    off += line.length + 1;
  }
  return out;
}
function renderOutline() {
  const el = $('#outline'), hs = cur && !graphOn && notes.get(cur) ? headingsOf(notes.get(cur).text) : [];
  el.style.display = hs.length > 1 ? 'block' : 'none';
  el.innerHTML = hs.length > 1 ? 'Outline: ' + hs.map((h, i) => `<a data-h="${i}" class="l${Math.min(h.level, 3)}">${esc(h.text.replace(/[*_`]/g, ''))}</a>`).join('') : '';
}
function gotoHeading(i) {
  const h = headingsOf(notes.get(cur).text)[i]; if (!h) return;
  if (preview) { const el = $('#pv')?.querySelectorAll('h1,h2,h3,h4,h5,h6')[i]; if (el) $('#pane').scrollTop += el.getBoundingClientRect().top - $('#pane').getBoundingClientRect().top - 12; return; }
  if ($('#lp')) return lpGoto(h.off);
  const ed = $('#ed'); if (!ed) return;
  ed.focus(); ed.setSelectionRange(h.off, h.off); caretIntoView(true);
}
function gotoAnchor(h) {
  const i = headingsOf(notes.get(cur).text).findIndex((x) => x.text.replace(/[*_`]/g, '').toLowerCase() === h.toLowerCase());
  if (i >= 0) gotoHeading(i);
}
function gotoBlock(id) {
  const t = notes.get(cur).text, m = new RegExp('(^|\\s)\\^' + id.replace(/[^\w-]/g, '') + '[ \\t]*$', 'm').exec(t); if (!m) return;
  if (preview) { const el = $('#pv')?.querySelector(`[data-blk="${CSS.escape(id)}"]`); if (el) $('#pane').scrollTop += el.getBoundingClientRect().top - $('#pane').getBoundingClientRect().top - 12; return; }
  if ($('#lp')) return lpGoto(m.index);
  const ed = $('#ed'); if (!ed) return;
  ed.focus(); ed.setSelectionRange(m.index, m.index); caretIntoView(true);
}
function updateWC() {
  const t = cur && notes.get(cur) ? notes.get(cur).text : null, el = $('#wc');
  if (t == null || graphOn) { el.textContent = ''; return; }
  const w = (t.match(/\S+/g) || []).length;
  el.textContent = `${w.toLocaleString()} word${w === 1 ? '' : 's'} · ${t.length.toLocaleString()} chars`;
}
function renderPane() {
  if (cur && tabs[ti]) { tabs[ti].preview = preview; saveTabs(); }
  updateWC(); renderPin(); renderOutline(); renderProps(true);
  $('#tog').disabled = $('#del').disabled = !cur;
  if (graphOn) return drawGraph();
  stopGraph(); setIcon('#gr', 'graph', 'Graph view'); $('#gr').title = 'Graph view (Ctrl/Cmd+G)';
  if (!cur) {
    $('#pane').innerHTML = isTouch() ? '<div class="empty">Your notes are in the sidebar.<div class="es-actions"><button id="es-notes">Browse notes</button><button id="es-new">New note</button></div></div>'
      : '';
    if (!isTouch()) PNUI.emptyState($('#pane'), { title: notes.size ? 'Pick a note, or start one' : 'Write your first note', body: `${hintLabel('Ctrl/Cmd+K')} jumps to or creates any note, ${hintLabel('Ctrl/Cmd+N')} starts a new one, ${hintLabel('Ctrl/Cmd+Shift+P')} lists every command.`,
      actions: [{ label: 'New note', primary: true, run: () => newNote() }, { label: 'Today’s note', run: () => plainnote.run('today') }, { label: 'Keyboard shortcuts', run: () => showShortcuts() }, ...(typeof PNTour !== 'undefined' && !PNTour.seen() ? [{ label: 'Take the tour', run: () => PNTour.start() }] : [])] });
    return;
  }
  if (isLocked(notes.get(cur))) return renderLocked();
  const t = notes.get(cur).text;
  setIcon('#tog', preview ? 'pencil' : 'eye', preview ? 'Edit' : 'Preview');
  if (preview) $('#pane').innerHTML = `<div id="pv">${md(t)}</div>`;
  else if (settings.livePreview) lpMount(t);
  else { $('#pane').innerHTML = '<div id="edwrap"><pre id="hl" aria-hidden="true"></pre><textarea id="ed" aria-label="Note editor" spellcheck="' + settings.spellcheck + '" placeholder="Start writing… use [[links]] to connect notes"></textarea></div>';
    const ed = $('#ed'); ed.value = t; syncEditor(); ed.oninput = () => { onInput(); acUpdate(); caretIntoView(); }; ed.onkeydown = (e) => { edKey(e); setTimeout(caretIntoView, 0); }; ed.onblur = () => setTimeout(acHide, 150);
    ed.onpaste = (e) => { const lk = MD.pasteLink(ed.value, ed.selectionStart, ed.selectionEnd, e.clipboardData.getData('text/plain')); if (lk) { e.preventDefault(); applyEdit(ed, lk); return; } if (attach(e.clipboardData.files)) { if ([...e.clipboardData.files].some((f) => /^image\/|^application\/pdf$/.test(f.type))) e.preventDefault(); } };
    ed.ondragover = (e) => { if ([...e.dataTransfer.items].some((i) => /^image\/|^application\/pdf$/.test(i.type))) e.preventDefault(); };
    ed.ondrop = (e) => { if ([...e.dataTransfer.files].some((f) => /^image\/|^application\/pdf$/.test(f.type))) { e.preventDefault(); attach(e.dataTransfer.files); } }; if (!t) ed.focus(); }
}
/* ---------- split: a live, read-only preview of a second note beside the main pane ---------- */
let split = null, splitTimer = 0; try { split = localStorage.getItem('split') || null; } catch {}
function renderSplit() {
  const el = $('#split'), n = split && notes.get(split);
  if (!n) { if (split) { split = null; try { localStorage.removeItem('split'); } catch {} } el.style.display = 'none'; return; }
  el.style.display = 'flex'; $('#sptitle').textContent = n.name.split('/').pop(); $('#sptitle').title = `Open “${n.name}” in the main pane`;
  const pv = $('#sppv'), top = pv.scrollTop;
  pv.innerHTML = isLocked(n) ? '<p style="padding:12px;opacity:.7">🔒 Encrypted note. Unlock it in the main pane to read it here.</p>' : md(n.text); pv.scrollTop = top;
}
const renderSplitSoon = () => { clearTimeout(splitTimer); splitTimer = setTimeout(renderSplit, 250); };
function openSplit(name) { if (!notes.has(name)) return; split = name; try { localStorage.setItem('split', name); } catch {} renderSplit(); }
function closeSplit() { split = null; try { localStorage.removeItem('split'); } catch {} renderSplit(); }
$('#spx').onclick = closeSplit;
$('#sptitle').onclick = () => { if (split) open(split, false); };


/* ---------- settings, custom shortcuts, CSS snippets ---------- */
let settings = MD.normalizeSettings(null);
try { settings = MD.normalizeSettings(JSON.parse(localStorage.getItem('settings') || 'null')); } catch {}
const saveSettings = () => { try { localStorage.setItem('settings', JSON.stringify(settings)); } catch {} };
const READ_FONTS = { serif: '"New York","Iowan Old Style",Palatino,Georgia,serif', mono: 'ui-monospace,Menlo,monospace' };
let hkMap = new Map(), hkCapture = null;
const EXTRA_NAMES = { palette: 'Command palette', switcher: 'Quick switcher', sidebar: 'Toggle sidebar' };
function applySettings() {
  const st = document.documentElement.style;
  st.setProperty('--measure', { normal: '760px', wide: '1040px', full: 'none' }[settings.width]);
  if (READ_FONTS[settings.font]) st.setProperty('--read-font', READ_FONTS[settings.font]); else st.removeProperty('--read-font');
  st.setProperty('--lh', { compact: '1.5', normal: '1.7', relaxed: '1.95' }[settings.lineHeight] || '1.7');
  applyAccent(settings.accent || nativeAccent);
  document.querySelectorAll('#ed,#lp').forEach((el) => { el.spellcheck = settings.spellcheck; });
  hkMap = new Map(Object.entries(settings.hotkeys).map(([id, c]) => [c, id]));
  applySnippets();
}
let snippetList = [], snippetBusy = false;
async function loadSnippets() { try { snippetList = await api('/api/snippets'); } catch { snippetList = []; } return applySnippets(); }
async function applySnippets() {
  if (snippetBusy) return; snippetBusy = true;
  try {
    const want = settings.snippets.filter((n) => snippetList.some((x) => x.name === n));
    document.querySelectorAll('style[data-snippet]').forEach((el) => { if (!want.includes(el.dataset.snippet)) el.remove(); });
    for (const name of want) {
      let css; try { css = await (await fetch('/api/snippet?name=' + encodeURIComponent(name))).text(); } catch { continue; }
      let el = [...document.querySelectorAll('style[data-snippet]')].find((x) => x.dataset.snippet === name);
      if (!el) { el = document.createElement('style'); el.dataset.snippet = name; document.head.appendChild(el); }
      if (el.textContent !== css) el.textContent = css;
    }
  } finally { snippetBusy = false; }
}
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '') || document.documentElement.classList.contains('mac');
function settingsCommands() {
  return [...COMMANDS.filter((c) => c.id !== 'settings').map((c) => ({ id: c.id, name: c.name })), ...Object.entries(EXTRA_NAMES).map(([id, name]) => ({ id, name }))];
}
function renderSettings() {
  const S = settings, sel = (id, val, opts) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${v}"${v === val ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const theme = $('#theme').dataset.mode || 'auto';
  const hk = settingsCommands().map((c) => {
    const combo = S.hotkeys[c.id];
    return `<div class="strow"><span class="l">${esc(c.name)}</span><button class="hk${hkCapture === c.id ? ' rec' : ''}" data-hk="${c.id}">${hkCapture === c.id ? 'Press keys…' : combo ? esc(MD.comboLabel(combo, isMac)) : 'Add'}</button>${combo ? `<button class="x" data-hkclear="${c.id}" aria-label="Clear shortcut" title="Clear">×</button>` : ''}</div>`;
  }).join('');
  $('#stbody').innerHTML = `
    <h4>Appearance</h4>
    <div class="strow"><label for="st-theme">Theme</label>${sel('st-theme', theme, [['auto', 'Follow the system'], ['light', 'Light'], ['dark', 'Dark']])}</div>
    <div class="strow"><label for="st-font">Reading font</label>${sel('st-font', S.font, [['system', 'System'], ['serif', 'Serif'], ['mono', 'Monospace']])}</div>
    <div class="strow"><label for="st-width">Reading width</label>${sel('st-width', S.width, [['normal', 'Comfortable'], ['wide', 'Wide'], ['full', 'Full width']])}</div>
    <div class="strow"><label for="st-lp">Live Preview editor <small>(beta: no find, [[ completion or slash menu yet)</small></label><input id="st-lp" type="checkbox"${S.livePreview ? ' checked' : ''}></div>
    <div class="strow"><label for="st-pair">Auto-pair brackets and quotes</label><input id="st-pair" type="checkbox"${S.autoPair ? ' checked' : ''}></div>
    <div class="strow"><label for="st-spell">Check spelling while typing</label><input id="st-spell" type="checkbox"${S.spellcheck ? ' checked' : ''}></div>
    <div class="strow"><label for="st-lh">Line spacing</label>${sel('st-lh', S.lineHeight, [['compact', 'Compact'], ['normal', 'Comfortable'], ['relaxed', 'Relaxed']])}</div>
    <div class="strow"><label for="st-fs">Text size</label><input id="st-fs" type="number" min="10" max="28" value="${fontSize}" style="width:70px"></div>
    <div class="strow"><label for="st-accent">Accent colour</label><input id="st-accent" type="color" value="${S.accent || nativeAccent || '#5b5bd6'}"><button id="st-accent-reset"${S.accent ? '' : ' disabled'}>${nativeAccent ? 'Use system colour' : 'Reset'}</button></div>
    <h4>Note list</h4>
    <div class="strow"><label for="st-sort">Order</label>${sel('st-sort', S.sort, [['modified', 'Most recently changed first'], ['name', 'By name']])}</div>
    <div class="strow"><label for="st-prev">Show a line of each note's text</label><input id="st-prev" type="checkbox"${S.listPreview ? ' checked' : ''}></div>
    <h4>Saving</h4>
    <div class="strow"><label for="st-save">Save after I stop typing for</label>${sel('st-save', String(S.autosave), [['300', '0.3 seconds'], ['600', '0.6 seconds'], ['1500', '1.5 seconds']])}</div>
    <h4>Notes</h4>
    ${document.documentElement.classList.contains('ios') ? '<div class="strow"><span class="l">Notes folder</span><button id="st-folder">Choose folder…</button></div><div class="hint">Pick a folder in iCloud Drive or any Files location to keep your notes in sync across devices.</div>' : ''}
    <div class="strow"><label for="st-daily">Daily notes folder</label><input id="st-daily" type="text" value="${esc(S.dailyFolder)}" placeholder="(top level)"></div>
    <div class="strow"><label for="st-dtpl">Daily note template</label><input id="st-dtpl" type="text" value="${esc(S.dailyTemplate)}"></div>
    <div class="strow"><label for="st-newf">New notes go in</label><input id="st-newf" type="text" value="${esc(S.newFolder)}" placeholder="(top level)"></div>
    <div class="kbdonly"><h4>Custom shortcuts</h4>
    <div class="hint">Added on top of the built-in shortcuts. Click a button, then press the keys (needs ⌘/Ctrl or Alt, or an F-key). Esc cancels, Backspace clears.</div>
    ${hk}</div>
    <h4>CSS snippets &amp; themes</h4>
    <div class="hint">Put <code>.css</code> files in <code>.plainnote/snippets/</code> inside your notes folder. Snippets are trusted code: only enable ones you wrote or read.</div>
    ${snippetList.map((x) => `<div class="strow"><label><input type="checkbox" data-snip="${esc(x.name)}"${S.snippets.includes(x.name) ? ' checked' : ''}> ${esc(x.name)}</label></div>`).join('') || '<div class="hint">No snippets found.</div>'}
    <div class="strow"><button id="st-reload">Reload snippets</button></div>`;
}
let stModal = null, gfModal = null, swModal = null;           // PNUI.modal handles: while one is open the page behind it is inert and Tab stays inside
async function openSettings() { if (!stModal) stModal = PNUI.modal($('#st'), {}); $('#st').style.display = 'flex'; await loadSnippets(); renderSettings(); }
function closeSettings() { hkCapture = null; $('#st').style.display = 'none'; if (stModal) { stModal.release(); stModal = null; } }
$('#stx').onclick = closeSettings;
$('#st').addEventListener('mousedown', (e) => { if (e.target.id === 'st') closeSettings(); });
const setSetting = (patch) => { settings = MD.normalizeSettings({ ...settings, ...patch }); saveSettings(); applySettings(); };
$('#st').addEventListener('change', (e) => {
  const t = e.target, id = t.id;
  if (id === 'st-theme') applyTheme(t.value, true);
  else if (id === 'st-font') setSetting({ font: t.value });
  else if (id === 'st-width') setSetting({ width: t.value });
  else if (id === 'st-lh') setSetting({ lineHeight: t.value });
  else if (id === 'st-sort') { setSetting({ sort: t.value }); renderList(); }
  else if (id === 'st-prev') { setSetting({ listPreview: t.checked }); renderList(); }
  else if (id === 'st-save') setSetting({ autosave: Number(t.value) });
  else if (id === 'st-lp') setLivePreview(t.checked);
  else if (id === 'st-pair') setSetting({ autoPair: t.checked });
  else if (id === 'st-spell') setSetting({ spellcheck: t.checked });
  else if (id === 'st-fs') setFontSize(Math.max(10, Math.min(28, +t.value || 14)), true);
  else if (id === 'st-accent') { setSetting({ accent: t.value }); renderSettings(); }
  else if (id === 'st-daily') setSetting({ dailyFolder: t.value });
  else if (id === 'st-dtpl') setSetting({ dailyTemplate: t.value });
  else if (id === 'st-newf') setSetting({ newFolder: t.value });
  else if (t.dataset.snip) setSetting({ snippets: [...$('#stbody').querySelectorAll('[data-snip]')].filter((c) => c.checked).map((c) => c.dataset.snip) });
  if (/^st-(daily|dtpl|newf)$/.test(id)) renderSettings();            // show the cleaned-up value
});
$('#st').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'st-accent-reset') { setSetting({ accent: '' }); renderSettings(); }
  else if (b.id === 'st-folder') macPost({ t: 'chooseFolder' });
  else if (b.id === 'st-reload') { await loadSnippets(); renderSettings(); }
  else if (b.dataset.hk) { hkCapture = hkCapture === b.dataset.hk ? null : b.dataset.hk; renderSettings(); }
  else if (b.dataset.hkclear) { const h = { ...settings.hotkeys }; delete h[b.dataset.hkclear]; setSetting({ hotkeys: h }); renderSettings(); }
});
// Capture phase: records a shortcut while the settings sheet waits for one, and otherwise runs custom shortcuts before anything else sees the key.
document.addEventListener('keydown', (e) => {
  if (hkCapture) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape') hkCapture = null;
    else if (e.key === 'Backspace' || e.key === 'Delete') { const h = { ...settings.hotkeys }; delete h[hkCapture]; setSetting({ hotkeys: h }); hkCapture = null; }
    else { const c = MD.comboOf(e); if (!c || !MD.comboValid(c)) return; const h = Object.fromEntries(Object.entries(settings.hotkeys).filter(([, v]) => v !== c)); h[hkCapture] = c; setSetting({ hotkeys: h }); hkCapture = null; }
    renderSettings(); return;
  }
  if (e.key === 'Escape' && $('#st').style.display === 'flex') { closeSettings(); e.stopImmediatePropagation(); return; }
  if (e.isComposing || !hkMap.size) return;
  const c = MD.comboOf(e), id = MD.comboValid(c) && hkMap.get(c);
  if (id) { e.preventDefault(); e.stopImmediatePropagation(); plainnote.run(id); }
}, true);

/* ---------- Live Preview (beta): a line-based contenteditable editor ----------
   The note is an array of source lines. The line with the caret is shown as raw Markdown (highlighted); every other
   line is rendered (markers hidden). Typing inside the active line is native; anything structural (Enter, joining lines,
   multi-line selections, paste, undo) is applied to the line array and repainted. */
const lp = { lines: [], blocks: [], active: -1, hist: [], redo: [], histAt: 0, composing: false };
const lpOn = () => !!settings.livePreview && !!$('#lp');
const lpLine = (i) => $('#lp')?.children[i];
const lpText = () => lp.lines.join('\n');
const lpPos = (p) => { let n = 0; for (let i = 0; i < p.i; i++) n += lp.lines[i].length + 1; return n + p.col; };
function lpFromPos(pos) {
  for (let i = 0; i < lp.lines.length; i++) { if (pos <= lp.lines[i].length) return { i, col: pos }; pos -= lp.lines[i].length + 1; }
  return { i: lp.lines.length - 1, col: lp.lines[lp.lines.length - 1].length };
}
function lpPaint(typingIn) {
  const host = $('#lp'); if (!host) return;
  lp.blocks = MD.lpRender(lp.lines, mdInline);
  while (host.children.length > lp.lines.length) host.lastChild.remove();
  while (host.children.length < lp.lines.length) { const d = document.createElement('div'); host.appendChild(d); }
  lp.lines.forEach((l, i) => {
    const el = host.children[i], b = lp.blocks[i], act = i === lp.active, cls = `ln k-${b.kind}${act ? ' active' : ''}`;
    if (el.className !== cls) el.className = cls;
    el.dataset.i = i;
    if (act && typingIn === i) return;                                // the user is typing here: keep the DOM (and the caret) as it is
    const html = !act ? b.html : /^(fm|fence|code|table)$/.test(b.kind) ? `<span class="lp-raw">${esc(l) || '<br>'}</span>` : l ? MD.highlightMarkdown(l) : '<br>';
    if (el.innerHTML !== html) el.innerHTML = html;
  });
}
function lpMount(t) {
  $('#pane').innerHTML = '<div id="lpwrap"><div id="lp" contenteditable="true" spellcheck="' + settings.spellcheck + '" role="textbox" aria-multiline="true" aria-label="Note editor (Live Preview)"></div></div>';
  Object.assign(lp, { lines: t.split('\n'), active: -1, hist: [], redo: [], histAt: 0, composing: false });
  if (!t) lp.active = 0;
  lpPaint();
  if (!t) { $('#lp').focus(); lpSetCaret(0, 0); }
}
function lpSetCaret(i, col) {
  const el = lpLine(i); if (!el) return;
  const put = (node, off) => { const r = document.createRange(); r.setStart(node, off); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, left = col;
  while ((n = w.nextNode())) { if (n.parentElement.closest('[contenteditable=false]')) continue; if (left <= n.length) return put(n, left); left -= n.length; }
  put(el, 0);
}
function lpGoto(pos) {
  const q = lpFromPos(pos); lp.active = q.i; lpPaint(); $('#lp').focus(); lpSetCaret(q.i, q.col);
  lpLine(q.i)?.scrollIntoView({ block: 'center' });
}
// DOM position -> { i, col } in source coordinates (`end` matters when the position is the editor itself, as after Select All)
function lpPoint(node, off, end) {
  const host = $('#lp');
  if (node === host) return end ? (off <= 0 ? { i: 0, col: 0 } : { i: Math.min(off, lp.lines.length) - 1, col: lp.lines[Math.min(off, lp.lines.length) - 1].length }) : { i: Math.min(off, lp.lines.length - 1), col: 0 };
  const el = (node.nodeType === 1 ? node : node.parentElement)?.closest('.ln'); if (!el) return null;
  const i = +el.dataset.i, r = document.createRange(); r.selectNodeContents(el); r.setEnd(node, off);
  const frag = r.cloneContents(); frag.querySelectorAll('[contenteditable=false]').forEach((x) => x.remove());
  const before = frag.textContent;
  return { i, col: i === lp.active ? before.length : MD.lpColumn(lp.blocks[i], before) };
}
function lpSel() {
  const s = getSelection(); if (!s.rangeCount || !$('#lp')?.contains(s.anchorNode)) return null;
  const r = s.getRangeAt(0), a = lpPoint(r.startContainer, r.startOffset, false), b = r.collapsed ? a : lpPoint(r.endContainer, r.endOffset, true);
  return a && b ? { a, b, collapsed: r.collapsed } : null;
}
function lpCommit() { const n = notes.get(cur); if (n) { n.text = lpText(); afterTextChange(); } }
function lpRemember(text, pos) { lp.hist.push({ text, pos }); if (lp.hist.length > 200) lp.hist.shift(); lp.redo = []; }
function lpSetText(text, pos) {                                        // apply a structural edit to the line array
  lpRemember(lpText(), pos);
  lp.lines = text.split('\n'); const q = lpFromPos(pos); lp.active = q.i;
  lpPaint(); lpSetCaret(q.i, q.col); lpCommit();
}
function lpRestore(h) { lp.lines = h.text.split('\n'); const q = lpFromPos(h.pos); lp.active = q.i; lpPaint(); lpSetCaret(q.i, q.col); lpCommit(); }
function lpUndo() { const h = lp.hist.pop(); if (!h) return; const s = lpSel(); lp.redo.push({ text: lpText(), pos: s ? lpPos(s.b) : 0 }); lpRestore(h); }
function lpRedo() { const h = lp.redo.pop(); if (!h) return; const s = lpSel(); lp.hist.push({ text: lpText(), pos: s ? lpPos(s.b) : 0 }); lpRestore(h); }
function lpSyncActive() {                                              // after native typing in the active line: read it back
  const el = lpLine(lp.active); if (!el) return;
  const txt = el.textContent.replace(/\n/g, '');
  if (txt === lp.lines[lp.active]) return;
  const s = lpSel(), col = s ? s.b.col : txt.length, pos0 = lpPos({ i: lp.active, col: 0 });
  if (Date.now() - lp.histAt > 700) lpRemember(lpText(), pos0 + Math.min(col, lp.lines[lp.active].length));
  lp.histAt = Date.now(); lp.lines[lp.active] = txt;
  lpPaint(lp.active); lpSetCaret(lp.active, col); lpCommit();
}
document.addEventListener('selectionchange', () => {                  // the caret moved to another line: that line becomes the raw one
  if (!lpOn() || lp.composing) return;
  const s = getSelection(); if (!s.rangeCount || !s.isCollapsed || !$('#lp').contains(s.anchorNode)) return;
  const p = lpPoint(s.anchorNode, s.anchorOffset, false); if (!p || p.i === lp.active) return;
  lp.active = p.i; lpPaint(); lpSetCaret(p.i, p.col);
});
$('#pane').addEventListener('beforeinput', (e) => {
  if (!lpOn()) return;
  const t = e.inputType;
  if (t === 'historyUndo') { e.preventDefault(); return lpUndo(); }
  if (t === 'historyRedo') { e.preventDefault(); return lpRedo(); }
  if (lp.composing || e.isComposing) return;
  const sel = lpSel(); if (!sel) return;
  const inActive = sel.a.i === lp.active && sel.b.i === lp.active, text = lpText(), A = lpPos(sel.a), B = lpPos(sel.b);
  const edit = (ins, caret) => { e.preventDefault(); lpSetText(text.slice(0, A) + ins + text.slice(B), A + (caret ?? ins.length)); };
  if (t === 'insertParagraph' || t === 'insertLineBreak') {
    e.preventDefault();
    const base = text.slice(0, A) + text.slice(B), r = A === B ? MD.listEnter(base, A) : null;
    return r ? lpSetText(base.slice(0, r.start) + r.insert + base.slice(r.end), r.selStart) : lpSetText(base.slice(0, A) + '\n' + base.slice(A), A + 1);
  }
  if (t === 'insertText') { if (!inActive) edit(e.data ?? ''); return; }
  if (t === 'insertFromPaste' || t === 'insertFromDrop' || t === 'insertReplacementText') {
    const d = e.dataTransfer?.getData('text/plain') ?? e.data; e.preventDefault();
    const lk = d != null && MD.pasteLink(text, A, B, d);
    if (lk) return lpSetText(text.slice(0, lk.start) + lk.insert + text.slice(lk.end), lk.selStart);
    if (d != null) edit(d.replace(/\r\n?/g, '\n')); return;
  }
  if (t.startsWith('delete')) {
    if (A !== B) return edit('');
    const back = !/Forward/.test(t);
    if (back ? A === 0 : B >= text.length) { e.preventDefault(); return; }
    const atEdge = back ? text[A - 1] === '\n' : text[A] === '\n';
    if (atEdge) { e.preventDefault(); return lpSetText(back ? text.slice(0, A - 1) + text.slice(A) : text.slice(0, A) + text.slice(A + 1), back ? A - 1 : A); }
    if (!inActive) { e.preventDefault(); lpSetText(back ? text.slice(0, A - 1) + text.slice(A) : text.slice(0, A) + text.slice(A + 1), back ? A - 1 : A); }
  }
});
$('#pane').addEventListener('input', () => { if (lpOn() && !lp.composing) lpSyncActive(); });
$('#pane').addEventListener('compositionstart', () => { if (lpOn()) lp.composing = true; });
$('#pane').addEventListener('compositionend', () => { if (lpOn()) { lp.composing = false; lpSyncActive(); } });
$('#pane').addEventListener('keydown', (e) => {
  if (!lpOn() || !e.target.closest?.('#lp')) return;
  const mod = e.metaKey || e.ctrlKey, sel = lpSel(); if (!sel) return;
  const t = lpText(), A = lpPos(sel.a), B = lpPos(sel.b);
  const typed = settings.autoPair && !mod && !e.altKey && !e.isComposing && (e.key.length === 1 ? MD.autoPair(t, A, B, e.key) : e.key === 'Backspace' ? MD.backspacePair(t, A, B) : null);
  if (typed) { e.preventDefault(); return lpSetText(t.slice(0, typed.start) + typed.insert + t.slice(typed.end), typed.selStart); }
  if (mod && e.key === 'Enter') { e.preventDefault(); const r = MD.toggleTask(t, A); return lpSetText(t.slice(0, r.start) + r.insert + t.slice(r.end), r.selStart); }
  if (e.key === 'Tab' && !mod) { e.preventDefault(); const r = MD.indentLines(t, A, B, e.shiftKey); lpSetText(t.slice(0, r.start) + r.insert + t.slice(r.end), r.selStart); }
  else if (mod && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) { e.preventDefault(); const r = MD.wrap(t, A, B, e.key === 'b' ? '**' : '*'); lpSetText(t.slice(0, r.start) + r.insert + t.slice(r.end), r.selEnd); }
});
$('#pane').addEventListener('click', (e) => {
  if (!lpOn() || !e.target.closest?.('#lp')) return;
  const cb = e.target.closest('.lp-cb');
  if (cb) {                                                           // tick a task box
    e.preventDefault(); const i = +cb.closest('.ln').dataset.i, s = getSelection();
    haptic('selection'); lpRemember(lpText(), lpPos({ i, col: 0 }));
    lp.lines[i] = lp.lines[i].replace(/\[( |x|X)\]/, (m, c) => (c === ' ' ? '[x]' : '[ ]'));
    lpPaint(); lpCommit(); return;
  }
  if (e.target.closest('a') && !(e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); }   // a plain click edits the line; Cmd/Ctrl-click follows the link
});
function lpClip(e, cut) {
  if (!lpOn() || !e.target.closest?.('#lp')) return;
  const sel = lpSel(); if (!sel || sel.collapsed) return;
  const t = lpText(), A = lpPos(sel.a), B = lpPos(sel.b);
  e.preventDefault(); e.clipboardData.setData('text/plain', t.slice(A, B));
  if (cut) lpSetText(t.slice(0, A) + t.slice(B), A);
}
$('#pane').addEventListener('copy', (e) => lpClip(e, false));
$('#pane').addEventListener('cut', (e) => lpClip(e, true));
function setLivePreview(on) { settings = MD.normalizeSettings({ ...settings, livePreview: on }); saveSettings(); if (cur && !graphOn && !preview) { flush(); renderPane(); } }

/* ---------- touch: formatting bar above the keyboard, edge swipe, long-press menu, pull to refresh ---------- */
if (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0) document.documentElement.classList.add('touch');
const isTouch = () => document.documentElement.classList.contains('touch');
const KBAR = [['⇥', 'indent', 'Indent'], ['⇤', 'outdent', 'Outdent'], ['•', 'bullet', 'Bulleted list'], ['☐', 'task', 'Task'], ['#', 'heading', 'Heading'],
  ['[[ ]]', 'wikilink', 'Link to a note'], ['B', 'bold', 'Bold'], ['I', 'italic', 'Italic'], ['`', 'code', 'Code'], ['↗', 'link', 'Web link'], ['↶', 'undo', 'Undo']];
$('#kbar').innerHTML = KBAR.map(([l, id, t]) => `<button data-k="${id}" aria-label="${t}" title="${t}">${esc(l)}</button>`).join('');
function edCtx() {                                                  // whichever editor is open, as { t, s, e, apply(edit) }
  const ed = $('#ed');
  if (ed) return { t: ed.value, s: ed.selectionStart, e: ed.selectionEnd, apply: (x) => applyEdit(ed, x) };
  if (lpOn()) {
    const sel = lpSel(); if (!sel) return null;
    return { t: lpText(), s: lpPos(sel.a), e: lpPos(sel.b), apply: (x) => { const t = lpText(); lpSetText(t.slice(0, x.start) + x.insert + t.slice(x.end), x.selEnd); } };
  }
  return null;
}
function kbarAct(id) {
  if (id === 'undo') { if ($('#ed')) document.execCommand('undo'); else if (lpOn()) lpUndo(); return; }
  const c = edCtx(); if (!c) return;
  const sel = c.t.slice(c.s, c.e);
  const x = id === 'indent' || id === 'outdent' ? MD.indentLines(c.t, c.s, c.e, id === 'outdent')
    : id === 'bullet' ? MD.toggleBullet(c.t, c.s) : id === 'task' ? MD.toggleTask(c.t, c.s) : id === 'heading' ? MD.toggleHeading(c.t, c.s)
    : id === 'wikilink' ? { start: c.s, end: c.e, insert: `[[${sel}]]`, selStart: c.s + 2, selEnd: c.s + 2 + sel.length }
    : id === 'link' ? { start: c.s, end: c.e, insert: `[${sel}]()`, selStart: c.s + sel.length + 3, selEnd: c.s + sel.length + 3 }
    : MD.wrap(c.t, c.s, c.e, { bold: '**', italic: '*', code: '`' }[id]);
  if (x) c.apply(x);
}
function kbarPlace() { $('#kbar').style.bottom = getComputedStyle(document.documentElement).getPropertyValue('--kb') || '0px'; }
document.addEventListener('focusin', (e) => { if (isTouch() && e.target.closest?.('#ed, #lp')) { $('#kbar').classList.add('on'); document.documentElement.classList.add('kbar-on'); kbarPlace(); } });
document.addEventListener('focusout', (e) => {
  if (!e.target.closest?.('#ed, #lp')) return;
  setTimeout(() => { if (!document.activeElement?.closest?.('#ed, #lp')) { $('#kbar').classList.remove('on'); document.documentElement.classList.remove('kbar-on'); } }, 150);
});
$('#kbar').addEventListener('pointerdown', (e) => { const b = e.target.closest('button'); if (b) { e.preventDefault(); kbarAct(b.dataset.k); } });   // preventDefault keeps focus (and the keyboard) in the editor
$('#scrim').onclick = () => document.body.classList.remove('side-open');
let paneAt = null, paneMoved = false;                                // a scroll or a text selection that ends over the text is not a tap
$('#pane').addEventListener('touchstart', (e) => { paneMoved = false; paneAt = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$('#pane').addEventListener('touchmove', (e) => { const t = e.touches[0]; if (paneAt && Math.hypot(t.clientX - paneAt.x, t.clientY - paneAt.y) > 8) paneMoved = true; }, { passive: true });
$('#pane').addEventListener('click', (e) => {                       // reading view: tap the text to start editing
  if (paneMoved) { paneMoved = false; return; }
  if (!isTouch() || !preview || !e.target.closest('#pv') || e.target.closest('a, input, img, button, summary, pre, table')) return;
  if (getSelection().toString()) return;
  haptic('light'); $('#tog').click();
});
let swipe = null;
document.addEventListener('touchstart', (e) => { const t = e.touches[0]; swipe = { x: t.clientX, y: t.clientY, edge: t.clientX < 24, side: !!e.target.closest?.('#side') }; }, { passive: true });
document.addEventListener('touchend', (e) => {                       // swipe in from the left edge opens the sidebar; swipe it left to close
  const s = swipe; swipe = null; if (!s || !isTouch() || innerWidth > 700) return;
  const t = e.changedTouches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
  if (Math.abs(dy) > Math.abs(dx) * 0.6) return;
  if (s.edge && dx > 60) { haptic('light'); document.body.classList.add('side-open'); } else if (s.side && dx < -60) document.body.classList.remove('side-open');
}, { passive: true });
let pressTimer = 0, pressAt = null, pressed = false, pull = null;
$('#list').addEventListener('touchstart', (e) => {                   // long-press a row = right-click; pull down at the top = refresh
  const t = e.touches[0]; pull = $('#list').scrollTop === 0 ? { y: t.clientY } : null;
  const row = e.target.closest('[data-note],[data-folder]'); if (!row) return;
  pressAt = { x: t.clientX, y: t.clientY }; pressed = false; clearTimeout(pressTimer);
  pressTimer = setTimeout(() => { pressed = true; pull = null; haptic('medium'); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: pressAt.x, clientY: pressAt.y })); try { navigator.vibrate?.(10); } catch {} }, 500);
}, { passive: true });
// pull-to-refresh with a visible indicator that follows the finger (the browser's own is switched off with overscroll-behavior)
const ptr = document.createElement('div'); ptr.id = 'ptr'; ptr.setAttribute('aria-hidden', 'true'); $('#list').before(ptr);
const PTR_AT = 90, ptrReset = () => { ptr.classList.remove('pulling'); ptr.style.height = '0'; };
$('#list').addEventListener('touchmove', (e) => {
  const t = e.touches[0]; if (pressAt && Math.hypot(t.clientX - pressAt.x, t.clientY - pressAt.y) > 10) clearTimeout(pressTimer);
  if (pull && !pressed && $('#list').scrollTop === 0) { const dy = t.clientY - pull.y; if (dy > 6) { ptr.classList.add('pulling'); ptr.style.height = Math.min(56, dy * 0.5) + 'px'; ptr.textContent = dy > PTR_AT ? 'Release to refresh' : 'Pull to refresh'; } else ptrReset(); }
}, { passive: true });
$('#list').addEventListener('touchend', async (e) => {
  clearTimeout(pressTimer); const p = pull; pull = null;
  if (p && !pressed && e.changedTouches[0].clientY - p.y > PTR_AT) { haptic('light'); ptr.classList.remove('pulling'); ptr.style.height = '28px'; ptr.textContent = 'Refreshing…'; try { await load(); say('Refreshed'); } catch (err) { say('Could not refresh: ' + reachable(err.message)); } ptrReset(); }
  else ptrReset();
}, { passive: true });
$('#list').addEventListener('touchcancel', () => { clearTimeout(pressTimer); pull = null; ptrReset(); }, { passive: true });
$('#list').addEventListener('click', (e) => { if (pressed) { e.stopPropagation(); e.preventDefault(); pressed = false; } }, true);   // the tap that ends a long-press must not open the note

/* ---------- phone chrome: tab bar, haptics, keyboard height ---------- */
const haptic = (v = 'light') => { if (document.documentElement.classList.contains('ios')) macPost({ t: 'haptic', v }); };
const svgIcon = (n) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[n]}</svg>`;
const TABS = [['tb-notes', 'list', 'Notes', () => document.body.classList.toggle('side-open')], ['tb-search', 'search', 'Search', () => swOpen()],
  ['tb-new', 'plus', 'New note', () => newNote()], ['tb-today', 'cal', 'Today', () => openToday()], ['tb-more', 'gear', 'Settings', () => openSettings()]];
function buildTabbar() {                                            // called once ICO exists (it is defined further down)
  $('#tabbar').innerHTML = TABS.map(([id, ic, label]) => id === 'tb-new'
    ? `<button class="tb-new" id="${id}" aria-label="${label}"><span class="pill">${svgIcon(ic)}</span></button>`
    : `<button id="${id}" aria-label="${label}">${svgIcon(ic)}<span class="lbl">${label}</span></button>`).join('');
}
$('#tabbar').addEventListener('click', (e) => { const b = e.target.closest('button'); const t = b && TABS.find((x) => x[0] === b.id); if (t) { haptic(b.id === 'tb-new' ? 'medium' : 'light'); t[3](); } });
function setKeyboard(px) {                                          // the on-screen keyboard height: the layout shrinks above it
  px = Math.max(0, Math.round(px) || 0);
  document.documentElement.style.setProperty('--kb', px + 'px'); document.documentElement.classList.toggle('kb-open', px > 0);
  kbarPlace();
}
window.visualViewport?.addEventListener('resize', () => { if (!document.documentElement.classList.contains('ios') && isTouch()) setKeyboard(innerHeight - visualViewport.height - visualViewport.offsetTop); });
new MutationObserver(() => $('#tb-notes')?.classList.toggle('on', document.body.classList.contains('side-open'))).observe(document.body, { attributes: true, attributeFilter: ['class'] });

/* ---------- tabs: each tab shows one note; the active tab's note is `cur` ---------- */
let tabs = [{ name: null, preview: false }], ti = 0, pendingPreview = false;
const saveTabs = () => { try { localStorage.setItem('tabs', JSON.stringify({ i: ti, tabs: tabs.map((t) => ({ name: t.name, preview: !!t.preview })) })); } catch {} };
function renderTabs() {
  const el = $('#tabs'); el.style.display = tabs.length > 1 ? 'flex' : 'none';
  el.innerHTML = tabs.map((t, i) => `<div class="tab${i === ti ? ' on' : ''}" role="tab" aria-selected="${i === ti}" tabindex="${i === ti ? 0 : -1}" data-tab="${i}" title="${esc(t.name || 'New tab')}"><span>${esc(t.name ? t.name.split('/').pop() : 'New tab')}</span><button class="x" data-tabclose="${i}" aria-label="Close tab" title="Close tab">×</button></div>`).join('')
    + '<button id="newtab" title="New tab (Ctrl/Cmd+T)" aria-label="New tab">+</button>';
}
function showEmpty() {
  cur = null; dirty = false; preview = false; saveState(''); $('#title').value = ''; $('#title').disabled = true;
  location.hash = ''; renderList(); renderPane(); renderBack();
}
async function openInNewTab(name, create) {
  await flush(); tabs.splice(ti + 1, 0, { name: null, preview: false }); ti++;
  await open(name, create);
  if (tabs[ti] && !tabs[ti].name) await closeTab(ti);           // the note did not exist
  renderTabs(); saveTabs();
}
async function newTab() { await flush(); tabs.splice(ti + 1, 0, { name: null, preview: false }); ti++; showEmpty(); renderTabs(); saveTabs(); swOpen(); }
async function switchTab(i) {
  if (i === ti || !tabs[i]) return; await flush();
  ti = i; const t = tabs[i]; pendingPreview = !!t.preview;
  if (t.name && notes.has(t.name)) await open(t.name, false); else showEmpty();
  renderTabs(); saveTabs();
}
async function closeTab(i = ti) {
  if (!tabs[i]) return; await flush();
  if (tabs.length === 1) { tabs[0] = { name: null, preview: false }; ti = 0; showEmpty(); renderTabs(); saveTabs(); return; }
  tabs.splice(i, 1);
  if (i < ti) ti--;
  else if (i === ti) { ti = Math.min(i, tabs.length - 1); const t = tabs[ti]; pendingPreview = !!t.preview; if (t.name && notes.has(t.name)) await open(t.name, false); else showEmpty(); }
  renderTabs(); saveTabs();
}
const closeTabCmd = () => (tabs.length === 1 && !tabs[0].name ? macPost({ t: 'closewindow' }) : closeTab());
const stepTab = (d) => switchTab((ti + d + tabs.length) % tabs.length);
async function open(name, create) {
  await flush();
  name = name.trim().replace(/^\/+|\.md$/gi, '');
  if (!name) return;
  if (!notes.has(name)) {
    if (!create) return;
    try {
      const r = await api('/api/note?name=' + encodeURIComponent(name), { method: 'PUT', body: '', headers: { 'x-base-mtime': '0' } });
      notes.set(name, { name, text: '', mtime: Date.now(), base: r.mtime });
    } catch (e) { await load(); if (!notes.has(name)) return; }
  }
  document.body.classList.remove('side-open');
  if (name.includes('/')) { const d = name.slice(0, name.lastIndexOf('/')); for (let i = d.indexOf('/'); i >= 0; i = d.indexOf('/', i + 1)) openFolders.add(d.slice(0, i)); openFolders.add(d); saveOpenFolders(); }
  addingProp = false; cur = name; preview = pendingPreview || (isTouch() && !!notes.get(name).text); pendingPreview = false; graphOn = false; tabs[ti].name = name; renderTabs(); location.hash = encodeURIComponent(name);
  try { localStorage.setItem('last', name); } catch {}
  const t = $('#title'); t.disabled = false; t.value = name.split('/').pop();
  renderPane(); renderList(); renderBack(); saveState('');
  if (!notes.get(name).text) ($('#ed') || $('#lp'))?.focus();
}
/* ---------- editor helpers ---------- */
function applyEdit(ed, x) {
  ed.focus(); ed.setSelectionRange(x.start, x.end);
  if (!document.execCommand('insertText', false, x.insert)) ed.setRangeText(x.insert, x.start, x.end, 'end');   // execCommand keeps native undo
  ed.setSelectionRange(x.selStart, x.selEnd); onInput();
}
let acRows = [], acSel = 0;
const acHide = () => { acRows = []; $('#ac').style.display = 'none'; };
function acUpdate() {
  const ed = $('#ed'); if (!ed) return;
  const sl = MD.slashContext(ed.value, ed.selectionStart), c = sl ? null : MD.wikiContext(ed.value, ed.selectionStart);
  if (!sl && !c) return acHide();
  if (sl) acRows = MD.slashItems(sl.query);
  else if (c.query.includes('#')) {                                              // [[Note#… -> that note's headings
    const [nm, hq] = [c.query.slice(0, c.query.indexOf('#')), c.query.slice(c.query.indexOf('#') + 1).toLowerCase()], target = nm ? resolve(nm) : cur;
    acRows = target ? headingsOf(notes.get(target).text).map((h) => `${nm || ''}#${h.text.replace(/[*_`]/g, '')}`).filter((r) => r.slice(r.indexOf('#') + 1).toLowerCase().includes(hq)).slice(0, 8) : [];
  } else { const q = c.query.toLowerCase();
    acRows = [...notes.keys()].filter((n) => n !== cur && n.toLowerCase().includes(q)).sort((a, b) => a.length - b.length).slice(0, 6); }
  acSel = Math.min(acSel, Math.max(0, acRows.length - 1));
  const box = $('#ac');
  if (!acRows.length) return acHide();
  box.innerHTML = acRows.map((n, i) => `<div class="item${i === acSel ? ' on' : ''}" data-ac="${i}">${esc(typeof n === 'string' ? n : n.label)}</div>`).join('');
  box.style.display = 'block';
}
function acPick(i) {
  const ed = $('#ed'), sl = MD.slashContext(ed.value, ed.selectionStart);
  if (sl && acRows[i] && typeof acRows[i] === 'object') {                       // slash menu: replace "/query" with the block
    const it = acRows[i], at = sl.start + it.caret;
    acHide(); applyEdit(ed, { start: sl.start, end: ed.selectionStart, insert: it.text, selStart: at, selEnd: at }); acUpdate(); return;
  }
  const c = MD.wikiContext(ed.value, ed.selectionStart), name = acRows[i];
  if (!c || !name) return;
  const after = ed.value.slice(ed.selectionStart, ed.selectionStart + 2) === ']]' ? 2 : 0;
  const end = ed.selectionStart + after, ins = name + ']]', at = c.start + ins.length;
  acHide(); applyEdit(ed, { start: c.start, end, insert: ins, selStart: at, selEnd: at });
}
$('#ac').onmousedown = (e) => { const r = e.target.closest('[data-ac]'); if (r) { e.preventDefault(); acPick(+r.dataset.ac); } };
function edKey(e) {
  const ed = e.target, v = ed.value, s = ed.selectionStart, en = ed.selectionEnd, mod = e.metaKey || e.ctrlKey;
  if (acRows.length) {
    if (e.key === 'ArrowDown') { e.preventDefault(); acSel = (acSel + 1) % acRows.length; return acUpdate(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); acSel = (acSel + acRows.length - 1) % acRows.length; return acUpdate(); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return acPick(acSel); }
    if (e.key === 'Escape') { e.preventDefault(); return acHide(); }
  }
  if (!e.isComposing) {
    const x = settings.autoPair && !mod && !e.altKey && (e.key.length === 1 ? MD.autoPair(v, s, en, e.key) : e.key === 'Backspace' ? MD.backspacePair(v, s, en) : null);
    if (x) { e.preventDefault(); return applyEdit(ed, x); }
    if (mod && e.key === 'Enter') { e.preventDefault(); return applyEdit(ed, MD.toggleTask(v, s)); }
  }
  if (e.key === 'Enter' && !mod && !e.shiftKey && s === en) {
    const x = MD.listEnter(v, s); if (x) { e.preventDefault(); applyEdit(ed, x); }
  } else if (e.key === 'Tab' && !mod) {
    e.preventDefault(); applyEdit(ed, MD.indentLines(v, s, en, e.shiftKey));
  } else if (mod && e.shiftKey && !e.altKey && e.code === 'KeyX') { e.preventDefault(); applyEdit(ed, MD.wrap(v, s, en, '~~'));                 // strikethrough
  } else if (mod && e.altKey && !e.shiftKey && e.code === 'KeyM') { e.preventDefault(); applyEdit(ed, MD.wrap(v, s, en, '=='));                 // highlight ("mark"; Ctrl/Cmd+Shift+H is find-and-replace)
  } else if (mod && e.altKey && !e.shiftKey && e.code === 'KeyC') { e.preventDefault(); applyEdit(ed, MD.wrap(v, s, en, '`'));                  // inline code
  } else if (mod && e.altKey && !e.shiftKey && e.code === 'KeyH') { e.preventDefault(); applyEdit(ed, MD.toggleHeading(v, s));                  // cycle the heading level
  } else if (mod && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) {
    e.preventDefault(); applyEdit(ed, MD.wrap(v, s, en, e.key === 'b' ? '**' : '*'));
  }
}

async function attach(files) {
  const imgs = [...files].filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
  if (!imgs.length) return false;
  const ed = $('#ed');
  for (const f of imgs) {
    try {
      const r = await api('/api/upload?name=' + encodeURIComponent(f.name || 'image.' + (f.type.split('/')[1] || 'png').replace('svg+xml', 'svg')), { method: 'POST', body: f });
      const md = `![${(f.name || '').replace(/\.\w+$/, '').replace(/[\[\]]/g, '')}](${r.path})\n`;
      const a = ed.selectionStart; ed.setRangeText(md, a, ed.selectionEnd, 'end');
    } catch (e) { say('Upload failed: ' + e.message); }
  }
  onInput(); return true;
}
const HL_LIMIT = 300000;        // beyond this, skip highlighting to keep typing instant
function syncEditor() {
  const ed = $('#ed'), hl = $('#hl'), wrap = $('#edwrap'), pane = $('#pane');
  if (!ed || !hl) return;
  hl.innerHTML = ed.value.length > HL_LIMIT ? esc(ed.value) + '\n' : MD.highlightMarkdown(ed.value) + '\n';   // trailing \n keeps the last empty line's height
  wrap.style.minHeight = pane.clientHeight + 'px';
  ed.style.height = 'auto';
  ed.style.height = Math.max(ed.scrollHeight, pane.clientHeight) + 'px';       // grow with content; the pane scrolls
  if (typeof frOpen === 'function' && frOpen()) frUpdate();
}
new ResizeObserver(() => syncEditor()).observe($('#pane'));
// The textarea grows with its content (so it lines up with the highlight layer), so the pane scrolls instead:
// find the caret's on-screen position via the mirror and keep it in view.
function caretIntoView(top) {
  const ed = $('#ed'), hl = $('#hl'), pane = $('#pane');
  if (!ed || !hl) return;
  const off = ed.selectionEnd, w = document.createTreeWalker(hl, NodeFilter.SHOW_TEXT);
  let n, pos = 0, node = null, at = 0;
  while ((n = w.nextNode())) { const l = n.nodeValue.length; if (pos + l >= off) { node = n; at = off - pos; break; } pos += l; }
  if (!node) return;
  const r = document.createRange(); r.setStart(node, at); r.setEnd(node, Math.min(at + 1, node.nodeValue.length));
  let rect = r.getBoundingClientRect();
  if (!rect.height) { r.setStart(node, Math.max(0, at - 1)); r.setEnd(node, at); rect = r.getBoundingClientRect(); }
  if (!rect.height) return;
  const pr = pane.getBoundingClientRect();
  if (document.body.classList.contains('focus') && !top) pane.scrollTop += rect.top - pr.top - pr.height * 0.45;   // typewriter scrolling
  else if (top) pane.scrollTop += rect.top - pr.top - 12;   // put the caret line at the top
  else if (rect.bottom > pr.bottom - 24) pane.scrollTop += rect.bottom - pr.bottom + 56;
  else if (rect.top < pr.top + 8) pane.scrollTop -= pr.top - rect.top + 56;
}
function onInput() {
  const ed = $('#ed'); if (ed) { syncEditor(); notes.get(cur).text = ed.value; }
  afterTextChange();
}
function afterTextChange() {                                       // the open note's text changed (from the textarea, the Live Preview editor or a panel)
  const n = notes.get(cur); if (!n) return;
  n.mtime = Date.now(); aliasMap = null; dirty = true; unsaved.add(cur); updateWC(); renderOutline(); renderProps(); if (split && split === cur) renderSplitSoon();
  saveState('Editing…'); clearTimeout(timer); timer = setTimeout(flush, settings.autosave || 600);
}
/* Saving. Unsaved notes are tracked by name, so switching notes after a failed save cannot orphan the first note's edits; saves are serialised;
   a failure keeps the note unsaved, shows "Not saved" with a Retry button and retries with backoff; closing the page makes a last-chance save. */
const retry = { delay: 0, timer: 0, toast: null }, flushLock = { p: Promise.resolve() };
const reachable = (m) => (/Failed to fetch|NetworkError|Load failed/i.test(m) ? 'the notes server is not reachable' : m);
function saveFailed(e) {
  saveState('Not saved'); $('#status').classList.add('err'); $('#status').title = 'Click to retry saving';
  retry.delay = retry.delay ? Math.min(retry.delay * 2, 30000) : 2000; clearTimeout(retry.timer); retry.timer = setTimeout(flush, retry.delay);
  const msg = `Could not save: ${reachable(e.message)}. Your text is safe in this window and will be retried.`;
  const sr = $('#sr'); if (sr) sr.textContent = msg;
  if (!retry.toast || !retry.toast.el.isConnected) retry.toast = PNUI.toast(msg, { kind: 'error', action: { label: 'Retry now', run: () => flush() } });
}
function saveSucceeded() {
  retry.delay = 0; clearTimeout(retry.timer); if (retry.toast) { retry.toast.close(); retry.toast = null; }
  if (!unsaved.size) saveState('Saved', 'Saved at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), true);
}
async function saveNote(name) {
  const n = notes.get(name);
  if (!n || isLocked(n)) { unsaved.delete(name); return true; }
  const text = n.text;
  try {
    const r = await putNote(n, text, n.base ?? 0);
    n.base = r.mtime; if (n.text === text) unsaved.delete(name);                       // typed more while it was saving: stays unsaved, the timer saves again
    return true;
  } catch (e) {
    if (e.message !== 'conflict') { saveNote.lastError = e; return false; }
    // The file changed on disk (sync, another window…). Keep both versions: ours as a conflict copy.
    const copy = `${name} (conflict ${new Date().toTimeString().slice(0, 8).replace(/:/g, '-')})`;
    try { await api('/api/note?name=' + encodeURIComponent(copy), { method: 'PUT', body: await noteBody(n, text) }); } catch {}     // an encrypted note's conflict copy is encrypted too
    unsaved.delete(name);
    const was = cur; await load();
    if (was === name && notes.has(name)) { cur = name; renderPane(); renderBack(); }
    say(`Changed elsewhere — your version saved as “${copy}”`);
    return true;
  }
}
function flush() {
  clearTimeout(timer);
  flushLock.p = flushLock.p.then(async () => {
    if (!unsaved.size) { dirty = false; return; }
    let ok = true;
    for (const name of [...unsaved]) if (!(await saveNote(name))) ok = false;
    dirty = unsaved.size > 0;
    if (ok) { saveSucceeded(); renderList(); } else saveFailed(saveNote.lastError || new Error('unknown error'));
  });
  return flushLock.p;
}
$('#status').addEventListener('click', () => { if (SAVE.text === 'Not saved') flush(); });
window.addEventListener('online', () => { if (unsaved.size) flush(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && unsaved.size) flush(); });
// Closing the page: browsers cut async work short, so plain-text notes get a keepalive request (it outlives the page); encrypted notes can't be
// encrypted synchronously, and anything still unsaved makes the browser ask before closing.
window.addEventListener('pagehide', () => {
  for (const name of unsaved) {
    const n = notes.get(name); if (!n || n.cipher || n.text.length > 60000) continue;
    const sent = n.text;                                                               // if the page survives (back/forward cache), record that this version is on disk so the next save is not seen as a conflict
    try { fetch('/api/note?name=' + encodeURIComponent(name), { method: 'PUT', body: sent, keepalive: true, headers: { 'x-base-mtime': String(n.base ?? 0) } }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && notes.get(name) === n) { n.base = j.mtime; if (n.text === sent) { unsaved.delete(name); dirty = unsaved.size > 0; } } }).catch(() => {}); } catch {}
  }
});
// Ask before closing only when the close-time save cannot be guaranteed: an encrypted note (it cannot be encrypted synchronously), a note too big for a
// keepalive request, or a server that is already failing. An ordinary pending autosave is simply sent as the page goes away, with no nagging.
const closeRisk = () => retry.delay > 0 || [...unsaved].some((name) => { const n = notes.get(name); return !n || n.cipher || n.text.length > 60000; });
window.addEventListener('beforeunload', (e) => { if (unsaved.size) flush(); if (unsaved.size && closeRisk()) { e.preventDefault(); e.returnValue = ''; } });
async function newNote() {
  const pre = settings.newFolder ? settings.newFolder + '/' : '';
  let i = 0, n; do { n = pre + (i ? `Untitled ${i}` : 'Untitled'); i++; } while (notes.has(n));
  await open(n, true);
}
/* templates: notes in templates/ ({{date}} {{time}} {{title}} get filled in) */
function applyTemplate(tpl) {
  const n = notes.get(cur), t = notes.get(tpl); if (!n || !t) return;
  n.text = MD.fillTemplate(t.text, cur.split('/').pop());
  preview = false; renderPane(); renderList(); onInput();
}
async function newFromTemplate(tpl, name) {
  let i = 0, n = name; if (!n) do { n = i ? `Untitled ${i}` : 'Untitled'; i++; } while (notes.has(n));
  await open(n, true); applyTemplate(tpl);
}
async function addStarterTemplates() {
  const T = { 'templates/Daily': '# {{date}}\n\n## Plan\n- [ ] \n\n## Notes\n\n', 'templates/Meeting': '# {{title}}\n{{date}}\n\n**Attendees:** \n\n## Agenda\n- \n\n## Decisions\n\n## Action items\n- [ ] \n',
    'templates/Project': '# {{title}}\nCreated {{date}} #project\n\n## Goal\n\n## Milestones\n- [ ] \n\n## Notes\n' };
  for (const [name, text] of Object.entries(T)) if (!notes.has(name)) await api('/api/note?name=' + encodeURIComponent(name), { method: 'PUT', body: text, headers: { 'x-base-mtime': '0' } }).catch(() => {});
  await load(); renderList(); say('Templates added: use “New note from template” in the palette (Daily is used for new daily notes)');
}

/* focus mode */
function toggleFocus() { document.body.classList.toggle('focus'); renderPane(); if ($('#ed')) $('#ed').focus(); }

/* find and replace in the open note: matches are painted with the CSS Custom Highlight API over the highlight mirror */
let frIdx = 0;
function frOpen() { return $('#fr').classList.contains('on'); }
function frRange(start, end) {                      // DOM range over #hl's text for [start, end)
  const w = document.createTreeWalker($('#hl'), NodeFilter.SHOW_TEXT); let n, pos = 0, r = document.createRange(), a = false;
  while ((n = w.nextNode())) { const l = n.nodeValue.length;
    if (!a && start <= pos + l) { r.setStart(n, start - pos); a = true; }
    if (a && end <= pos + l) { r.setEnd(n, end - pos); return r; }
    pos += l; }
  return a ? r : null;
}
function frUpdate(scroll) {
  const ed = $('#ed'), q = $('#frq').value, ms = ed ? MD.findAll(ed.value, q) : [];
  frIdx = ms.length ? Math.min(Math.max(frIdx, 0), ms.length - 1) : 0;
  $('#frc').textContent = !q ? '' : ms.length ? `${frIdx + 1} of ${ms.length}` : 'No matches';
  if (window.CSS && CSS.highlights && typeof Highlight !== 'undefined') {
    CSS.highlights.delete('find'); CSS.highlights.delete('findcur');
    if (ed && ms.length) {
      CSS.highlights.set('find', new Highlight(...ms.map((m) => frRange(m.start, m.end)).filter(Boolean)));
      const cr = frRange(ms[frIdx].start, ms[frIdx].end); if (cr) CSS.highlights.set('findcur', new Highlight(cr));
    }
  }
  if (scroll && ms.length) {
    const rect = frRange(ms[frIdx].start, ms[frIdx].end)?.getBoundingClientRect(), pane = $('#pane'), pr = pane.getBoundingClientRect();
    if (rect && (rect.top < pr.top + 20 || rect.bottom > pr.bottom - 20)) pane.scrollTop += rect.top - pr.top - pr.height / 3;
  }
  return ms;
}
function frStep(dir) { const ms = frUpdate(); if (!ms.length) return; frIdx = (frIdx + dir + ms.length) % ms.length; frUpdate(true); }
function openFind() {
  if ($('#lp')) { say('Find in note is not available in Live Preview yet'); return; }
  if (!$('#ed')) { if (cur && preview) { preview = false; renderPane(); } if (!$('#ed')) return; }
  const ed = $('#ed'), sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
  $('#fr').classList.add('on'); if (sel && !sel.includes('\n')) $('#frq').value = sel;
  frIdx = 0; frUpdate(true); $('#frq').focus(); $('#frq').select();
}
function closeFind() {
  $('#fr').classList.remove('on');
  if (window.CSS && CSS.highlights) { CSS.highlights.delete('find'); CSS.highlights.delete('findcur'); }
  $('#ed')?.focus();
}
function frReplace(all) {
  const ed = $('#ed'); if (!ed) return; const q = $('#frq').value, r = $('#frr').value, ms = MD.findAll(ed.value, q); if (!ms.length) return;
  if (all) {
    let out = '', at = 0; for (const m of ms) { out += ed.value.slice(at, m.start) + r; at = m.end; } out += ed.value.slice(at);
    applyEdit(ed, { start: 0, end: ed.value.length, insert: out, selStart: 0, selEnd: 0 });
    $('#frc').textContent = `Replaced ${ms.length}`; $('#frr').focus(); return;
  }
  const m = ms[Math.min(frIdx, ms.length - 1)];
  applyEdit(ed, { start: m.start, end: m.end, insert: r, selStart: m.start + r.length, selEnd: m.start + r.length });
  const left = MD.findAll(ed.value, q); frIdx = Math.max(0, left.findIndex((x) => x.start >= m.start + r.length)); if (left.length && left.every((x) => x.start < m.start + r.length)) frIdx = 0;
  frUpdate(true); $('#frr').focus();
}
$('#frq').oninput = () => { frIdx = 0; frUpdate(true); };
$('#frq').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); frStep(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } };
$('#frr').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); frReplace(false); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } };
$('#frn').onclick = () => frStep(1); $('#frp').onclick = () => frStep(-1);
$('#frs').onclick = () => frReplace(false); $('#fra').onclick = () => frReplace(true); $('#frx').onclick = closeFind;

async function openToday() {
  const d = new Date(), p = (x) => String(x).padStart(2, '0');
  const name = `${settings.dailyFolder ? settings.dailyFolder + '/' : ''}${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const fresh = !notes.has(name);
  await open(name, fresh);
  if (fresh && notes.has(settings.dailyTemplate) && !notes.get(name).text) applyTemplate(settings.dailyTemplate);
}
/* export: the rendered note as one self-contained .html file (page styles are reused, so it matches the preview) */
function exportHtml() {
  if (!cur) return;
  const css = [];
  for (const sh of document.styleSheets) for (const r of sh.cssRules) {
    const t = r.cssText;
    if (/^(:root|html|\*|#pv|\.tk-|@media \(prefers-color-scheme)/.test(t) && !/#(app|side|bar|hl|ed)\b/.test(t)) css.push(t);
  }
  const doc = new DOMParser().parseFromString(`<div id="pv">${md(notes.get(cur).text)}</div>`, 'text/html');
  for (const a of doc.querySelectorAll('[data-note],[data-tag]')) { const sp = doc.createElement('span'); sp.className = a.className; sp.innerHTML = a.innerHTML; a.replaceWith(sp); }
  for (const im of doc.querySelectorAll('img')) { const src = im.getAttribute('src') || ''; if (src.startsWith('/')) im.setAttribute('src', location.origin + src); }
  const title = cur.split('/').pop();
  const html = `<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>\n<style>\n${css.join('\n')}\n</style></head>\n<body>${doc.body.innerHTML}</body></html>\n`;
  if (document.documentElement.classList.contains('ios')) return macPost({ t: 'shareHTML', name: title, html });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' })); a.download = title + '.html';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const wikiTarget = /\[\[(\s*)([^\]|#^\n]+)(?=[|\]#^])/g;           // the note named by a [[link]], without its heading, block or label
// Move/rename a note on disk and keep everything that points at it working (links, pins, the open note).
async function renameNote(from, to) {
  await flush();
  // Which written targets point at this note has to be asked before the rename: [[Note]], [[note]] and [[folder/Note]] all can.
  const written = new Set();
  for (const o of notes.values()) for (const m of o.text.matchAll(wikiTarget)) { const t = m[2].trim(); if (t === from || (!notes.has(t) && nameIndex().get(t.toLowerCase()) === from)) written.add(t); }
  try { await api('/api/rename', { method: 'POST', body: JSON.stringify({ from, to }) }); }
  catch (e) { say('Rename failed: ' + (e.message === 'exists' ? 'a note with that name already exists' : e.message)); return false; }
  const n = notes.get(from); notes.delete(from); n.name = to; notes.set(to, n); aliasMap = null;
  if (keyring.has(from)) { keyring.set(to, keyring.get(from)); keyring.delete(from); }
  tabs.forEach((t) => { if (t.name === from) t.name = to; }); renderTabs(); saveTabs();
  if (split === from) { split = to; try { localStorage.setItem('split', to); } catch {} renderSplit(); }
  // A short link stays short when the new short name leads to this note, and is left alone if it still does (a move to another folder).
  const short = to.slice(to.lastIndexOf('/') + 1), shortOk = !notes.has(short) ? nameIndex().get(short.toLowerCase()) === to : short === to;
  const retarget = (t) => {
    if (t === from || t.toLowerCase() === from.toLowerCase()) return to;
    if (shortOk && t.toLowerCase() === short.toLowerCase()) return t;
    return shortOk ? short : to;
  };
  const linkSaves = [];
  for (const o of notes.values()) {                                  // keep links working, including [[Note#Heading]] and [[Note^id]]
    const text = o.text.replace(wikiTarget, (m, a, t) => { const k = t.trim(); if (!written.has(k)) return m; return `[[${a}${retarget(k)}${t.slice(t.trimEnd().length)}`; });
    if (text === o.text) continue;
    o.text = text;
    linkSaves.push(putNote(o, o.text).then((r) => { o.base = r.mtime; return true; }, () => false)); }
  if (pins.delete(from)) { pins.add(to); savePins(); }
  if (to.includes('/')) { const d = to.slice(0, to.lastIndexOf('/')); for (let i = d.indexOf('/'); i >= 0; i = d.indexOf('/', i + 1)) openFolders.add(d.slice(0, i)); openFolders.add(d); saveOpenFolders(); }
  if (cur === from) { cur = to; location.hash = encodeURIComponent(to); $('#title').value = to.split('/').pop(); }
  renderList(); renderBack(); if (cur === to) renderPane();
  const failed = (await Promise.all(linkSaves)).filter((ok) => !ok).length;                // the rename is only finished once the links in other notes are saved; say so if some could not be
  if (failed) say(`Renamed, but ${failed} note${failed === 1 ? '' : 's'} could not be updated and still link${failed === 1 ? 's' : ''} to “${from}”`, { kind: 'error' });
  return true;
}
async function rename() {
  const to = $('#title').value.trim().replace(/[\\:*?"<>|]/g, '');
  const dir = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/') + 1) : '';
  const full = dir + to;
  if (!to || full === cur) { $('#title').value = cur.split('/').pop(); return; }
  if (!(await renameNote(cur, full))) $('#title').value = cur.split('/').pop();
}
const moveNote = (name, folder) => renameNote(name, (folder ? folder + '/' : '') + name.split('/').pop());

/* ---------- Graph ---------- */
function stopGraph() { cancelAnimationFrame(gRaf); gRaf = 0; }
function drawGraph() {
  stopGraph();
  setIcon('#gr', 'x', 'Close graph'); $('#gr').title = 'Close graph (Ctrl/Cmd+G)';
  const pane = $('#pane');
  pane.innerHTML = '<canvas id="gc"></canvas><div id="gmode" title="Click to change: all notes / this note and its links / two steps out"></div>';
  const cv = $('#gc'), ctx = cv.getContext('2d'), dpr = devicePixelRatio || 1;
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Graph of your notes and the links between them. The note list in the sidebar has the same notes for keyboard and screen-reader use.');
  const ids = new Map(), nodes = [], links = [];
  const node = (id, label, ghost) => { let n = ids.get(id);
    if (!n) { const a = Math.random() * 6.28, d = 40 + Math.random() * 120;
      n = { id, label, ghost, x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0, deg: 0 }; ids.set(id, n); nodes.push(n); } return n; };
  for (const name of notes.keys()) node(name, name.split('/').pop(), false);
  for (const o of notes.values()) {
    const seen = new Set();
    for (const m of o.text.matchAll(linkRe)) {
      const r = resolveLink(m[1]), key = r || m[1].trim().toLowerCase();
      if (key === o.name || seen.has(key)) continue; seen.add(key);
      const t = node(key, r ? r.split('/').pop() : m[1].trim(), !r), s = ids.get(o.name);
      links.push([s, t]); s.deg++; t.deg++;
    } }
  const GRAPH_MAX = 1500;                              // all-pairs physics is O(n²): beyond this, show the neighbourhood of the open note, or the best-connected notes
  let capped = false;
  if (!graphScope && nodes.length > GRAPH_MAX && cur && ids.has(cur)) { graphScope = 1; capped = true; }
  if (graphScope && cur && ids.has(cur)) {           // keep only notes within graphScope links of the open note
    const dist = new Map([[cur, 0]]), q = [cur];
    while (q.length) { const id = q.shift(), d = dist.get(id); if (d >= graphScope) continue;
      for (const [a, b] of links) { const o = a.id === id ? b.id : b.id === id ? a.id : null; if (o && !dist.has(o)) { dist.set(o, d + 1); q.push(o); } } }
    for (let i = nodes.length - 1; i >= 0; i--) if (!dist.has(nodes[i].id)) nodes.splice(i, 1);
    for (let i = links.length - 1; i >= 0; i--) if (!dist.has(links[i][0].id) || !dist.has(links[i][1].id)) links.splice(i, 1);
    for (const n of nodes) { n.deg = 0; n.x *= 0.3; n.y *= 0.3; }
    for (const [a, b] of links) { a.deg++; b.deg++; }
  } else {
    if (graphScope) graphScope = 0;
    if (nodes.length > GRAPH_MAX) {
      const keep = new Set([...nodes].sort((x, y) => y.deg - x.deg).slice(0, GRAPH_MAX)); capped = true;
      for (let i = nodes.length - 1; i >= 0; i--) if (!keep.has(nodes[i])) nodes.splice(i, 1);
      for (let i = links.length - 1; i >= 0; i--) if (!keep.has(links[i][0]) || !keep.has(links[i][1])) links.splice(i, 1);
    }
  }
  $('#gmode').textContent = (graphScope ? `Around “${cur.split('/').pop()}” · ${graphScope === 1 ? '1 step' : '2 steps'}` : capped ? `The ${GRAPH_MAX} best-connected notes` : 'All notes') + (capped && graphScope ? ' (large vault)' : '');
  $('#gmode').onclick = () => { graphScope = cur ? (graphScope + 1) % 3 : 0; drawGraph(); };
  if (!nodes.length) { pane.innerHTML = '<div class="empty">No notes yet</div>'; return; }
  cv.dataset.nodes = nodes.length;
  const css = getComputedStyle(document.documentElement), C = (v) => css.getPropertyValue(v).trim(), col = {};
  const refreshCols = () => { for (const v of ['--acc', '--line', '--mute', '--fg']) col[v] = C(v); }; refreshCols(); let paints = 0;
  let lastEnergy = 1, idle = 0, userView = false, frames = 0, W, H, scale = 1, ox = 0, oy = 0, alpha = 1, drag = null, pan = null, hover = null, moved = false;
  const size = () => { W = pane.clientWidth; H = pane.clientHeight; cv.width = W * dpr; cv.height = H * dpr; };
  size(); const ro = new ResizeObserver(() => { if (cv.isConnected) { size(); wake(); } else ro.disconnect(); }); ro.observe(pane);
  const rad = (n) => 4 + Math.sqrt(n.deg) * 3;
  const toW = (px, py) => [(px - W / 2 - ox) / scale, (py - H / 2 - oy) / scale];
  const pick = (px, py) => { const [x, y] = toW(px, py); let best = null, bd = 1e9;
    for (const n of nodes) { const d = Math.hypot(n.x - x, n.y - y); if (d < rad(n) + 4 / scale && d < bd) { best = n; bd = d; } } return best; };

  function step() {
    const N = nodes.length;
    for (let i = 0; i < N; i++) { const a = nodes[i];
      for (let j = i + 1; j < N; j++) { const b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 0.01;
        if (d2 > 90000) continue;
        const f = Math.min(1800 / d2, 30), d = Math.sqrt(d2);   // capped so overlapping nodes can't be flung away
        dx = dx / d * f; dy = dy / d * f;
        a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy; } }
    for (const [a, b] of links) { const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - 70) * 0.02;
      a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f; }
    let energy = 0;
    for (const n of nodes) { n.vx -= n.x * 0.004; n.vy -= n.y * 0.004;
      if (n === drag) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.82; n.vy *= 0.82; n.x += n.vx * alpha; n.y += n.vy * alpha; energy += (Math.abs(n.vx) + Math.abs(n.vy)) * alpha; }      // energy = how far things visibly moved this frame
    lastEnergy = energy;
    alpha = Math.max(alpha * 0.994, 0.02);
    if (!userView && frames++ < 400) {                       // ease the view to fit the whole graph until the user takes over
      let mx = 1, my = 1; for (const n of nodes) { mx = Math.max(mx, Math.abs(n.x)); my = Math.max(my, Math.abs(n.y)); }
      const target = Math.min(2.2, Math.max(0.3, Math.min((W / 2 - 70) / mx, (H / 2 - 50) / my)));
      scale += (target - scale) * 0.06; ox *= 0.9; oy *= 0.9;
    }
  }
  function paint() {
    if (!(paints++ % 30)) refreshCols();                  // picks up a theme change within half a second
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.translate(W / 2 + ox, H / 2 + oy); ctx.scale(scale, scale);
    const hot = new Set(); if (hover) { hot.add(hover); for (const [a, b] of links) { if (a === hover) hot.add(b); if (b === hover) hot.add(a); } }
    ctx.lineWidth = 1 / scale;
    for (const [a, b] of links) { const on = hover && (a === hover || b === hover);
      ctx.strokeStyle = on ? col['--acc'] : col['--line']; ctx.globalAlpha = hover && !on ? 0.3 : 1;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    ctx.font = `${12 / scale}px -apple-system,system-ui,sans-serif`; ctx.textAlign = 'center';
    for (const n of nodes) {
      const dim = hover && !hot.has(n), isCur = n.id === cur;
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = isCur ? col['--acc'] : n.ghost ? col['--line'] : col['--mute'];
      ctx.beginPath(); ctx.arc(n.x, n.y, rad(n), 0, 6.283); ctx.fill();
      if (isCur) { ctx.strokeStyle = col['--acc']; ctx.beginPath(); ctx.arc(n.x, n.y, rad(n) + 3 / scale, 0, 6.283); ctx.stroke(); }
      if (scale > 0.6 || hot.has(n) || isCur) { ctx.fillStyle = col['--fg']; ctx.fillText(n.label, n.x, n.y + rad(n) + 13 / scale); } }
    ctx.globalAlpha = 1;
  }
  // The animation sleeps once the layout has settled (no battery burned on a still graph) and wakes on any interaction.
  const loop = () => {
    if (!cv.isConnected) { gRaf = 0; return; }
    step(); paint();
    idle = lastEnergy < 0.02 * nodes.length && !drag && !pan && (userView || frames >= 400) ? idle + 1 : 0;
    gRaf = idle > 60 ? 0 : requestAnimationFrame(loop);
  };
  const wake = () => { idle = 0; if (!gRaf && cv.isConnected) gRaf = requestAnimationFrame(loop); };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.onpointerdown = (e) => { wake(); const [px, py] = pos(e); cv.setPointerCapture(e.pointerId); moved = false; userView = true;
    const n = pick(px, py); if (n) drag = n; else { pan = [px - ox, py - oy]; } cv.style.cursor = 'grabbing'; };
  cv.onpointermove = (e) => { wake(); const [px, py] = pos(e);
    if (drag) { [drag.x, drag.y] = toW(px, py); alpha = 0.6; moved = true; }
    else if (pan) { ox = px - pan[0]; oy = py - pan[1]; moved = true; }
    else { const h = pick(px, py); if (h !== hover) { hover = h; cv.style.cursor = h ? 'pointer' : 'grab'; } } };
  cv.onpointerup = () => { if (drag && !moved) { const n = drag; drag = null; graphOn = false; open(n.id, true); return; }
    drag = pan = null; cv.style.cursor = hover ? 'pointer' : 'grab'; };
  cv.onpointercancel = () => { drag = pan = null; cv.style.cursor = 'grab'; };          // the browser took the gesture (scroll, system swipe): never leave a drag stuck
  cv.onwheel = (e) => { e.preventDefault(); wake(); userView = true; const [px, py] = pos(e), k = Math.exp(-e.deltaY * 0.0015), ns = Math.min(4, Math.max(0.2, scale * k));
    const [wx, wy] = toW(px, py); scale = ns; ox = px - W / 2 - wx * scale; oy = py - H / 2 - wy * scale; };
  if (/[?&]settle\b/.test(location.search)) for (let i = 0; i < 600; i++) step();   // ?graph&settle: pre-computed layout (deterministic screenshots)
  loop();
}

/* quick switcher */
let swSel = 0, swRows = [];
/* command palette: same overlay as the switcher, listing actions instead of notes (Ctrl/Cmd+Shift+P) */
let swMode = 'notes';
const COMMANDS = [
  { id: 'new', name: 'New note', hint: 'Ctrl/Cmd+N', run: () => newNote() },
  { id: 'today', name: 'Open today’s daily note', hint: 'Ctrl/Cmd+Shift+T', run: () => openToday() },
  { id: 'toggle', name: 'Toggle edit / preview', hint: 'Ctrl/Cmd+E', run: () => $('#tog').click() },
  { id: 'graph', name: 'Toggle graph view', hint: 'Ctrl/Cmd+G', run: () => $('#gr').click() },
  { id: 'localgraph', name: 'Graph of this note and its links', run: async () => { if (!cur) return; await flush(); graphScope = 1; graphOn = true; renderPane(); } },
  { id: 'pin', name: 'Pin / unpin this note', run: () => $('#pin').click() },
  { id: 'history', name: 'Version history of this note…', run: () => openHistory() },
  { id: 'clipper', name: 'Web clipper: get the Clip bookmark…', run: () => openClipper() },
  { id: 'import', name: 'Import notes from another app…', run: () => openImport() },
  { id: 'shortcuts', name: 'Keyboard shortcuts', hint: 'Ctrl/Cmd+/', run: () => showShortcuts() },
  { id: 'tour', name: 'Take the Plainnote tour', run: () => PNTour.start() },
  { id: 'samples', name: 'Add the sample notes', run: () => PNTour.createSamples(true) },
  { id: 'encrypt', name: 'Encrypt this note…', run: () => encryptNote() },
  { id: 'lock', name: 'Lock this note now', run: () => cur && notes.get(cur)?.enc && lockNote(cur) },
  { id: 'lockall', name: 'Lock all encrypted notes', run: () => lockAll() },
  { id: 'chpass', name: 'Change this note’s passphrase…', run: () => changePassphrase() },
  { id: 'decrypt', name: 'Remove encryption from this note…', run: () => removeEncryption() },
  { id: 'backup', name: 'Back up all notes (.zip)…', run: () => downloadBackup() },
  { id: 'restore', name: 'Restore notes from a backup…', run: () => openRestore() },
  { id: 'pdf', name: 'Export this note as PDF / Print…', run: () => exportPdf() },
  { id: 'gfind', name: 'Find and replace in all notes', hint: 'Ctrl/Cmd+Shift+H', run: () => openGlobalFind() },
  { id: 'export', name: 'Export this note as HTML', run: () => exportHtml() },
  { id: 'theme', name: 'Cycle theme (auto / light / dark)', hint: 'Ctrl/Cmd+Shift+L', run: () => $('#theme').click() },
  { id: 'bigger', name: 'Larger text', hint: 'Ctrl/Cmd+Plus', run: () => setFontSize(fontSize + 1, true) },
  { id: 'smaller', name: 'Smaller text', hint: 'Ctrl/Cmd+−', run: () => setFontSize(fontSize - 1, true) },
  { id: 'reset', name: 'Reset text size', hint: 'Ctrl/Cmd+0', run: () => setFontSize(14, true) },
  { id: 'sync', name: 'Sync now', run: () => $('#sync').click() },
  { id: 'trash', name: 'Show trash', run: () => $('#trash').click() },
  { id: 'focus', name: 'Toggle focus mode', hint: 'Ctrl/Cmd+Shift+F', run: () => toggleFocus() },
  { id: 'tasks', name: 'Show open tasks from all notes', run: () => swOpen('tasks') },
  { id: 'find', name: 'Find and replace in this note', hint: 'Ctrl/Cmd+F', run: () => openFind() },
  { id: 'starter', name: 'Add starter templates (Daily, Meeting, Project)', run: () => addStarterTemplates() },
  { id: 'livepreview', name: 'Toggle Live Preview editor (beta)', run: () => { setLivePreview(!settings.livePreview); if ($('#st').style.display === 'flex') renderSettings(); } },
  { id: 'settings', name: 'Settings…', hint: 'Ctrl/Cmd+,', run: () => openSettings() },
  { id: 'splitcur', name: 'Open this note in a split pane to the right', hint: 'Ctrl/Cmd+Alt+\\', run: () => cur && openSplit(cur) },
  { id: 'splitclose', name: 'Close the split pane', run: () => closeSplit() },
  { id: 'newtab', name: 'New tab', hint: 'Ctrl/Cmd+T', run: () => newTab() },
  { id: 'closetab', name: 'Close tab', hint: 'Ctrl/Cmd+W', run: () => closeTabCmd() },
  { id: 'nexttab', name: 'Next tab', hint: 'Ctrl/Cmd+Shift+]', run: () => stepTab(1) },
  { id: 'prevtab', name: 'Previous tab', hint: 'Ctrl/Cmd+Shift+[', run: () => stepTab(-1) },
  { id: 'back', name: 'Go back', hint: 'Ctrl/Cmd+[', run: () => history.back() },
  { id: 'forward', name: 'Go forward', hint: 'Ctrl/Cmd+]', run: () => history.forward() },
];
/* bridge for the native Mac app (menus call plainnote.run('<id>')); also handy for tests */
const EXTRA = {
  palette: () => swOpen('cmds'), switcher: () => swOpen(),
  sidebar: () => { const off = document.body.classList.toggle('side-off'); try { off ? localStorage.setItem('sideOff', '1') : localStorage.removeItem('sideOff'); } catch {} reportSide(); },
};
try { if (localStorage.getItem('sideOff')) document.body.classList.add('side-off'); } catch {}
let nativeAccent = '';
function applyAccent(hex) {
  const st = document.documentElement.style;
  if (!hex) { for (const v of ['--acc', '--sel', '--on-acc']) st.removeProperty(v); return; }
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  st.setProperty('--acc', hex); st.setProperty('--sel', hex + '44');
  st.setProperty('--on-acc', (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#000' : '#fff');
}
window.plainnote = {
  ready: null,                                                      // resolves once the first load finished (the app waits on it)
  async run(id) { await this.ready; const c = COMMANDS.find((x) => x.id === id); (c ? c.run : EXTRA[id])?.(); },
  async openNote(name, create) { await this.ready; await load(); await open(name, !!create); },   // reload first: the note may have just been written on disk
  setKeyboard(px) { setKeyboard(px); },
  notice(msg) { say(msg, { toast: true }); },                      // the Mac app reports what it did, e.g. where an export was saved
  setInset(px) { if (px >= 0 && px < 200) document.documentElement.style.setProperty('--tb', px + 'px'); },   // toolbar height from AppKit
  setAccent(hex) {                                                  // the Mac app passes the system accent colour
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    nativeAccent = hex; applyAccent(settings.accent || hex);
  },
  current: () => (cur && notes.get(cur) ? { name: cur, text: notes.get(cur).text } : null),
};
const setBlur = () => document.documentElement.classList.toggle('blur', !document.hasFocus());
window.addEventListener('focus', setBlur); window.addEventListener('blur', setBlur);
const macPost = (m) => { try { window.webkit?.messageHandlers?.mac?.postMessage(m); } catch {} };
if (/[?&]mac\b/.test(location.search)) document.documentElement.classList.add('mac');   // ?mac previews the native-app layout in a browser
function reportSide() { const sd = $('#side'); macPost({ t: 'side', w: getComputedStyle(sd).display === 'none' ? 0 : Math.round(sd.getBoundingClientRect().width) }); }
new ResizeObserver(reportSide).observe($('#side'));
document.addEventListener('mousedown', (e) => {                       // the title bar is web content in the Mac app: drag the window from empty bar space
  if (!document.documentElement.classList.contains('mac') || e.button !== 0 || e.target.closest('button,input,a,select,label,textarea,canvas,.item,.chip')) return;
  if (e.target.closest('#bar, #side header, #sf')) macPost({ t: 'drag' });
});
document.addEventListener('dblclick', (e) => {
  if (document.documentElement.classList.contains('mac') && e.target.closest('#bar, #side header') && !e.target.closest('button,input,a,label')) macPost({ t: 'zoom' });
});
/* global find & replace: preview every affected note first, tick the ones to change */
let gfHits = [];
function gfRender() {
  const q = $('#gfq').value;
  gfHits = q ? [...notes.values()].map((n) => ({ name: n.name, hits: MD.findAll(n.text, q), text: n.text })).filter((h) => h.hits.length).sort((a, b) => a.name.localeCompare(b.name)) : [];
  const total = gfHits.reduce((a, h) => a + h.hits.length, 0);
  $('#gfl').innerHTML = gfHits.map((h, i) => {
    const m = h.hits[0], a = Math.max(0, m.start - 30), snip = esc(h.text.slice(a, m.start)) + '<mark>' + esc(h.text.slice(m.start, m.end)) + '</mark>' + esc(h.text.slice(m.end, m.end + 40));
    return `<div class="m"><label><input type="checkbox" data-gf="${i}" checked><b>${esc(h.name)}</b> <span style="color:var(--mute)">${h.hits.length}×</span></label><small>${snip.replace(/\n/g, ' ')}</small></div>`;
  }).join('') || `<div class="empty">${q ? 'No matches' : 'Type something to find'}</div>`;
  $('#gfc').textContent = q ? `${total} match${total === 1 ? '' : 'es'} in ${gfHits.length} note${gfHits.length === 1 ? '' : 's'}` : '';
  $('#gfa').disabled = !gfHits.length;
}
function openGlobalFind() { if (!gfModal) gfModal = PNUI.modal($('#gf'), {}); $('#gf').style.display = 'flex'; $('#gfq').focus(); $('#gfq').select(); gfRender(); }
function closeGlobalFind() { $('#gf').style.display = 'none'; if (gfModal) { gfModal.release(); gfModal = null; } }
async function gfApply() {
  const q = $('#gfq').value, r = $('#gfr').value;
  const chosen = [...document.querySelectorAll('#gfl [data-gf]')].filter((c) => c.checked).map((c) => gfHits[+c.dataset.gf]);
  if (!chosen.length) return;
  await flush(); let done = 0, failed = 0; const changes = [];
  for (const h of chosen) {
    const n = notes.get(h.name); if (!n) continue;
    const before = n.text, { text } = MD.replaceAll(n.text, q, r);
    try { const res = await putNote(n, text, n.base ?? 0); n.text = text; n.base = res.mtime; done++; changes.push({ name: h.name, before, after: text }); }
    catch { failed++; }
  }
  if (cur && notes.get(cur)) { const ed = $('#ed'); if (ed) { ed.value = notes.get(cur).text; syncEditor(); } else renderPane(); }
  renderList(); renderBack(); closeGlobalFind();
  const undo = async () => {                                         // put the old text back, but never over a note that was edited since
    let ok = 0, skipped = 0;
    for (const c of changes) {
      const n = notes.get(c.name);
      if (!n || isLocked(n) || n.text !== c.after) { skipped++; continue; }
      try { const res = await putNote(n, c.before, n.base ?? 0); n.text = c.before; n.base = res.mtime; ok++; } catch { skipped++; }
    }
    if (cur && notes.get(cur)) { const ed = $('#ed'); if (ed) { ed.value = notes.get(cur).text; syncEditor(); } else renderPane(); }
    renderList(); renderBack();
    say(`Undid the replace in ${ok} note${ok === 1 ? '' : 's'}` + (skipped ? `; ${skipped} changed since and ${skipped === 1 ? 'was' : 'were'} left alone` : ''));
  };
  say(`Replaced in ${done} note${done === 1 ? '' : 's'}` + (failed ? `, ${failed} failed (changed elsewhere)` : ''), done ? { action: { label: 'Undo', run: undo } } : {});
}
$('#gfq').oninput = gfRender;
$('#gfx').onclick = closeGlobalFind;
$('#gfa').onclick = gfApply;
$('#gf').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeGlobalFind(); });          // Enter in the fields does not apply a replace; use the button
$('#gf').addEventListener('mousedown', (e) => { if (e.target.id === 'gf') closeGlobalFind(); });
/* PDF: print the rendered note (the print stylesheet hides the app chrome); the Mac app prints natively */
async function exportPdf() {
  if (!cur) return;
  await flush(); graphOn = false; preview = true; renderPane();
  if (window.webkit && webkit.messageHandlers && webkit.messageHandlers.mac) macPost({ t: 'print' }); else window.print();
}
function allTasks() {
  const out = [];
  for (const n of notes.values()) for (const t of MD.tasksOf(n.text)) if (!t.done) out.push({ ...t, name: n.name });
  return out;
}
/* Command palette and quick switcher: fuzzy matching with highlighted letters, grouped commands, recent commands first, shortcut hints for this platform */
const CMD_GROUPS = [
  ['Notes', ['new', 'today', 'pin', 'history', 'splitcur', 'splitclose', 'trash', 'starter', 'samples']],
  ['View', ['toggle', 'graph', 'localgraph', 'focus', 'livepreview', 'theme', 'bigger', 'smaller', 'reset', 'tasks']],
  ['Find', ['find', 'gfind']],
  ['Share and back up', ['pdf', 'export', 'backup', 'restore', 'sync', 'import', 'clipper']],
  ['Privacy', ['encrypt', 'lock', 'lockall', 'chpass', 'decrypt']],
  ['Tabs and navigation', ['newtab', 'closetab', 'nexttab', 'prevtab', 'back', 'forward']],
  ['Help and settings', ['settings', 'tour', 'shortcuts']],
];
const CMD_GROUP = new Map(); for (const [g, ids] of CMD_GROUPS) ids.forEach((id) => CMD_GROUP.set(id, g));
const hintLabel = (h) => (!h ? '' : h.split('+').map((k) => (k === 'Plus' ? '+' : isMac ? { 'Ctrl/Cmd': '⌘', Cmd: '⌘', Ctrl: '⌃', Shift: '⇧', Alt: '⌥' }[k] || k : k === 'Ctrl/Cmd' ? 'Ctrl' : k)).join(isMac ? '' : '+'));
const cmdHint = (c) => (c.id && settings.hotkeys && settings.hotkeys[c.id] ? MD.comboLabel(settings.hotkeys[c.id], isMac) : hintLabel(c.hint));       // your own shortcut wins over the built-in one
const recentCmds = () => { try { return JSON.parse(localStorage.getItem('recentCmds') || '[]').filter((x) => typeof x === 'string'); } catch { return []; } };
const pushRecentCmd = (id) => { try { localStorage.setItem('recentCmds', JSON.stringify([id, ...recentCmds().filter((x) => x !== id)].slice(0, 6))); } catch {} };
const rowKb = (c) => { const h = cmdHint(c); return h ? `<span class="kb">${esc(h)}</span>` : ''; };
function swRender() {
  if (swMode === 'tasks') {
    const l = $('#swq').value.trim().toLowerCase();
    swRows = allTasks().filter((t) => !l || (t.text + ' ' + t.name).toLowerCase().includes(l)).slice(0, 50);
    swSel = Math.min(swSel, Math.max(0, swRows.length - 1));
    $('#swl').innerHTML = swRows.map((t, i) => `<div class="item${i === swSel ? ' on' : ''}" data-i="${i}"><input type="checkbox" class="tk" data-tk="${i}" title="Mark done">${esc(t.text)}<span class="snip" style="float:right">${esc(t.name)}</span></div>`).join('') || '<div class="empty">No open tasks</div>';
    return;
  }
  if (swMode === 'cmds') {
    const v = $('#swq').value.trim();
    const tpls = [...notes.keys()].filter((n) => /^templates\//i.test(n)).sort().map((n) => ({ name: 'New note from template: ' + n.slice(10), run: () => newFromTemplate(n), group: 'Notes' }));
    const all = [...COMMANDS, ...tpls].map((c) => ({ ...c, group: c.group || CMD_GROUP.get(c.id) || 'Other' }));
    let html = '';
    if (!v) {                                                                         // nothing typed: recent commands, then everything by group
      const recent = recentCmds().map((id) => all.find((c) => c.id === id)).filter(Boolean).slice(0, 5);
      const order = [...CMD_GROUPS.map((g) => g[0]), 'Notes', 'Other'], seen = new Set(), sections = [];
      if (recent.length) sections.push(['Recent', recent]);
      for (const g of order) if (!seen.has(g)) { seen.add(g); const list = all.filter((c) => c.group === g && !recent.includes(c)); if (list.length) sections.push([g, list]); }
      swRows = sections.flatMap((x) => x[1]); swSel = Math.min(swSel, Math.max(0, swRows.length - 1));
      let k = 0;
      $('#swl').innerHTML = sections.map(([label, list]) => `<div class="gh" role="presentation">${esc(label)}</div>` + list.map((c) => { const i = k++; return `<div class="item${i === swSel ? ' on' : ''}" data-i="${i}">${esc(c.name)}${rowKb(c)}</div>`; }).join('')).join('');
      return;
    }
    const scored = all.map((c) => ({ c, m: PNUI.fuzzy(v, c.name) })).filter((x) => x.m).sort((a, b) => b.m.score - a.m.score);
    swRows = scored.map((x) => x.c); swSel = Math.min(swSel, Math.max(0, swRows.length - 1));
    $('#swl').innerHTML = scored.map((x, i) => `<div class="item${i === swSel ? ' on' : ''}" data-i="${i}">${PNUI.highlight(x.c.name, x.m.idx)}${rowKb(x.c)}</div>`).join('') || '<div class="empty">No matching command</div>';
    return;
  }
  const v = $('#swq').value.trim();
  const scored = [];
  for (const n of notes.values()) {
    let m = v ? PNUI.fuzzy(v, n.name) : { score: 0, idx: [] }, via = '';
    if (v && !m) for (const a of aliasesCached(n)) { const am = PNUI.fuzzy(v, a); if (am) { m = { score: am.score - 40, idx: [] }; via = a; break; } }   // a note is also found by its alias
    if (m) scored.push({ n, m, via });
  }
  scored.sort((a, b) => b.m.score - a.m.score || (b.n.mtime || 0) - (a.n.mtime || 0));                     // best match first, then most recently edited
  swRows = scored.slice(0, 12).map((x) => x.n.name);
  const extra = scored.slice(0, 12);
  if (v && !notes.has(v)) swRows.push({ create: v });
  swSel = Math.min(swSel, swRows.length - 1);
  $('#swl').innerHTML = swRows.map((r, i) => {
    if (r.create) return `<div class="item${i === swSel ? ' on' : ''}" data-i="${i}">Create “${esc(r.create)}”</div>`;
    const x = extra[i], k = r.lastIndexOf('/') + 1, folder = r.slice(0, k), base = r.slice(k);
    const idx = (x.m.idx || []).filter((p) => p >= k).map((p) => p - k);
    return `<div class="item${i === swSel ? ' on' : ''}" data-i="${i}">${folder ? `<span class="fp">${esc(folder)}</span>` : ''}${PNUI.highlight(base, idx)}${x.via ? `<span class="kb">alias: ${esc(x.via)}</span>` : (notes.get(r).cipher ? '<span class="kb">🔒</span>' : '')}</div>`;
  }).join('');
}
function swOpen(mode) { if (!swModal) swModal = PNUI.modal($('#sw'), {}); swMode = mode || 'notes'; $('#swq').placeholder = swMode === 'cmds' ? 'Type a command…' : swMode === 'tasks' ? 'Filter open tasks…' : 'Jump to or create a note…'; $('#sw').style.display = 'flex'; $('#swq').value = ''; swSel = 0; swRender(); $('#swq').focus(); }
function swClose() { $('#sw').style.display = 'none'; if (swModal) { swModal.release(); swModal = null; } }
async function toggleTask(t) {
  const n = notes.get(t.name); if (!n) return;
  const L = n.text.split('\n'); if (!/\[ \]/.test(L[t.line] || '')) return;
  L[t.line] = L[t.line].replace('[ ]', '[x]'); const text = L.join('\n');
  try {
    const r = await putNote(n, text, n.base ?? 0);
    n.text = text; n.base = r.mtime;
    if (cur === t.name) { const ed = $('#ed'); if (ed) { ed.value = text; syncEditor(); } else renderPane(); }
    say('Task done');
  } catch (e) { say('Could not update task: ' + e.message); }
  swRender();
}
function swPick(i, o = {}) { const r = swRows[i]; swClose(); if (!r) return; if (swMode === 'cmds' && r.id) pushRecentCmd(r.id); if (swMode === 'tasks') { open(r.name, false); return; } if (r.run) setTimeout(r.run, 0); else if (o.newTab && !r.create) openInNewTab(r, false); else open(r.create || r, !!r.create); }

/* events */
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('side-open') && !e.target.closest('#side, #menu')) document.body.classList.remove('side-open');
  if (e.target.id === 'emptytrash') { PNUI.askConfirm({ title: 'Empty the trash?', message: 'Everything in the trash is deleted for good.', ok: 'Delete forever', danger: true }).then((yes) => { if (yes) api('/api/trash', { method: 'DELETE' }).then(() => { trashMode = true; showTrash(); }); }); return; }
  const rs = e.target.closest('[data-restore]');
  if (rs) { api('/api/restore', { method: 'POST', body: JSON.stringify({ id: rs.dataset.restore }) }).then(async (r) => { await load(); trashMode = false; trashIcon(false); renderList(); open(r.name, false); }); return; }
  const tcl = e.target.closest('[data-tabclose]');
  if (tcl) { e.stopPropagation(); closeTab(+tcl.dataset.tabclose); return; }
  const tb = e.target.closest('[data-tab]');
  if (tb) { switchTab(+tb.dataset.tab); return; }
  if (e.target.closest('#newtab')) { newTab(); return; }
  if (e.target.closest('#es-notes')) { document.body.classList.add('side-open'); return; }
  if (e.target.closest('#es-new')) { newNote(); return; }
  const fo = e.target.closest('[data-folder]');
  if (fo) { const f = fo.dataset.folder; openFolders.has(f) ? openFolders.delete(f) : openFolders.add(f); saveOpenFolders(); renderList(); return; }
  const ssd = e.target.closest('[data-ssdel]');
  if (ssd) { const a = savedSearches(); a.splice(+ssd.dataset.ssdel, 1); setSearches(a); renderTags(); return; }
  const ssc = e.target.closest('[data-ss]');
  if (ssc) { $('#q').value = savedSearches()[+ssc.dataset.ss] || ''; renderList(); return; }
  if (e.target.closest('#sssave')) { const q = $('#q').value.trim(); if (q) setSearches([...savedSearches(), q]); renderTags(); return; }
  if (e.target.closest('#tagmore')) { tagsOpen = !tagsOpen; renderTags(); return; }
  const tg = e.target.closest('[data-tag]');
  if (tg) { e.preventDefault(); activeTag = activeTag === tg.dataset.tag ? null : tg.dataset.tag; renderList(); return; }
  const oh = e.target.closest('[data-h]');
  if (oh) { gotoHeading(+oh.dataset.h); return; }
  const lk = e.target.closest('[data-link]'); if (lk) { linkMention(lk.dataset.link); return; }
  const a = e.target.closest('[data-note]');
  if (a) { e.preventDefault(); const anchor = a.dataset.anchor, block = a.dataset.block;
    if (e.altKey && notes.has(a.dataset.note)) { openSplit(a.dataset.note); return; }
    (e.metaKey || e.ctrlKey ? openInNewTab : open)(a.dataset.note || cur, true).then(() => { if (anchor) gotoAnchor(anchor); else if (block) gotoBlock(block); }); }
});
let listRaf = 0; const renderListSoon = () => { if (!listRaf) listRaf = requestAnimationFrame(() => { listRaf = 0; renderList(); }); };
$('#q').oninput = renderListSoon;
document.addEventListener('auxclick', (e) => {                      // middle-click: close a tab / open a link in a new tab
  if (e.button !== 1) return;
  const tb = e.target.closest?.('[data-tab]'), a = e.target.closest?.('[data-note]');
  if (tb) { e.preventDefault(); closeTab(+tb.dataset.tab); } else if (a) { e.preventDefault(); openInNewTab(a.dataset.note, true); }
});


/* ---------- file tree ---------- */
let view = 'list'; try { view = localStorage.getItem('view') === 'files' ? 'files' : 'list'; } catch {}
let openFolders = new Set(); try { openFolders = new Set(JSON.parse(localStorage.getItem('openFolders') || '[]')); } catch {}
const saveOpenFolders = () => { try { localStorage.setItem('openFolders', JSON.stringify([...openFolders])); } catch {} };
function treeHtml(node, depth) {
  return node.children.map((c) => {
    if (c.type === 'folder') {
      const o = openFolders.has(c.path);
      return `<div class="item fold${o ? ' open' : ''}" data-folder="${esc(c.path)}" style="padding-left:${8 + depth * 14}px"><span class="chev">▸</span>${esc(c.name)} <small>${c.count}</small></div>` + (o ? treeHtml(c, depth + 1) : '');
    }
    return `<div class="item${c.name === cur ? ' on' : ''}" data-note="${esc(c.name)}" draggable="true" style="padding-left:${22 + depth * 14}px">${pins.has(c.name) ? '📌 ' : ''}${esc(c.label)}</div>`;
  }).join('');
}
function setView(v) {
  view = v; try { localStorage.setItem('view', v); } catch {}
  $('#vlist').classList.toggle('on', v === 'list'); $('#vfiles').classList.toggle('on', v === 'files');
  $('#vlist').setAttribute('aria-selected', v === 'list'); $('#vfiles').setAttribute('aria-selected', v === 'files');
  if (!trashMode) renderList();
}
$('#vlist').onclick = () => setView('list'); $('#vfiles').onclick = () => setView('files');
const dropTarget = (e) => { const f = e.target.closest('[data-folder]'), n = e.target.closest('[data-note]');
  return f ? f.dataset.folder : n && n.dataset.note.includes('/') ? n.dataset.note.slice(0, n.dataset.note.lastIndexOf('/')) : ''; };
const dragName = (e) => { const t = e.dataTransfer?.getData('text/plain') || ''; return t.startsWith('plainnote:') ? t.slice(10) : null; };
$('#list').addEventListener('dragstart', (e) => { const n = e.target.closest('[data-note]'); if (!n) return; e.dataTransfer.setData('text/plain', 'plainnote:' + n.dataset.note); e.dataTransfer.effectAllowed = 'move'; });
$('#list').addEventListener('dragover', (e) => {
  if (view !== 'files' || ![...(e.dataTransfer?.types || [])].includes('text/plain')) return;
  e.preventDefault();
  document.querySelectorAll('#list .drop').forEach((x) => x.classList.remove('drop'));
  (e.target.closest('[data-folder]') || (e.target.closest('[data-note]') ? null : $('#list')))?.classList.add('drop');
});
$('#list').addEventListener('dragleave', (e) => { if (!e.relatedTarget || !$('#list').contains(e.relatedTarget)) document.querySelectorAll('#list .drop').forEach((x) => x.classList.remove('drop')); });
$('#list').addEventListener('drop', async (e) => {
  document.querySelectorAll('#list .drop').forEach((x) => x.classList.remove('drop'));
  const name = dragName(e); if (!name || view !== 'files') return;
  e.preventDefault(); const to = dropTarget(e);
  if (to) { openFolders.add(to); saveOpenFolders(); }
  if (await moveNote(name, to)) say(`Moved to ${to || 'the top level'}`);
});
/* right-click menu */
function showCtx(items, x, y) {
  const el = $('#ctx');
  el.innerHTML = items.map((it, i) => (it ? `<button role="menuitem" data-ctx="${i}">${esc(it[0])}</button>` : '<hr>')).join('');
  el.style.display = 'block';
  el.style.left = Math.min(x, innerWidth - el.offsetWidth - 8) + 'px'; el.style.top = Math.min(y, innerHeight - el.offsetHeight - 8) + 'px';
  el._items = items;
}
const hideCtx = () => { $('#ctx').style.display = 'none'; };
$('#ctx').addEventListener('click', (e) => { const b = e.target.closest('[data-ctx]'); if (!b) return; const it = $('#ctx')._items[+b.dataset.ctx]; hideCtx(); it && it[1](); });
document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('#ctx')) hideCtx(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCtx(); });
const uniqueName = (base) => { let i = 0, n; do { n = i ? `${base} ${i + 1}` : base; i++; } while (notes.has(n)); return n; };
// Names of notes and folders may not contain these characters (the server and other file systems reject them).
const NAME_BAD = /[\\:*?"<>|]/;
const nameCheck = (v) => (!v.trim() ? 'Enter a name' : NAME_BAD.test(v) ? 'These characters are not allowed:  \\ : * ? " < > |' : '');
// A folder chooser: type to filter (fuzzy), arrow keys + Enter, or type a new folder path. Resolves to a folder ('' = the top level) or null.
function pickFolder({ title, current = '' }) {
  return new Promise((resolve) => {
    const body = document.createElement('div');
    body.innerHTML = '<label class="dlg-lbl">Folder<input type="text" id="pfq" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="pfl" placeholder="Type to search, or a new folder name"></label><div class="dlg-err" role="alert"></div><ul class="pf-list" id="pfl" role="listbox" aria-label="Folders"></ul>';
    const q = body.querySelector('input'), ul = body.querySelector('ul'), err = body.querySelector('.dlg-err'), all = ['', ...[...folders].sort()]; let rows = [], sel = 0;
    const label = (f) => (f === '' ? 'Top level' : f);
    const paint = () => {
      const v = q.value.trim().replace(/^\/+|\/+$/g, '');
      rows = all.map((f) => ({ f, m: v ? PNUI.fuzzy(v, label(f)) : { score: 0, idx: [] } })).filter((r) => r.m).sort((a, b) => b.m.score - a.m.score).slice(0, 60);
      if (v && !all.includes(v)) rows.push({ f: v, create: true });
      sel = Math.max(0, Math.min(sel, rows.length - 1)); err.textContent = '';
      ul.innerHTML = rows.map((r, i) => `<li role="option" id="pf${i}" data-i="${i}" aria-selected="${i === sel}" class="${i === sel ? 'on' : ''}">${r.create ? `Create “${PNUI.esc(r.f)}”` : PNUI.highlight(label(r.f), r.m.idx)}${r.f === current && !r.create ? ' <small>current</small>' : ''}</li>`).join('') || '<li class="none">No folders</li>';
      q.setAttribute('aria-activedescendant', rows.length ? 'pf' + sel : '');
    };
    const choose = (close) => {
      const r = rows[sel]; if (!r) return;
      if (r.create && r.f.split('/').some((x) => !x.trim() || NAME_BAD.test(x))) { err.textContent = 'Folder names cannot be empty or contain  \\ : * ? " < > |'; return; }
      close(r.f);
    };
    let dlg; const close = (v) => dlg.close(v);
    dlg = PNUI.openDialog({ title, width: '440px', body, focus: '#pfq', actions: [{ label: 'Cancel', onClick: (c) => c(null) }, { label: 'Move here', primary: true, onClick: (c) => choose(c) }] });
    q.oninput = () => { sel = 0; paint(); };
    q.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, rows.length - 1); paint(); ul.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); paint(); ul.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(close); }
    };
    ul.onclick = (e) => { const li = e.target.closest('li[data-i]'); if (li) { sel = +li.dataset.i; choose(close); } };
    q.value = current; paint(); q.select();
    dlg.closed.then((r) => resolve(typeof r === 'string' ? r : null));
  });
}
async function newFolder(parent) {
  const typed = await PNUI.askText({ title: parent ? `New folder in “${parent}”` : 'New folder', label: 'Folder name', ok: 'Create', validate: nameCheck });
  const sub = typed === null ? '' : typed.trim(); if (!sub) return;
  const name = parent ? parent + '/' + sub : sub;
  try { await api('/api/folder', { method: 'POST', body: JSON.stringify({ name }) }); } catch (e) { say('Could not create folder: ' + e.message); return; }
  openFolders.add(parent || name); openFolders.add(name); saveOpenFolders(); folders = await api('/api/folders').catch(() => folders); setView('files');
}
async function deleteFolder(path) {
  if (!(await PNUI.askConfirm({ title: 'Delete this folder?', message: `The empty folder “${path}” will be removed.`, ok: 'Delete folder', danger: true }))) return;
  try { await api('/api/folder?name=' + encodeURIComponent(path), { method: 'DELETE' }); }
  catch (e) { say(e.message === 'not empty' ? 'Folder is not empty' : 'Could not delete: ' + e.message); return; }
  folders = await api('/api/folders').catch(() => folders); renderList();
}
async function duplicateNote(name) {
  const n = notes.get(name); if (!n) return; await flush();
  const copy = uniqueName(name + ' copy');
  const body = n.cipher ? (n.enc ? await PNCrypto.encrypt(n.text, n.enc) : n.cipher) : n.text;      // a copy of an encrypted note stays encrypted (and locked unless this one is open)
  const r = await api('/api/note?name=' + encodeURIComponent(copy), { method: 'PUT', body, headers: { 'x-base-mtime': '0' } });
  const dup = { name: copy, text: n.text, mtime: Date.now(), base: r.mtime };
  if (n.cipher) { dup.cipher = body; if (n.enc) { dup.enc = n.enc; keyring.set(copy, n.enc); } }
  notes.set(copy, dup); await open(copy, false);
}
$('#list').addEventListener('contextmenu', (e) => {
  if (trashMode) return;
  const n = e.target.closest('[data-note]'), f = e.target.closest('[data-folder]');
  e.preventDefault();
  if (n) {
    const name = n.dataset.note, dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '';
    showCtx([['Open', () => open(name, false)], ['Open in new tab', () => openInNewTab(name, false)], ['Open to the right', () => openSplit(name)], null,
      ['Rename…', async () => { const typed = await PNUI.askText({ title: 'Rename note', label: 'Name', value: name.split('/').pop(), ok: 'Rename', validate: nameCheck }); const v = typed === null ? '' : typed.trim(); if (v && dir + v !== name) await renameNote(name, dir + v); }],
      ['Duplicate', () => duplicateNote(name)],
      ['Move to folder…', async () => { const v = await pickFolder({ title: `Move “${name.split('/').pop()}”`, current: dir.replace(/\/$/, '') }); if (v !== null) await moveNote(name, v); }],
      [pins.has(name) ? 'Unpin' : 'Pin to top', () => { pins.has(name) ? pins.delete(name) : pins.add(name); savePins(); renderPin(); renderList(); }],
      ['Copy link', () => { try { navigator.clipboard.writeText(`[[${name}]]`); } catch {} }], null,
      ['Move to trash…', async () => { await open(name, false); $('#del').click(); }]], e.clientX, e.clientY);
  } else {
    const path = f ? f.dataset.folder : '';
    showCtx([['New note here', async () => { if (path) { openFolders.add(path); saveOpenFolders(); } await open(uniqueName((path ? path + '/' : '') + 'Untitled'), true); }],
      ['New folder…', () => newFolder(path)], ...(f ? [null, ['Delete empty folder…', () => deleteFolder(path)]] : [])], e.clientX, e.clientY);
  }
});

/* ---------- properties (frontmatter) ---------- */
let propsOpen = true, addingProp = false, propsSig = '', curProps = [];
try {
  const saved = localStorage.getItem('propsOpen');
  propsOpen = saved === null ? !(matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 || document.documentElement.classList.contains('touch')) : saved !== '0';   // collapsed by default on phones
} catch {}
function renderProps(force) {
  const el = $('#props');
  if (!cur || graphOn || !notes.get(cur) || isLocked(notes.get(cur))) { el.style.display = 'none'; propsSig = ''; return; }
  const ps = MD.properties(notes.get(cur).text), sig = JSON.stringify([cur, ps, propsOpen, addingProp]);
  if (!force && sig === propsSig) return;
  if (!force && el.contains(document.activeElement)) return;
  propsSig = sig; curProps = ps; el.style.display = 'block';
  const row = (p, i) => {
    const k = esc(p.key);
    const ctl = p.type === 'checkbox' ? `<input type="checkbox" data-prop="${i}" aria-label="${k}"${p.value ? ' checked' : ''}>`
      : p.type === 'list' ? `<input data-prop="${i}" aria-label="${k}" value="${esc(p.value.join(', '))}" placeholder="a, b, c">`
      : `<input data-prop="${i}" aria-label="${k}" type="${p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : 'text'}" value="${esc(String(p.value))}">`;
    return `<div class="prow"><label title="${k}">${k}</label>${ctl}<button class="x" data-propdel="${i}" aria-label="Remove ${k}" title="Remove">×</button></div>`;
  };
  const head = ps.length ? `<a id="ptoggle">${propsOpen ? '▾' : '▸'} Properties · ${ps.length}</a>` : `<a id="ptoggle">+ Add property</a>`;
  const open = ps.length ? propsOpen : addingProp;
  el.innerHTML = `<div class="phead">${head}</div>` + (open ? ps.map(row).join('') + `<div class="prow add"><input id="pnew" placeholder="New property name" aria-label="New property name"><button id="padd">Add</button></div>` : '');
}
function setNoteText(t) {
  const n = notes.get(cur); if (!n || n.text === t) return;
  n.text = t; n.mtime = Date.now(); aliasMap = null; dirty = true; unsaved.add(cur);
  const ed = $('#ed'); if (ed) { ed.value = t; syncEditor(); } else if ($('#lp')) { lp.lines = t.split('\n'); lpPaint(); } else if ($('#pv')) $('#pane').innerHTML = `<div id="pv">${md(t)}</div>`;
  updateWC(); renderOutline(); renderList(); renderProps(true); if (split && split === cur) renderSplitSoon();
  saveState('Editing…'); clearTimeout(timer); timer = setTimeout(flush, settings.autosave || 600);
}
$('#props').addEventListener('change', (e) => {
  const i = e.target.dataset.prop; if (i == null || !curProps[+i]) return;
  const p = curProps[+i]; let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (p.type === 'list') v = String(v).split(',').map((x) => x.trim()).filter(Boolean);
  setNoteText(MD.setProperty(notes.get(cur).text, p.key, v));
});
function addProperty() {
  const k = ($('#pnew')?.value || '').trim().replace(/\s+/g, '-');
  if (!/^[\w-]+$/.test(k)) { say('Property names use letters, numbers, - and _'); return; }
  addingProp = false; setNoteText(MD.setProperty(notes.get(cur).text, k, '')); setTimeout(() => $('#props input[data-prop]:last-of-type')?.focus(), 0);
}
$('#props').addEventListener('click', (e) => {
  if (e.target.closest('#ptoggle')) { if (curProps.length) { propsOpen = !propsOpen; try { localStorage.setItem('propsOpen', propsOpen ? '1' : '0'); } catch {} } else addingProp = !addingProp; renderProps(true); if (addingProp) $('#pnew')?.focus(); return; }
  if (e.target.closest('#padd')) return addProperty();
  const d = e.target.closest('[data-propdel]'); if (d && curProps[+d.dataset.propdel]) setNoteText(MD.removeProperty(notes.get(cur).text, curProps[+d.dataset.propdel].key));
});
$('#props').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'pnew') { e.preventDefault(); addProperty(); } });

/* hover preview: pause on a [[link]] to peek at the note (or the linked section) */
const hp = document.createElement('div'); hp.id = 'hp'; document.body.appendChild(hp);
let hpTimer = 0;
function hpHide() { clearTimeout(hpTimer); hp.style.display = 'none'; }
function hpShow(a) {
  const n = notes.get(a.dataset.note); if (!n) return;
  let body = MD.frontmatter(n.text).body;
  if (a.dataset.anchor) body = MD.section(body, a.dataset.anchor) || body;
  hp.innerHTML = `<div class="hp-title">${esc(n.name.split('/').pop())}</div><div class="hp-body">${md(body.split('\n').slice(0, 14).join('\n')) || '<i>Empty note</i>'}</div>`;
  hp.style.display = 'block';
  const r = a.getBoundingClientRect(), w = hp.offsetWidth, h = hp.offsetHeight;
  hp.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  hp.style.top = (r.bottom + 6 + h > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
}
document.addEventListener('mouseover', (e) => {
  const a = e.target.closest('#pv a[data-note], #back a[data-note]');
  if (!a || a.classList.contains('new')) return;
  clearTimeout(hpTimer); hpTimer = setTimeout(() => hpShow(a), 450);
});
document.addEventListener('mouseout', (e) => { if (e.target.closest('#pv a[data-note], #back a[data-note], #hp')) hpHide(); });
document.addEventListener('mousedown', hpHide); document.addEventListener('scroll', hpHide, true);

/* sync */
async function syncStatus() {
  try { const s = await api('/api/sync/status');
    $('#ss').textContent = !s.isRepo || !s.remote ? 'Not set up' : s.dirty ? `${s.dirty} unsynced` : 'Up to date' + (lastSyncAt ? ' · synced ' + relTime(lastSyncAt) : '');
    return s; } catch { return null; }
}
let syncing = false;
async function doSync(auto) {
  if (syncing) return; syncing = true;
  const btn = $('#sync'); btn.disabled = true;
  try {
    await flush();
    let s = await syncStatus();
    if (!s?.isRepo || !s.remote) {
      if (auto) return;
      const url = await PNUI.askText({ title: 'Sync with git', message: 'Create an empty private repository first, then paste its address.', label: 'Repository address', value: s?.remote || '', placeholder: 'git@github.com:you/notes.git', ok: 'Connect',
        validate: (v) => (!v.trim() ? 'Enter the repository address' : /^(https:\/\/|ssh:\/\/|git@)\S+$/.test(v.trim()) ? '' : 'Use an https://, ssh:// or git@host:user/repo.git address') });
      if (!url) return;
      await api('/api/sync/setup', { method: 'POST', body: JSON.stringify({ url: url.trim() }) });
    }
    $('#ss').textContent = 'Syncing…';
    const before = cur && notes.get(cur)?.text;
    const r = await api('/api/sync', { method: 'POST' }); lastSyncAt = Date.now();
    if (dirty) { $('#ss').textContent = r.message; return; }   // user typed meanwhile; don't clobber
    await load();
    if (cur && !notes.has(cur)) { cur = null; renderPane(); renderBack(); }
    else if (cur && notes.get(cur).text !== before) renderPane();
    $('#ss').textContent = r.message; $('#ss').title = '';
    macPost({ t: 'notify', title: 'Sync finished', body: r.message });
  } catch (e) { $('#ss').textContent = e.message; $('#ss').title = e.message; macPost({ t: 'notify', title: 'Sync failed', body: e.message }); }
  finally { btn.disabled = false; syncing = false; }
}
$('#sync').onclick = () => doSync(false);
let autoTimer = null;
function setAuto(on) {
  clearInterval(autoTimer); autoTimer = on ? setInterval(() => { if (!document.hidden) doSync(true); }, 120000) : null;
  try { localStorage.setItem('autoSync', on ? '1' : ''); } catch {}
}
$('#auto').onchange = (e) => { setAuto(e.target.checked); if (e.target.checked) doSync(true); };
try { if (localStorage.getItem('autoSync')) { $('#auto').checked = true; setAuto(true); } } catch {}
syncStatus();
/* text size: Ctrl/Cmd + / - / 0 (editor and preview), remembered */
let fontSize = 14; try { fontSize = Number(localStorage.getItem('fontSize')) || 14; } catch {}
function setFontSize(n, save) {
  fontSize = Math.min(28, Math.max(10, n));
  document.documentElement.style.setProperty('--fs', fontSize + 'px');
  if (save) try { fontSize === 14 ? localStorage.removeItem('fontSize') : localStorage.setItem('fontSize', fontSize); } catch {}
  syncEditor(); caretIntoView();
}
document.documentElement.style.setProperty('--fs', fontSize + 'px');
/* toolbar icons (inline SVG; the buttons keep their ids and aria-labels) */
const ICO = {
  plus: '<path d="M8 3v10M3 8h10"/>', cal: '<rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>',
  sync: '<path d="M13 8a5 5 0 0 0-9-3M3 2.5V5h2.5M3 8a5 5 0 0 0 9 3M13 13.5V11h-2.5"/>', trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4"/>',
  box: '<rect x="2.5" y="3" width="11" height="3" rx="1"/><path d="M3.5 6v6.5h9V6M6.5 9h3"/>', pin: '<path d="M6 2.5h4l-.7 4 2 2.2H4.7l2-2.2zM8 8.7v4.8"/>',
  graph: '<circle cx="4" cy="4.5" r="1.6"/><circle cx="12" cy="5" r="1.6"/><circle cx="8" cy="12" r="1.6"/><path d="M5.3 5.5l5.4-.3M5 6l2.2 4.6M10.8 6.4L8.9 10.5"/>',
  eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>', pencil: '<path d="M3 13l.6-3L11 2.6a1.4 1.4 0 0 1 2 2L5.6 12zM9.8 3.8l2.4 2.4"/>',
  x: '<path d="M4 4l8 8M12 4l-8 8"/>', list: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>', search: '<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2L13.8 13.8"/>', gear: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"/>',
  more: '<circle cx="3.5" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="12.5" cy="8" r=".9"/>', del: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
};
function setIcon(sel, name, label) {
  const b = $(sel); if (!b) return;
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[name]}</svg>`; b.classList.add('ico');
  if (label) b.setAttribute('aria-label', label);
}
[['#new', 'plus'], ['#today', 'cal'], ['#sync', 'sync'], ['#trash', 'box'], ['#gr', 'graph'], ['#del', 'del'], ['#more', 'more']].forEach(([s, n]) => setIcon(s, n));
setIcon('#pin', 'pin'); setIcon('#tog', 'eye');
function trashIcon(on) { setIcon('#trash', on ? 'cal' : 'box', on ? 'Back to notes' : 'Trash'); $('#trash').title = on ? 'Back to notes' : 'Deleted notes'; }
$('#more').onclick = (e) => { e.stopPropagation(); $('#moremenu').classList.toggle('on'); };
document.addEventListener('click', () => $('#moremenu').classList.remove('on'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#moremenu').classList.remove('on'); });
$('#pinm').onclick = () => { haptic('success'); $('#pin').click(); }; $('#grm').onclick = () => $('#gr').click(); $('#delm').onclick = () => $('#del').click();
$('#pdfb').onclick = () => exportPdf(); $('#gfb').onclick = () => openGlobalFind();
/* theme: auto (follow the system) -> light -> dark */
const THEMES = ['auto', 'light', 'dark'], ICON = { auto: '◐', light: '☀', dark: '☾' };
function applyTheme(t, save) {
  const root = document.documentElement;
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
  $('#theme').textContent = ICON[t]; $('#theme').title = `Theme: ${t} (click or Ctrl/Cmd+Shift+L to change)`; $('#theme').dataset.mode = t;
  macPost({ t: 'theme', v: t });
  if (save) try { t === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', t); } catch {}
}
let savedTheme = 'auto'; try { savedTheme = localStorage.getItem('theme') || 'auto'; } catch {}
applyTheme(THEMES.includes(savedTheme) ? savedTheme : 'auto', false);
$('#theme').onclick = () => applyTheme(THEMES[(THEMES.indexOf($('#theme').dataset.mode) + 1) % 3], true);
$('#new').onclick = newNote;
$('#today').onclick = openToday;
$('#exp').onclick = exportHtml;
$('#pin').onclick = () => { if (!cur) return; pins.has(cur) ? pins.delete(cur) : pins.add(cur); savePins(); renderPin(); renderList(); };
$('#gr').onclick = async () => { await flush(); graphOn = !graphOn; renderPane(); };
$('#tog').onclick = () => { if (!cur) return; graphOn = false; preview = !preview; flush(); renderPane(); };
$('#del').onclick = async () => {
  if (!cur) return;
  await flush();                                                       // the trash copy should hold the latest text
  const name = cur, sess = keyring.get(name), short = name.split('/').pop();
  let res;
  try { res = await api('/api/note?name=' + encodeURIComponent(name), { method: 'DELETE' }); } catch (e) { say('Could not move to the trash: ' + e.message); return; }
  keyring.delete(name);
  const gone = cur, keep = tabs[ti]; tabs = tabs.filter((t) => t === keep || t.name !== gone); keep.name = null; ti = tabs.indexOf(keep); renderTabs(); saveTabs();
  unsaved.delete(gone); notes.delete(cur); cur = null; dirty = unsaved.size > 0; if (split === gone) closeSplit(); saveState(''); $('#title').value = ''; $('#title').disabled = true;
  location.hash = ''; renderList(); renderPane(); renderBack();
  say(`Moved “${short}” to the trash`, { action: res.id ? { label: 'Undo', run: () => undoDelete(res.id, short, sess) } : undefined });
};
async function undoDelete(id, short, sess) {
  try {
    const r = await api('/api/restore', { method: 'POST', body: JSON.stringify({ id }) });
    if (sess) keyring.set(r.name, sess);                               // an encrypted note that was unlocked comes back unlocked
    await load(); renderList(); await open(r.name, false); say(`Restored “${short}”`);
  } catch (e) { say('Could not restore: ' + e.message); }
}
let trashMode = false;
async function showTrash() {
  trashMode = !trashMode; trashIcon(trashMode);
  if (!trashMode) return renderList();
  const items = await api('/api/trash');
  $('#tags').innerHTML = '';
  $('#list').innerHTML = (items.length ? `<div class="trashrow" style="padding:4px 8px"><span>${items.length} deleted</span><button id="emptytrash">Empty</button></div>` : '')
    + (items.map((t) => `<div class="item trashrow" data-restore="${esc(t.id)}" title="Click to restore"><span>${esc(t.name)}</span><small>↩</small></div>`).join('') || '<div class="empty">Trash is empty</div>');
}
$('#trash').onclick = showTrash;
$('#menu').onclick = () => document.body.classList.toggle('side-open');
$('#title').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } };
$('#title').onchange = rename;
$('#swq').oninput = () => { swSel = 0; swRender(); };
$('#swl').onclick = (e) => { const tk = e.target.closest('[data-tk]'); if (tk) { e.stopPropagation(); toggleTask(swRows[+tk.dataset.tk]); return; } const i = e.target.closest('[data-i]'); if (i) swPick(+i.dataset.i); };
$('#sw').onmousedown = (e) => { if (e.target.id === 'sw') swClose(); };
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if ($('#sw').style.display === 'flex') {
    if (e.key === 'Escape') swClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); swSel = Math.min(swSel + 1, swRows.length - 1); swRender(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); swSel = Math.max(swSel - 1, 0); swRender(); }
    else if (e.key === 'Enter') swPick(swSel, { newTab: e.metaKey || e.ctrlKey });
    return;
  }
  if (e.key === 'Escape' && document.body.classList.contains('focus') && !frOpen()) { toggleFocus(); return; }
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (e.shiftKey && (e.key === '[' || e.key === '{')) { e.preventDefault(); stepTab(-1); }
  else if (e.shiftKey && (e.key === ']' || e.key === '}')) { e.preventDefault(); stepTab(1); }
  else if (e.key === ',' && !e.shiftKey && !e.altKey) { e.preventDefault(); openSettings(); }
  else if (e.altKey && e.code === 'Backslash') { e.preventDefault(); if (cur) openSplit(cur); }
  else if (k === 't' && !e.shiftKey) { e.preventDefault(); newTab(); }
  else if (k === 'w' && !e.shiftKey) { e.preventDefault(); closeTabCmd(); }
  else if (k === 'p' && e.shiftKey) { e.preventDefault(); swOpen('cmds'); }
  else if (k === 'k') { e.preventDefault(); swOpen(); }
  else if (k === 'n') { e.preventDefault(); newNote(); }
  else if (k === 'g') { e.preventDefault(); $('#gr').click(); }
  else if (k === 'e') { e.preventDefault(); $('#tog').click(); }
  else if (k === 's') { e.preventDefault(); flush(); }
  else if (k === 'f' && e.shiftKey) { e.preventDefault(); toggleFocus(); }
  else if (k === 'h' && e.shiftKey) { e.preventDefault(); openGlobalFind(); }
  else if (k === 'f') { e.preventDefault(); openFind(); }
  else if (k === 't' && e.shiftKey) { e.preventDefault(); openToday(); }
  else if (e.key === '=' || e.key === '+') { e.preventDefault(); setFontSize(fontSize + 1, true); }
  else if (e.key === '-') { e.preventDefault(); setFontSize(fontSize - 1, true); }
  else if (e.key === '0') { e.preventDefault(); setFontSize(14, true); }
  else if (e.key === '[') { e.preventDefault(); history.back(); }
  else if (e.key === ']') { e.preventDefault(); history.forward(); }
  else if (k === 'l' && e.shiftKey) { e.preventDefault(); $('#theme').click(); }
  else if (e.key === '/' && !e.shiftKey && !e.altKey) { e.preventDefault(); showShortcuts(); }
});
window.addEventListener('focus', async () => {
  if (dirty) return;
  const c = cur, before = c && notes.get(c)?.text;
  await load();
  if (c && cur === c && !notes.has(c)) { cur = null; renderPane(); renderBack(); }
  else if (c && cur === c && !dirty && !graphOn && notes.get(c).text !== before) renderPane();   // changed on disk meanwhile
});

/* installable web app: keep the shell available offline when served over HTTPS or from another machine (never on the local desktop server) */
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('offline', () => { say('Offline: showing what is on screen'); });
window.addEventListener('online', () => { say('Back online'); load(); });
setInterval(() => fetch('/api/ping').catch(() => {}), 10000);   // lets the desktop launcher notice when the window is closed
/* back / forward: every opened note is a history entry, so the browser buttons, Alt+Arrows and Ctrl/Cmd+[ ] walk through them */
window.addEventListener('hashchange', () => {
  let h = ''; try { h = decodeURIComponent(location.hash.slice(1)); } catch {}
  if (h && h !== cur && notes.has(h)) open(h, false);
});
applySettings(); loadSnippets(); buildTabbar();
setView(view);
function showLoadError(e) {
  PNUI.emptyState($('#list'), { title: 'Could not load your notes', body: `${reachable(e.message)}. Your files are untouched.`, actions: [{ label: 'Try again', primary: true, run: () => load().then(() => { $('#status').textContent = ''; renderPane(); }, showLoadError) }] });
  say('Could not load your notes: ' + reachable(e.message), { kind: 'error' });
}
plainnote.ready = load().then(async () => {
  let h = decodeURIComponent(location.hash.slice(1));
  try {                                                              // restore the tabs from last time
    const sv = JSON.parse(localStorage.getItem('tabs') || 'null'); let seen = 0, idx = 0; const ok = [];
    if (sv && Array.isArray(sv.tabs)) sv.tabs.forEach((t, j) => { if (t && t.name && notes.has(t.name)) { if (j === sv.i) idx = seen; seen++; ok.push({ name: t.name, preview: !!t.preview }); } });
    if (ok.length) { tabs = ok; ti = Math.min(idx, ok.length - 1); if (!h) { h = ok[ti].name; pendingPreview = ok[ti].preview; } }
  } catch {}
  if (!h) try { h = localStorage.getItem('last') || ''; } catch {}   // reopen where you left off
  renderSplit();
  if (h) await open(h, false);
  if (!cur) renderPane();                                           // nothing to open: show the (touch-aware) empty state
  if (/[?&]graph\b/.test(location.search)) { graphOn = true; renderPane(); }   // ?graph opens the graph view (used for screenshots)
  if (/[?&]preview\b/.test(location.search) && cur) { preview = true; renderPane(); }
  PNTour.maybeStart();
}).catch(showLoadError);

/* Image lightbox: click an image in the reading view to see it full size (click or Esc closes) */
document.addEventListener('click', (e) => {
  const img = e.target.closest('#pv img'); if (!img || e.target.closest('a')) return;
  const lb = document.createElement('div'); lb.id = 'lb'; lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); lb.setAttribute('aria-label', img.alt || 'Image'); lb.tabIndex = -1;
  const big = document.createElement('img'); big.src = img.src; big.alt = img.alt; lb.appendChild(big);
  let m; const close = () => { lb.remove(); m.release(); };
  lb.onclick = close; document.body.appendChild(lb); m = PNUI.modal(lb, { onEscape: close }); lb.focus();
});

/* Version history: the server keeps earlier versions of each note (every 2 minutes at most); pick one to preview, then restore it */
async function openHistory() {
  if (!cur) return; await flush();
  if (isLocked(notes.get(cur))) { say('Unlock this note to see its history'); return; }
  const name = cur; let list = [];
  try { list = await api('/api/history?name=' + encodeURIComponent(name)); } catch (e) { say('History failed: ' + e.message); return; }
  const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const d = PNUI.openDialog({ id: 'hist', className: 'dlg-hist', width: '760px', title: `History: ${name.split('/').pop()}`, body: `<div class="hbody"><ul>${list.map((v) => `<li data-id="${v.id}" tabindex="0">${esc(when(v.id))}<small>${v.size} B</small></li>`).join('') || '<li class="none">No earlier versions yet. They appear after you edit this note.</li>'}</ul><pre id="hpre">Pick a version to preview it.</pre></div>`,
    actions: [{ label: 'Restore this version', id: 'hr', primary: true, disabled: true, onClick: () => {} }] });
  const box = d.box, close = () => d.close();
  let sel = null;
  const pick = async (li) => {
    box.querySelectorAll('li.on').forEach((x) => x.classList.remove('on')); li.classList.add('on');
    const v = await api('/api/history?name=' + encodeURIComponent(name) + '&id=' + li.dataset.id);
    let text = v.text;
    if (PNCrypto.isEnvelope(text)) {                                  // a version saved while the note was encrypted: show and restore the plain text, never the envelope
      try { text = (await PNCrypto.decrypt(text, notes.get(name).enc)).text; }
      catch { sel = null; $('#hpre').textContent = 'This version was encrypted with a different passphrase, so it cannot be shown or restored here.'; $('#hr').disabled = true; return; }
    }
    sel = text; $('#hpre').textContent = text; $('#hr').disabled = false;
  };
  box.onclick = (e) => { const li = e.target.closest('li[data-id]'); if (li) pick(li); };
  box.onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('li[data-id]')) pick(e.target); };
  $('#hr').onclick = () => {
    if (sel === null || !notes.get(name)) return;
    const n = notes.get(name), before = n.text; n.text = sel; close();
    if (cur === name) { renderPane(); afterTextChange(); }          // saved like any edit; the version it replaced is kept in history
    say('Restored an earlier version', { action: { label: 'Undo', run: () => { const m = notes.get(name); if (!m || isLocked(m)) return; m.text = before; if (cur === name) { renderPane(); afterTextChange(); } else { m.mtime = Date.now(); putNote(m, before, m.base ?? 0).then((r) => { m.base = r.mtime; }, () => {}); } say('Undid the restore'); } } });
  };
}

/* Web clipper: a bookmark that saves the page you're reading (or your selection) here as a Markdown note */
function openClipper() {
  const d = PNUI.openDialog({ id: 'clipdlg', width: '560px', title: 'Web clipper', body: `
<p>Drag this to your bookmarks bar: <a id="clipbm" class="att" style="padding:3px 10px;border:1px solid var(--line);border-radius:6px;text-decoration:none">Clip to Plainnote</a></p>
<p>Then, on any page, select some text (or select nothing to take the whole article) and click the bookmark. A small window shows the page as Markdown to edit and save into <b>Clippings/</b>, tagged <code>#clipping</code>, with the source link.</p>
<p style="color:var(--mute);font-size:13px">The bookmark points at <code>${esc(location.origin)}</code>, so it only works while Plainnote is running at that address: use <code>node server.js ~/Notes 4777</code> for a fixed one. The Mac app picks a new port each launch. Allow pop-ups when asked. A few sites block bookmarks with a strict security policy.</p>` });
  $('#clipbm').setAttribute('href', PNClip.bookmarklet(location.origin));
  $('#clipbm').onclick = (e) => e.preventDefault();                 // drag it, don't run it here
}

/* Import: bring notes in from Obsidian, Notion, Evernote, Bear or any folder/zip of Markdown. Nothing is overwritten. */
function openImport() {
  const d = PNUI.openDialog({ id: 'impdlg', width: '580px', title: 'Import notes', canClose: () => !busy, body: `
<p>Choose what you exported. Everything becomes plain Markdown files, with links, images and folders kept.</p>
<ul class="impl"><li><b>Obsidian, Bear or a Markdown folder</b>: choose the folder (or a .zip of it).</li><li><b>Notion</b>: Export as <i>Markdown &amp; CSV</i> (or HTML), then choose the .zip.</li><li><b>Evernote</b>: File → Export Notes… as .enex, then choose the file.</li></ul>
<div class="improw"><button id="impf" class="pri">Choose files or a .zip…</button><button id="impd">Choose a folder…</button></div>
<input id="impfi" type="file" multiple hidden accept=".zip,.md,.markdown,.txt,.html,.htm,.enex,.csv,.png,.jpg,.jpeg,.gif,.webp,.svg,.pdf"><input id="impdi" type="file" webkitdirectory multiple hidden>
<div id="impsum" aria-live="polite"></div>
<div id="impgo" hidden><label>Put the imported notes in the folder <input id="impto" value="Imported" placeholder="(leave empty to merge into your notes)" spellcheck="false"></label>
<div class="improw"><button id="impgo2" class="pri">Import</button><span id="impst" role="status"></span></div></div>` });
  const box = d.box, close = () => d.close(); box.querySelector('.dlg-x').id = 'impx';
  let prepared = null, busy = false;
  const sum = (html) => { $('#impsum').innerHTML = html; };
  const prefix = () => $('#impto').value.trim().replace(/^\/+|\/+$/g, '');
  const planNow = () => PNImport.plan(prepared.files, { existing: new Set(notes.keys()), prefix: prefix(), html2md: PNClip.clip });
  async function chosen(list) {
    list = [...list]; if (!list.length) return;
    sum('Reading…'); $('#impgo').hidden = true;
    try {
      const raw = []; for (const f of list) raw.push({ path: f.webkitRelativePath || f.name, data: new Uint8Array(await f.arrayBuffer()) });
      prepared = await PNImport.prepare(raw);
      const p = planNow(), s = p.stats, parts = [`<b>${s.notes}</b> note${s.notes === 1 ? '' : 's'}`, `<b>${s.attachments}</b> image/PDF file${s.attachments === 1 ? '' : 's'}`];
      const kinds = [s.csv && `${s.csv} database table${s.csv === 1 ? '' : 's'}`, s.html && `${s.html} HTML page${s.html === 1 ? '' : 's'}`, s.enex && `${s.enex} Evernote file${s.enex === 1 ? '' : 's'}`].filter(Boolean);
      const warns = [...prepared.warnings, ...p.warnings];
      sum(`Found ${parts.join(' and ')}${kinds.length ? ' (including ' + kinds.join(', ') + ')' : ''}.` + (warns.length ? `<ul class="impw">${warns.slice(0, 6).map((w) => `<li>${esc(w)}</li>`).join('')}${warns.length > 6 ? `<li>…and ${warns.length - 6} more</li>` : ''}</ul>` : ''));
      $('#impgo').hidden = !s.notes && !s.attachments; $('#impgo2').disabled = !s.notes;
      if (!s.notes) sum($('#impsum').innerHTML + '<p>No notes were found in that selection.</p>');
    } catch (e) { sum(`<span class="bad">Could not read that: ${esc(e.message)}</span>`); }
  }
  $('#impf').onclick = () => $('#impfi').click(); $('#impd').onclick = () => $('#impdi').click();
  $('#impfi').onchange = (e) => chosen(e.target.files); $('#impdi').onchange = (e) => chosen(e.target.files);
  const zone = box.parentElement; zone.addEventListener('dragover', (e) => e.preventDefault()); zone.addEventListener('drop', (e) => { e.preventDefault(); chosen(e.dataTransfer.files); });
  $('#impgo2').onclick = async () => {
    if (busy || !prepared) return; busy = true; $('#impgo2').disabled = true;
    const st = (s) => { $('#impst').textContent = s; };
    try {
      const p = planNow(), uploaded = new Map(); let failed = 0, i = 0;
      for (const a of p.attachments) {
        st(`Attachments ${++i}/${p.attachments.length}…`);
        try { uploaded.set(a.from, (await api('/api/upload?name=' + encodeURIComponent(a.name), { method: 'POST', body: a.data })).path); } catch { failed++; }
      }
      const out = PNImport.finalize(p, uploaded); let done = 0, first = null, renamed = 0;
      for (const n of out) {
        st(`Notes ${++done}/${out.length}…`);
        let name = n.name;
        for (let k = 2; ; k++) {                                       // x-base-mtime: 0 makes the server answer 409 for an existing note, so nothing is overwritten
          try { await api('/api/note?name=' + encodeURIComponent(name), { method: 'PUT', headers: { 'x-base-mtime': '0' }, body: n.text }); break; }
          catch (e) { if (e.message !== 'conflict' || k > 50) throw e; name = `${n.name} ${k}`; renamed++; }
        }
        first = first || name;
      }
      await load(); renderList();
      busy = false;
      sum(`<b>Imported ${out.length} note${out.length === 1 ? '' : 's'}</b>${p.attachments.length - failed ? `, ${p.attachments.length - failed} file${p.attachments.length - failed === 1 ? '' : 's'}` : ''}, and fixed ${p.stats.links} link${p.stats.links === 1 ? '' : 's'}.` + (failed ? `<p class="bad">${failed} attachment${failed === 1 ? '' : 's'} could not be uploaded (over 20 MB?); those links were left as they were.</p>` : '') + (renamed ? `<p>${renamed} note${renamed === 1 ? ' was' : 's were'} renamed because the name was taken.</p>` : ''));
      $('#impgo').hidden = true; prepared = null;
      const b = document.createElement('button'); b.className = 'pri'; b.textContent = 'Open the first note'; b.onclick = () => { close(); open(first, false); }; $('#impsum').appendChild(b);
    } catch (e) { busy = false; $('#impgo2').disabled = false; st('Stopped: ' + e.message + '. Notes already imported are kept.'); await load().catch(() => {}); renderList(); }
  };
  $('#impf').focus();
}
/* Diagrams and charts: hover to copy them as SVG or PNG, or save a PNG (added here, so exports and published pages stay clean) */
(function () {
  const bgOf = () => { for (const el of [$('#pv'), document.body]) { const c = el && getComputedStyle(el).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; } return '#ffffff'; };
  async function act(kind, wrap) {
    const svg = wrap.querySelector('svg'); if (!svg) return;
    const color = getComputedStyle(wrap).color, bg = bgOf();
    try {
      if (kind === 'svg') { await navigator.clipboard.writeText(PNDiagram.standalone(svg, color, bg).svg); say('Copied the SVG'); return; }
      const blob = await PNDiagram.toPngBlob(svg, color, bg);
      if (kind === 'png') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); say('Copied the image'); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = ((svg.getAttribute('aria-label') || 'diagram').replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'diagram') + '.png';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); say('Saved ' + a.download);
    } catch (e) { say('Could not ' + (kind === 'save' ? 'save the PNG' : kind === 'svg' ? 'copy the SVG' : 'copy the image') + ' here: ' + e.message); }
  }
  function decorate() {
    for (const w of document.querySelectorAll('#pv .diagram-wrap:not([data-tb])')) {
      w.dataset.tb = '1';
      const tb = document.createElement('div'); tb.className = 'dtb';
      tb.innerHTML = '<button data-k="svg" title="Copy as SVG">SVG</button><button data-k="png" title="Copy as image">Copy</button><button data-k="save" title="Save as PNG">PNG</button>';
      tb.onclick = (e) => { const b = e.target.closest('button'); if (b) act(b.dataset.k, w); };
      w.appendChild(tb);
    }
  }
  new MutationObserver(decorate).observe($('#pane'), { childList: true, subtree: true });
  decorate();
})();
/* ---------- Encrypted notes (the crypto itself is in crypto.js) ---------- */
// A small passphrase dialog (the browser's prompt() can't hide typing and doesn't exist in every WebView). Resolves to the passphrase or null.
function askPass({ title, message, confirm: twice, ok = 'OK', warn }) {
  return new Promise((resolve) => {
    const d = PNUI.openDialog({ id: 'passdlg', width: '420px', title, body: `<form class="dlg-form">${message ? `<p>${esc(message)}</p>` : ''}${warn ? `<p class="pdw">${esc(warn)}</p>` : ''}
<label>Passphrase<input id="pd1" type="password" autocomplete="off" spellcheck="false"></label>${twice ? '<label>Again<input id="pd2" type="password" autocomplete="off" spellcheck="false"></label>' : ''}
<label class="pdshow"><input id="pds" type="checkbox"> Show</label><div id="pde" role="alert"></div><div class="pdact"><button type="button" id="pdc">Cancel</button><button type="submit" class="pri">${esc(ok)}</button></div></form>`, onClose: (r) => resolve(typeof r === 'string' ? r : null) });
    const box = d.box, done = (v) => d.close(v);
    $('#pds').onchange = (e) => { for (const i of box.querySelectorAll('input[type=password],input[data-pw]')) { i.type = e.target.checked ? 'text' : 'password'; i.dataset.pw = '1'; } };
    $('#pdc').onclick = () => done(null);
    box.querySelector('form').onsubmit = (e) => {
      e.preventDefault(); const a = $('#pd1').value;
      if ([...a].length < PNCrypto.MIN_PASS) { $('#pde').textContent = `Use at least ${PNCrypto.MIN_PASS} characters (a few random words work well).`; return; }
      if (twice && $('#pd2').value !== a) { $('#pde').textContent = 'The two passphrases are different.'; return; }
      done(a);
    };
  });
}

const NO_CRYPTO = 'Encryption needs a secure connection: open Plainnote on localhost or over https (for example with Tailscale Serve).';
function renderLocked() {
  const n = notes.get(cur);
  if (!PNCrypto.available()) { $('#pane').innerHTML = `<div class="lockcard"><div class="lki" aria-hidden="true">🔒</div><h2>This note is encrypted</h2><p>${NO_CRYPTO}</p></div>`; return; }
  $('#pane').innerHTML = `<div class="lockcard"><div class="lki" aria-hidden="true">🔒</div><h2>This note is encrypted</h2>
<p>Enter its passphrase to read and edit it. It is decrypted only in this window, and locks again after ${IDLE_MIN} minutes of inactivity.</p>
<form id="lkf"><input id="lkp" type="password" autocomplete="off" spellcheck="false" aria-label="Passphrase" placeholder="Passphrase"><button class="pri" type="submit">Unlock</button></form><div id="lke" role="alert"></div></div>`;
  $('#lkf').onsubmit = async (e) => {
    e.preventDefault(); const b = $('#lkf button'); b.disabled = true; $('#lke').textContent = '';
    try { await unlockNote(n.name, $('#lkp').value); }
    catch (err) { $('#lke').textContent = err.message; b.disabled = false; $('#lkp').select(); }
  };
  $('#lkp').focus();
}
async function unlockNote(name, pass) {
  const n = notes.get(name); if (!n || !n.cipher) return;
  const { text, session } = await PNCrypto.decrypt(n.cipher, pass);
  n.text = text; n.enc = session; keyring.set(name, session); aliasMap = null;
  if (cur === name) { renderPane(); renderOutline(); renderProps(true); updateWC(); if (!isTouch()) $('#ed')?.focus(); }
  if (split === name) renderSplit();
  renderList(); renderBack(); say('Unlocked');
}
async function lockNote(name) {
  const n = notes.get(name); if (!n || !n.enc) return true;
  if (cur === name) { await flush(); if (unsaved.has(name)) { say('Could not save, so the note was not locked'); return false; } }
  n.enc = null; n.text = ''; keyring.delete(name); aliasMap = null;
  if (cur === name) { renderPane(); renderOutline(); renderProps(true); updateWC(); }
  if (split === name) renderSplit();
  renderList(); renderBack(); say('Locked ' + name.split('/').pop()); return true;
}
async function lockAll() { let k = 0; for (const name of [...keyring.keys()]) if (await lockNote(name)) k++; if (!k) say('No unlocked notes'); }

async function encryptNote() {
  if (!cur) return; const n = notes.get(cur); await flush();
  if (!PNCrypto.available()) { say(NO_CRYPTO); return; }
  if (n.cipher) { say(n.enc ? 'This note is already encrypted' : 'This note is already encrypted: unlock it first'); return; }
  const pass = await askPass({ title: 'Encrypt this note', ok: 'Encrypt', confirm: true,
    message: 'Choose a passphrase. It never leaves this device, and the note is stored as encrypted text.',
    warn: 'There is no recovery: if you forget the passphrase, nobody can open this note. Earlier plain-text copies may remain in version history, git history, backups or the trash; the note’s name, size and dates stay visible.' });
  if (pass === null) return;
  try {
    const { envelope, session } = await PNCrypto.encryptWithPassphrase(n.text, pass);
    const r = await api('/api/note?name=' + encodeURIComponent(n.name), { method: 'PUT', body: envelope, headers: { 'x-base-mtime': String(n.base ?? 0) } });
    n.cipher = envelope; n.enc = session; n.base = r.mtime; keyring.set(n.name, session);
    renderList(); renderPane(); say('Encrypted. It stays unlocked until you lock it or go idle.');
  } catch (e) { say('Could not encrypt: ' + e.message); }
}
async function changePassphrase() {
  const n = cur && notes.get(cur); if (!n || !n.cipher) { say('Open an encrypted note first'); return; }
  if (!n.enc) { say('Unlock the note first'); return; }
  const pass = await askPass({ title: 'Change passphrase', ok: 'Change', confirm: true, message: 'Choose a new passphrase for this note.' });
  if (pass === null) return;
  try {
    const session = await PNCrypto.newSession(pass), body = await PNCrypto.encrypt(n.text, session);
    const r = await api('/api/note?name=' + encodeURIComponent(n.name), { method: 'PUT', body, headers: { 'x-base-mtime': String(n.base ?? 0) } });
    n.cipher = body; n.enc = session; n.base = r.mtime; keyring.set(n.name, session); say('Passphrase changed. Older copies (history, backups) still need the old one.');
  } catch (e) { say('Could not change it: ' + e.message); }
}
async function removeEncryption() {
  const n = cur && notes.get(cur); if (!n || !n.cipher) { say('This note is not encrypted'); return; }
  if (!n.enc) { say('Unlock the note first'); return; }
  if (!(await PNUI.askConfirm({ title: 'Remove encryption?', message: `“${n.name.split('/').pop()}” will be stored as plain text.`, ok: 'Remove encryption', danger: true }))) return;
  try {
    const r = await api('/api/note?name=' + encodeURIComponent(n.name), { method: 'PUT', body: n.text, headers: { 'x-base-mtime': String(n.base ?? 0) } });
    delete n.cipher; n.enc = null; n.base = r.mtime; keyring.delete(n.name); renderList(); renderPane(); say('Encryption removed');
  } catch (e) { say('Could not remove it: ' + e.message); }
}

// Unlocked notes lock themselves after a quiet spell, so walking away does not leave them open.
const IDLE_MIN = 10; let lastAct = Date.now();
for (const ev of ['keydown', 'pointerdown', 'wheel', 'touchstart']) document.addEventListener(ev, () => { lastAct = Date.now(); }, { capture: true, passive: true });
const idleCheck = () => { if (keyring.size && Date.now() - lastAct > IDLE_MIN * 60000) lockAll(); };
setInterval(idleCheck, 15000);

/* ---------- Backup and restore ---------- */
// A backup is one .zip of your notes, attachments, CSS snippets and version history. A restore only ever adds files.
async function downloadBackup() {
  const st = (t) => say(t);
  if (document.documentElement.classList.contains('ios')) { st('Backup is not built into the iPhone app: your notes are plain files in Files / iCloud Drive, which back up with your phone'); return; }
  await flush();
  if (window.webkit && webkit.messageHandlers && webkit.messageHandlers.mac) {      // the Mac app's window can't download links: the server writes the zip to your Downloads folder
    st('Backing up…');
    try { const r = await api('/api/backup/save', { method: 'POST' }); st(`Backup saved to ${r.path} (${r.files} files)`); } catch (e) { st('Backup failed: ' + e.message); }
    return;
  }
  const a = document.createElement('a'); a.href = '/api/backup'; a.download = ''; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove(); st('Preparing your backup… your browser will ask where to save it');
}
function openRestore() {
  const d = PNUI.openDialog({ id: 'bakdlg', width: '540px', title: 'Restore from a backup', canClose: () => !busy, body: `
<p>Choose a Plainnote backup (<code>.zip</code>). Restoring only <b>adds</b> files: anything you already have is left exactly as it is. A note that differs from the backup's version is kept as a separate “(restored …)” copy next to it.</p>
<div class="bkrow"><button id="bkf" class="pri">Choose a backup…</button></div><input id="bkfi" type="file" accept=".zip,application/zip" hidden>
<div id="bksum" aria-live="polite"></div><div class="bkrow" id="bkgo" hidden><button id="bkgo2" class="pri">Restore</button><span id="bkst" role="status"></span></div>` });
  const box = d.box, close = () => d.close(); box.querySelector('.dlg-x').id = 'bkx';
  let file = null, busy = false;
  const sum = (h) => { $('#bksum').innerHTML = h; };
  const plural = (n, w) => `<b>${n}</b> ${w}${n === 1 ? '' : 's'}`;
  const post = (mode) => api('/api/backup/restore?mode=' + mode, { method: 'POST', body: file });
  $('#bkf').onclick = () => $('#bkfi').click();
  $('#bkfi').onchange = async (e) => {
    file = e.target.files[0]; if (!file) return;
    sum('Checking the backup…'); $('#bkgo').hidden = true;
    try {
      const r = await post('dry');
      sum(`This backup holds ${plural(r.files, 'file')}. Restoring would add ${plural(r.added, 'new file')}, find ${r.same} already identical${r.copies ? `, and keep ${plural(r.copies, 'differing file')} as separate copies` : ''}${r.skipped ? `. ${r.skipped} entr${r.skipped === 1 ? 'y' : 'ies'} will be skipped (not note data)` : ''}.`);
      $('#bkgo').hidden = false; $('#bkgo2').disabled = !r.added && !r.copies;
      if (!r.added && !r.copies) sum($('#bksum').innerHTML + '<p>Everything in this backup is already in your notes.</p>');
    } catch (err) { sum(`<span class="bad">Could not read that backup: ${esc(err.message)}</span>`); }
  };
  $('#bkgo2').onclick = async () => {
    if (busy || !file) return; busy = true; $('#bkgo2').disabled = true; $('#bkst').textContent = 'Restoring…';
    try {
      const r = await post('apply'); await load(); renderList(); busy = false;
      sum(`<b>Restored.</b> Added ${plural(r.added, 'file')}${r.copies ? `, kept ${plural(r.copies, 'differing file')} as separate copies` : ''}.` + (r.errors.length ? `<ul class="bkw">${r.errors.slice(0, 6).map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="bad">${r.errors.length} file${r.errors.length === 1 ? '' : 's'} could not be restored (damaged in the backup); the rest were.</p>` : ''));
      $('#bkgo').hidden = true; file = null;
    } catch (err) { busy = false; $('#bkgo2').disabled = false; $('#bkst').textContent = 'Stopped: ' + err.message; await load().catch(() => {}); renderList(); }
  };
  $('#bkf').focus();
}


/* ---------- accessibility layer ----------
   Roles, names and keyboard handling for the parts of the UI that are built as plain <div>s and handled by click delegation: the note list, tag chips,
   tabs, the palette, and the autocomplete. Applied as the lists are (re)rendered, so every render path is covered without touching each template. */
(function () {
  const name = (sel, text) => { const e = $(sel); if (e && !e.getAttribute('aria-label')) e.setAttribute('aria-label', text); };
  name('#q', 'Search notes'); name('#title', 'Note title'); name('#menu', 'Show the notes list'); name('#theme', 'Theme: automatic, light or dark'); name('#swq', 'Search notes or type a command');
  name('#frq', 'Find in this note'); name('#frr', 'Replace with'); name('#frp', 'Previous match'); name('#frn', 'Next match'); name('#frs', 'Replace this match'); name('#fra', 'Replace all matches'); name('#frx', 'Close find');
  name('#gfq', 'Find in all notes'); name('#gfr', 'Replace with'); name('#gfa', 'Apply the replacement to the ticked notes'); name('#gfx', 'Close'); name('#stx', 'Close settings');
  name('#auto', 'Sync automatically every 2 minutes'); name('#sync', 'Sync notes'); name('#trash', 'Trash'); name('#ss', 'Sync status');
  const frc = $('#frc'); if (frc) { frc.setAttribute('role', 'status'); frc.setAttribute('aria-live', 'polite'); }
  const menu = $('#menu'); if (menu) menu.setAttribute('aria-expanded', 'false');

  // the note list: one tab stop (the open note), arrow keys / Home / End move, Enter or Space opens, Shift+F10 / Menu opens the context menu
  const list = $('#list'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Notes');
  const decorateList = () => {
    const items = [...list.querySelectorAll('.item')], hasOn = items.some((i) => i.classList.contains('on'));
    items.forEach((el, i) => { const on = el.classList.contains('on'); el.setAttribute('role', 'option'); el.setAttribute('aria-selected', String(on)); el.tabIndex = on || (!hasOn && i === 0) ? 0 : -1; });
  };
  new MutationObserver(decorateList).observe(list, { childList: true }); decorateList();
  list.addEventListener('keydown', (e) => {
    const it = e.target.closest && e.target.closest('.item'); if (!it || e.target !== it) return;
    const items = [...list.querySelectorAll('.item')], i = items.indexOf(it);
    const go = (el) => { if (el) { e.preventDefault(); items.forEach((x) => { x.tabIndex = -1; }); el.tabIndex = 0; el.focus(); } };
    if (e.key === 'ArrowDown') go(items[i + 1] || it); else if (e.key === 'ArrowUp') go(items[i - 1] || it);
    else if (e.key === 'Home') go(items[0]); else if (e.key === 'End') go(items[items.length - 1]);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); const folder = it.dataset.folder, isNote = !!it.dataset.note; it.click();
      if (folder !== undefined) setTimeout(() => list.querySelector(`[data-folder="${CSS.escape(folder)}"]`)?.focus(), 0);                 // the tree re-renders: keep the place
      else if (isNote) setTimeout(() => { const t = $('#ed') || $('#lp'); if (t) t.focus(); }, 60);                                          // opening a note moves you into it
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault(); const r = it.getBoundingClientRect(); it.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom - 4 }));
    }
  });

  // tag and saved-search chips behave like toggle buttons
  const tags = $('#tags');
  const decorateTags = () => {
    for (const c of tags.querySelectorAll('.chip')) { c.setAttribute('role', 'button'); c.tabIndex = 0; if (c.dataset.tag !== undefined) c.setAttribute('aria-pressed', String(c.classList.contains('on'))); }
    for (const x of tags.querySelectorAll('.x')) { x.setAttribute('role', 'button'); x.setAttribute('aria-label', 'Remove this saved search'); x.tabIndex = 0; }
  };
  new MutationObserver(decorateTags).observe(tags, { childList: true }); decorateTags();
  tags.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.chip,.x')) { e.preventDefault(); e.target.click(); } });

  // tabs: arrow keys move between them (and open the one you land on), Home / End jump
  $('#tabs').addEventListener('keydown', (e) => {
    const t = e.target.closest && e.target.closest('.tab'); if (!t) return;
    const all = [...document.querySelectorAll('#tabs .tab')], i = all.indexOf(t); let next = null;
    if (e.key === 'ArrowRight') next = all[(i + 1) % all.length]; else if (e.key === 'ArrowLeft') next = all[(i - 1 + all.length) % all.length];
    else if (e.key === 'Home') next = all[0]; else if (e.key === 'End') next = all[all.length - 1];
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); return; }
    if (next) {
      e.preventDefault(); const want = next.dataset.tab; next.click();
      const refocus = (tries) => { const on = document.querySelector('#tabs .tab.on'); if (on && on.dataset.tab === want) on.focus(); else if (tries > 0) setTimeout(() => refocus(tries - 1), 30); };   // switching re-renders the strip asynchronously
      refocus(20);
    }
  });

  // the palette is a combobox over a listbox: screen readers hear the highlighted row as you arrow through it
  const swq = $('#swq'), swl = $('#swl');
  swq.setAttribute('role', 'combobox'); swq.setAttribute('aria-controls', 'swl'); swq.setAttribute('aria-expanded', 'true'); swq.setAttribute('aria-autocomplete', 'list');
  swl.setAttribute('role', 'listbox'); swl.setAttribute('aria-label', 'Results');
  const decoratePalette = () => {
    const rows = [...swl.querySelectorAll('.item')]; let active = '';
    rows.forEach((el, i) => { el.id = 'swo' + i; el.setAttribute('role', 'option'); const on = el.classList.contains('on'); el.setAttribute('aria-selected', String(on)); if (on) active = el.id; });
    if (active) swq.setAttribute('aria-activedescendant', active); else swq.removeAttribute('aria-activedescendant');
  };
  new MutationObserver(decoratePalette).observe(swl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] }); decoratePalette();

  // the in-editor [[link]] / slash autocomplete
  const ac = $('#ac'); ac.setAttribute('role', 'listbox'); ac.setAttribute('aria-label', 'Suggestions');
  new MutationObserver(() => ac.querySelectorAll('.item').forEach((el, i) => { el.setAttribute('role', 'option'); el.setAttribute('aria-selected', String(el.classList.contains('on'))); })).observe(ac, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  // the notes drawer on phones: announce its state, and keep the page behind it unreachable while it is open
  const sync = () => {
    const open = document.body.classList.contains('side-open'), narrow = matchMedia('(max-width:700px)').matches;
    if (menu) menu.setAttribute('aria-expanded', String(open)); $('#main').inert = open && narrow;
  };
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] }); addEventListener('resize', sync); sync();
})();


/* ---------- keyboard shortcuts cheat-sheet (Ctrl/Cmd+/) ----------
   Generated from the same command list as the palette (so it never goes stale), your own custom shortcuts included, plus the editor's keys. */
const EDITOR_KEYS = [
  ['Bold / italic', 'Ctrl/Cmd+B · Ctrl/Cmd+I'], ['Strikethrough', 'Ctrl/Cmd+Shift+X'], ['Highlight', 'Ctrl/Cmd+Alt+M'], ['Inline code', 'Ctrl/Cmd+Alt+C'], ['Cycle the heading level', 'Ctrl/Cmd+Alt+H'],
  ['Tick or untick a task', 'Ctrl/Cmd+Enter'], ['Continue a list', 'Enter'], ['Indent / outdent a list item', 'Tab · Shift+Tab'], ['Link to a note', '[['], ['Insert block (heading, table, diagram…)', '/ at the start of a line'],
  ['Open a note in a new tab (switcher)', 'Ctrl/Cmd+Enter'],
];
function showShortcuts() {
  const rows = (list) => list.map(([name, keys]) => `<div class="sc"><span>${esc(name)}</span><span class="kb">${esc(keys)}</span></div>`).join('');
  const groups = CMD_GROUPS.map(([g, ids]) => [g, ids.map((id) => COMMANDS.find((c) => c.id === id)).filter((c) => c && cmdHint(c)).map((c) => [c.name, cmdHint(c)])]).filter((x) => x[1].length);
  PNUI.openDialog({ id: 'shortcuts', title: 'Keyboard shortcuts', width: '560px', className: 'dlg-sc',
    body: `<p class="dlg-msg">Press <span class="kb">${esc(hintLabel('Ctrl/Cmd+Shift+P'))}</span> for every command. You can set your own shortcuts in Settings.</p>`
      + `<h4>Writing</h4>${rows(EDITOR_KEYS.map(([n, k]) => [n, k.split(' · ').map(hintLabel).join(' · ')]))}`
      + groups.map(([g, list]) => `<h4>${esc(g)}</h4>${rows(list)}`).join(''),
    actions: [{ label: 'Close', primary: true, onClick: (c) => c(null) }] });
}


/* ---------- reading view: tasks you can tick, links to sections, copy buttons, footnote jumps ---------- */
document.addEventListener('click', (e) => {
  const cb = e.target.closest && e.target.closest('#pv input[type=checkbox][data-line]');
  if (cb) {                                                             // tick a task right in the reading view: the line in the note is rewritten and saved
    e.preventDefault();
    const n = notes.get(cur); if (!n || isLocked(n)) return;
    const L = n.text.split('\n'), line = +cb.dataset.line, m = /\[( |x|X)\]/.exec(L[line] || ''); if (!m) return;
    L[line] = L[line].replace(/\[( |x|X)\]/, m[1] === ' ' ? '[x]' : '[ ]'); setNoteText(L.join('\n')); return;
  }
  const fn = e.target.closest && e.target.closest('#pv a[href^="#fn"]');
  if (fn) {                                                             // footnotes: scroll to them without touching the address (it holds the open note's name)
    e.preventDefault(); const t = document.getElementById(decodeURIComponent(fn.getAttribute('href').slice(1)));
    if (t) { t.scrollIntoView({ block: 'center' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1200); }
    return;
  }
  const hl = e.target.closest && e.target.closest('#pv .hlink'), cp = e.target.closest && e.target.closest('#pv .cpy');
  const copy = async (text, done) => { try { await navigator.clipboard.writeText(text); PNUI.toast(done, { ms: 2200 }); } catch (err) { say('Could not copy: ' + err.message); } };
  if (hl) { const h = hl.closest('[data-h]'); if (h && cur) copy(`[[${cur}#${h.dataset.h}]]`, 'Copied a link to this section'); }
  else if (cp) { const code = cp.closest('pre').querySelector('code') || cp.closest('pre'); copy(code.textContent.replace(/\n$/, ''), 'Copied the code'); }
});
// buttons added to rendered notes by the app (not by the renderer), so exports and published pages stay clean
(function () {
  const decorate = () => {
    for (const h of document.querySelectorAll('#pv [data-h]:not([data-hl])')) {
      h.dataset.hl = '1'; const b = document.createElement('button'); b.type = 'button'; b.className = 'hlink'; b.textContent = '#';
      b.setAttribute('aria-label', 'Copy a link to this section'); b.title = 'Copy a link to this section'; h.appendChild(b);
    }
    for (const pre of document.querySelectorAll('#pv pre:not([data-cp])')) {
      pre.dataset.cp = '1'; const b = document.createElement('button'); b.type = 'button'; b.className = 'cpy'; b.textContent = 'Copy'; b.setAttribute('aria-label', 'Copy the code'); pre.appendChild(b);
    }
  };
  new MutationObserver(decorate).observe($('#pane'), { childList: true, subtree: true }); decorate();
})();

$('#ss').addEventListener('click', () => $('#sync').click());

'use strict';

// Reusable clone of the native Firefox bookmarks sidebar, with three things the
// native panel never got: search that also matches folder names (not just
// bookmarks), optional "select the current page" tracking, and a collapse/expand-
// all toggle. Self-contained: createBookmarksPanel({...elements}) renders into the
// elements it's handed, so a future full-tab page can reuse it by passing its own.

function createBookmarksPanel(opts) {
  const treeEl = opts.treeEl; // container the tree is rendered into
  const searchEl = opts.searchEl; // <input> search box
  const collapseBtn = opts.collapseBtn; // collapse/expand-all toggle <button>
  const trackChk = opts.trackChk; // "select current page" <input type=checkbox>

  const EXPANDED_KEY = 'bmExpandedFolders';
  const TRACK_KEY = 'bmTrackCurrent';

  const expanded = new Set(); // ids of folders currently expanded
  const byId = new Map(); // node id -> { node, li, isFolder, childUl?, toggle? }
  const links = []; // { node, li, a, url } for every bookmark
  let rootNodes = [];
  let searching = false;

  function normalizeUrl(u) {
    if (!u) return '';
    return u.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  }

  function saveExpanded() {
    browser.storage.local.set({ [EXPANDED_KEY]: [...expanded] });
  }

  // --- rendering -----------------------------------------------------------

  function makeFolder(node, depth) {
    const li = document.createElement('li');
    li.className = 'bm-folder';

    const row = document.createElement('div');
    row.className = 'bm-row';

    const toggle = document.createElement('span');
    toggle.className = 'bm-toggle';

    const label = document.createElement('span');
    label.className = 'bm-flabel';
    label.textContent = node.title || '(untitled)';

    row.appendChild(toggle);
    row.appendChild(label);
    li.appendChild(row);

    const childUl = document.createElement('ul');
    childUl.className = 'bm-children';
    renderInto(node.children || [], childUl, depth + 1);
    li.appendChild(childUl);

    const entry = { node, li, isFolder: true, childUl, toggle };
    byId.set(node.id, entry);

    row.addEventListener('click', () => setFolderExpanded(node.id, !expanded.has(node.id), true));
    applyFolderState(entry);
    return li;
  }

  function makeBookmark(node) {
    const li = document.createElement('li');
    li.className = 'bm-bookmark';

    const a = document.createElement('a');
    a.className = 'bm-link';
    a.href = node.url;
    a.textContent = node.title || node.url;
    a.title = node.url;

    const open = (newTab) => (newTab ? browser.tabs.create({ url: node.url })
                                     : browser.tabs.update({ url: node.url }));
    a.addEventListener('click', (e) => {
      e.preventDefault();
      open(e.ctrlKey || e.metaKey || e.button === 1);
    });
    a.addEventListener('auxclick', (e) => {
      if (e.button === 1) { e.preventDefault(); open(true); }
    });

    li.appendChild(a);
    byId.set(node.id, { node, li, isFolder: false });
    links.push({ node, li, a, url: node.url });
    return li;
  }

  function renderInto(nodes, container, depth) {
    for (const node of nodes) {
      if (node.type === 'separator') continue;
      if (node.url) container.appendChild(makeBookmark(node));
      else if (node.children) container.appendChild(makeFolder(node, depth));
    }
  }

  // --- expand / collapse ---------------------------------------------------

  function applyFolderState(entry) {
    const open = expanded.has(entry.node.id);
    entry.childUl.classList.toggle('bm-collapsed', !open);
    entry.toggle.textContent = open ? '▼' : '▶';
  }

  function setFolderExpanded(id, open, persist) {
    const entry = byId.get(id);
    if (!entry || !entry.isFolder) return;
    if (open) expanded.add(id); else expanded.delete(id);
    applyFolderState(entry);
    if (persist) saveExpanded();
  }

  function setAll(open) {
    for (const [id, entry] of byId) {
      if (!entry.isFolder) continue;
      if (open) expanded.add(id); else expanded.delete(id);
      applyFolderState(entry);
    }
    saveExpanded();
  }

  // --- folder-aware search -------------------------------------------------

  function matches(node, q) {
    const t = (node.title || '').toLowerCase();
    const u = (node.url || '').toLowerCase();
    return t.includes(q) || u.includes(q);
  }

  // Returns whether `node` (or anything under it) is visible for query `q`.
  // A folder self-match reveals all its descendants (ancestorMatch); matching
  // folders and folders with any visible child are expanded so hits are shown.
  function filterNode(node, q, ancestorMatch) {
    const entry = byId.get(node.id);
    if (node.url) {
      const visible = ancestorMatch || matches(node, q);
      if (entry) entry.li.classList.toggle('bm-hidden', !visible);
      return visible;
    }
    const selfMatch = matches(node, q);
    let anyChild = false;
    for (const child of node.children || []) {
      if (child.type === 'separator') continue;
      if (filterNode(child, q, ancestorMatch || selfMatch)) anyChild = true;
    }
    const visible = selfMatch || anyChild;
    if (entry) {
      entry.li.classList.toggle('bm-hidden', !visible);
      // During search force every visible folder open; restore saved state on clear.
      entry.childUl.classList.toggle('bm-collapsed', !visible);
      entry.toggle.textContent = visible ? '▼' : '▶';
    }
    return visible;
  }

  function applyFilter() {
    const q = searchEl.value.trim().toLowerCase();
    if (!q) {
      if (!searching) return;
      searching = false;
      for (const [, entry] of byId) {
        entry.li.classList.remove('bm-hidden');
        if (entry.isFolder) applyFolderState(entry);
      }
      return;
    }
    searching = true;
    for (const node of rootNodes) {
      if (node.type === 'separator') continue;
      filterNode(node, q, false);
    }
  }

  // --- current-page tracking ----------------------------------------------

  function revealAncestors(node) {
    let pid = node.parentId;
    while (pid) {
      const entry = byId.get(pid);
      if (!entry) break;
      if (!expanded.has(pid)) setFolderExpanded(pid, true, false);
      pid = entry.node.parentId;
    }
    saveExpanded();
  }

  function highlightCurrent(url) {
    let first = null;
    const target = normalizeUrl(url);
    for (const link of links) {
      const hit = trackChk.checked && target && normalizeUrl(link.url) === target;
      link.a.classList.toggle('bm-current', hit);
      if (hit && !first) first = link;
    }
    if (first && !searching) {
      revealAncestors(first.node);
      first.a.scrollIntoView({ block: 'nearest' });
    }
  }

  async function refreshCurrentTab() {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      highlightCurrent(tabs[0] && tabs[0].url);
    } catch (e) { /* ignore */ }
  }

  let tabTimer = null;
  function debouncedRefresh() {
    clearTimeout(tabTimer);
    tabTimer = setTimeout(refreshCurrentTab, 150);
  }

  // --- (re)build ----------------------------------------------------------

  async function render() {
    const tree = await browser.bookmarks.getTree();
    rootNodes = (tree[0] && tree[0].children) || [];
    byId.clear();
    links.length = 0;
    const ul = document.createElement('ul');
    ul.className = 'bm-root';
    renderInto(rootNodes, ul, 0);
    treeEl.replaceChildren(ul);
    applyFilter(); // re-apply active search, if any
    refreshCurrentTab();
  }

  let bmTimer = null;
  function onBookmarksChanged() {
    clearTimeout(bmTimer);
    bmTimer = setTimeout(render, 200);
  }
  for (const ev of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered']) {
    if (browser.bookmarks[ev]) browser.bookmarks[ev].addListener(onBookmarksChanged);
  }

  // --- wiring --------------------------------------------------------------

  searchEl.addEventListener('input', applyFilter);
  collapseBtn.addEventListener('click', () => setAll(expanded.size === 0));
  trackChk.addEventListener('change', () => {
    browser.storage.local.set({ [TRACK_KEY]: trackChk.checked });
    refreshCurrentTab();
  });
  browser.tabs.onActivated.addListener(debouncedRefresh);
  browser.tabs.onUpdated.addListener((_id, info) => {
    if (info.status === 'complete' || info.url) debouncedRefresh();
  });

  async function init() {
    const stored = await browser.storage.local.get([EXPANDED_KEY, TRACK_KEY]);
    trackChk.checked = stored[TRACK_KEY] !== false; // default on

    if (Array.isArray(stored[EXPANDED_KEY])) {
      for (const id of stored[EXPANDED_KEY]) expanded.add(id);
    } else {
      const tree = await browser.bookmarks.getTree();
      for (const node of (tree[0] && tree[0].children) || []) {
        if (!node.url) expanded.add(node.id); // roots open by default
      }
    }

    await render();
  }

  init();
}

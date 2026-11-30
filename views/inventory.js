"use strict";
/*
 * InventoryView: every container that holds goods, with a search. Exposes window.InventoryView.
 * Needs lib/sheet.js (Sheet.containers) and views/sheet.js (the slot tooltip).
 *
 *   InventoryView.show(atlasData)   build the page from the open save and switch to it
 *
 * One framed section per group (exosuit, starships, freighter, storage, exocraft), each container drawn as its
 * slot grid like the character sheet. The search box hides containers without a match, dims the other slots and
 * sums up what it found.
 * "/" focuses the search, Escape clears it.
 */
(function () {
  const nf = new Intl.NumberFormat("en-GB");
  const nf1 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const big = v => (v >= 1e6 ? nf1.format(v / 1e6) + "m" : v >= 1e4 ? nf1.format(v / 1e3) + "k" : nf.format(Math.round(v)));
  const KIND = { s: "Substance", p: "Product", t: "Technology", u: "Upgrade module", b: "Corvette part" };

  let root = null, tips = [], items = [], query = "";

  function iconLabel(it) {
    const d = it.data || {};
    if (d.y) return d.y;
    const w = String(it.name || "").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
    return (w.length > 1 ? w.slice(0, 3).map(x => x[0]).join("") : (w[0] || "?").slice(0, 2)).toUpperCase();
  }
  const icon = it => `<i class="ico ico--${(it.data && it.data.k) || "x"}" data-ab="${esc(iconLabel(it))}">` +
    (it.data && it.data.i != null ? `<canvas width="${SheetData.icons.cell}" height="${SheetData.icons.cell}" data-icon="${it.data.i}"></canvas>` : "") + `</i>`;
  const itemKey = it => it.id || it.name;
  // Technology and upgrade modules have no stack; count them by slot.
  const count = it => (it.type === "Technology" ? 1 : it.amount || 0);

  // ---- Items: one row per kind of item, over all containers ------------------------------------------------------

  function collect(list) {
    const by = new Map();
    for (const c of list) for (const gr of c.grids) for (const cell of gr.cells) {
      const it = cell.valid && cell.item;
      if (!it) continue;
      const k = itemKey(it);
      let row = by.get(k);
      if (!row) by.set(k, row = { key: k, name: it.name, id: it.id || "", sym: (it.data && it.data.y) || "", item: it,
                                  kind: (it.data && (it.data.t || KIND[it.data.k])) || it.type || "", total: 0, where: new Map() });
      row.total += count(it);
      row.where.set(c.id, { name: c.name, n: (row.where.get(c.id) || { n: 0 }).n + count(it) });
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  // Name, id or chemical symbol; every word of the query must match.
  function matches(row, q) {
    if (!q) return true;
    const hay = `${row.name} ${row.id}`.toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w) || row.sym.toLowerCase() === w);
  }


  // ---- Containers ------------------------------------------------------------------------------------------------

  function grid(gr) {
    const cells = gr.cells.map(c => {
      if (!c.valid) return `<span class="slot slot--void" aria-hidden="true"></span>`;
      const it = c.item;
      if (!it) return `<span class="slot slot--empty"></span>`;
      tips.push(Object.assign({ sc: c.sc }, it));
      const amt = it.type !== "Technology" && it.amount > 1 ? `<b>${big(it.amount)}</b>` : "";
      return `<span class="slot${it.damaged ? " slot--damaged" : ""}" tabindex="0" data-tip="${tips.length - 1}" data-key="${esc(itemKey(it))}" aria-label="${esc(it.name)}${amt ? ", " + nf.format(it.amount) : ""}">${icon(it)}${amt}</span>`;
    }).join("");
    return `<div class="inv"><div class="inv__label">${esc(gr.label)} <span>${gr.used}/${gr.total}</span></div>
      <div class="inv__grid" style="--w:${gr.w}">${cells}</div></div>`;
  }

  function container(c) {
    const used = c.grids.reduce((n, g) => n + g.used, 0), total = c.grids.reduce((n, g) => n + g.total, 0);
    return `<article class="gear invv__box" id="inv-${esc(c.id)}" data-box="${esc(c.id)}">
      <h4>${esc(c.name)} <small>${[c.note, `${used}/${total} slots`].filter(Boolean).map(esc).join(" · ")}</small></h4>
      <div class="invs">${c.grids.map(grid).join("")}</div></article>`;
  }

  // Empty storage containers in one line ("Storage Container 1–9"), so the page isn't a wall of empty grids.
  function emptyLine(list) {
    if (!list.length) return "";
    const nums = list.map(c => +(/^chest(\d+)$/.exec(c.id) || [])[1]);
    const plain = nums.every(n => !isNaN(n)) && list.every(c => !c.note);
    let text;
    if (plain) {
      const runs = [];
      for (const n of nums) { const r = runs[runs.length - 1]; if (r && r[1] === n - 1) r[1] = n; else runs.push([n, n]); }
      text = `Storage Container${nums.length > 1 ? "s" : ""} ${runs.map(([a, b]) => a === b ? a : `${a}–${b}`).join(", ")}`;
    } else text = list.map(c => c.name).join(", ");
    return `<p class="invv__empty dim">Empty: ${esc(text)}.</p>`;
  }

  const section = (id, title, body, aside = "") =>
    `<section class="sec" data-group="${esc(id)}" aria-labelledby="iv-${id}"><header class="sec__head"><h3 id="iv-${id}">${esc(title)}</h3>${aside ? `<span>${aside}</span>` : ""}</header>
      <div class="sec__body">${body}</div></section>`;

  function render(list, data) {
    const groups = [];
    for (const c of list) {
      let gr = groups.find(g => g.name === c.group);
      if (!gr) groups.push(gr = { name: c.group, list: [] });
      gr.list.push(c);
    }
    return `<div class="sheet__inner">
      <header class="top">
        <p class="top__eyebrow">${esc(data.save.name || "Traveller")} · ${esc(data.galaxy.name)}</p>
        <h2 class="top__name">Inventory</h2>
      </header>
      <div class="invv__bar" role="search">
        <input type="search" id="invv-q" class="invv__q" placeholder="Find an item, e.g. Cobalt" autocomplete="off" spellcheck="false"
          aria-label="Find an item" value="${esc(query)}">
        <p class="invv__sum" id="invv-sum" aria-live="polite"></p>
      </div>
      ${groups.map(g => {
        const full = g.list.filter(c => c.grids.some(x => x.used)), empty = g.list.filter(c => !c.grids.some(x => x.used));
        const keep = g.name === "Storage" ? full : g.list;   // an empty exosuit, ship or freighter still gets its grid
        return section(g.name.toLowerCase(), g.name, keep.map(container).join("") + (g.name === "Storage" ? emptyLine(empty) : ""),
          `${g.list.length} container${g.list.length === 1 ? "" : "s"}`);
      }).join("")}
      <p class="fine sheet__src">From ${esc(data.save.file || data.save.name || "the save")}${data.save.modified ? `, saved ${new Date(data.save.modified).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : ""}.
        ${items.length} kinds of item in ${list.length} containers. Technology installed in ships, tools and the exosuit is on the character sheet. Exocraft and special containers are listed only when they hold something.</p>
    </div>`;
  }

  // ---- Search ----------------------------------------------------------------------------------------------------

  function apply() {
    const q = query.trim().toLowerCase();
    const hit = new Set(items.filter(r => matches(r, q)).map(r => r.key));
    for (const s of root.querySelectorAll(".slot[data-key]")) s.classList.toggle("slot--dim", !!q && !hit.has(s.dataset.key));
    for (const b of root.querySelectorAll("[data-box]")) b.hidden = !!q && !b.querySelector(".slot[data-key]:not(.slot--dim)");
    for (const sec of root.querySelectorAll("[data-group]")) {
      sec.hidden = !!q && !sec.querySelector("[data-box]:not([hidden])");
      const e = sec.querySelector(".invv__empty"); if (e) e.hidden = !!q;
    }
    const sum = root.querySelector("#invv-sum");
    if (!q) { sum.textContent = ""; return; }
    const rows = items.filter(r => hit.has(r.key));
    if (!rows.length) { sum.textContent = "Nothing by that name in any container."; return; }
    // One line per item (at most a handful): total, then where, most first.
    sum.innerHTML = rows.slice(0, 6).map(r => `<span><b>${esc(r.name)}</b> ${nf.format(r.total)}` +
      `<span class="dim"> · ${[...r.where.values()].sort((a, b) => b.n - a.n).map(w => `${esc(w.name)} ${nf.format(w.n)}`).join(", ")}</span></span>`).join("") +
      (rows.length > 6 ? `<span class="dim">and ${rows.length - 6} more kinds</span>` : "");
  }

  // ---- Tooltip (the character sheet's) ---------------------------------------------------------------------------

  let tipEl = null;
  function showTip(cell) {
    const t = tips[+cell.dataset.tip];
    if (!t || !window.SheetView) return;
    if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "tip"; tipEl.setAttribute("role", "tooltip"); document.body.append(tipEl); }
    tipEl.innerHTML = SheetView.tipHtml(t);
    tipEl.hidden = false;
    const r = cell.getBoundingClientRect(), tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    let x = r.right + 8, y = r.top;
    if (x + tw > innerWidth - 8) x = r.left - tw - 8;
    if (x < 8) x = Math.max(8, Math.min(innerWidth - tw - 8, r.left));
    if (y + th > innerHeight - 8) y = Math.max(8, innerHeight - th - 8);
    tipEl.style.left = x + "px"; tipEl.style.top = y + "px";
  }
  function hideTip() { if (tipEl) tipEl.hidden = true; }

  function mount() {
    root = document.createElement("section");
    root.className = "invv";
    root.setAttribute("aria-label", "Inventory");
    document.body.append(root);
    root.addEventListener("pointerover", e => { const c = e.target.closest("[data-tip]"); if (c) showTip(c); });
    root.addEventListener("pointerout", e => { if (e.target.closest("[data-tip]")) hideTip(); });
    root.addEventListener("focusin", e => { const c = e.target.closest("[data-tip]"); if (c) showTip(c); });
    root.addEventListener("focusout", hideTip);
    root.addEventListener("scroll", hideTip, { passive: true });
    root.addEventListener("input", e => { if (e.target.id === "invv-q") { query = e.target.value; apply(); } });
    addEventListener("keydown", e => {
      if (document.body.dataset.view !== "inventory" || e.ctrlKey || e.metaKey || e.altKey) return;
      const q = root.querySelector("#invv-q");
      if (e.key === "/" && document.activeElement !== q) { e.preventDefault(); q.focus(); q.select(); }
      else if (e.key === "Escape" && document.activeElement === q && q.value) { e.preventDefault(); q.value = query = ""; apply(); }
    });
  }

  function show(data) {
    if (!data || !data.player) return false;
    if (!root) mount();
    const list = Sheet.containers(data.player);
    tips = [];
    items = collect(list);
    root.innerHTML = render(list, data);
    apply();
    root.scrollTop = 0;
    document.body.dataset.view = "inventory";
    return true;
  }

  window.InventoryView = { show };
})();

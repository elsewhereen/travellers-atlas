"use strict";
/*
 * Sheet: the player's character sheet, computed from one save. Exposes window.Sheet. Needs lib/sheetdata.js.
 *
 *   Sheet.compute(player, common, atlasData) -> model (see the return value at the bottom of compute)
 *
 * Everything comes from the save and the game's own tables (SheetData, built by tools/mk_sheetdata.py):
 * ranks and their titles (leveledstatstable), the stat ranges each class can roll (inventorytable) and names.
 */
(function () {
  const D = window.SheetData;

  // A field by its real name, whether the save is obfuscated or not (some names have more than one key).
  function g(o, name) {
    if (o == null) return undefined;
    const k = D.keys[name];
    if (k) for (const x of Array.isArray(k) ? k : [k]) if (o[x] !== undefined) return o[x];
    return o[name];
  }
  const path = (o, ...names) => names.reduce((x, n) => g(x, n), o);
  const strip = id => String(id || "").replace(/^\^/, "");
  const first = o => (o && typeof o === "object" ? Object.values(o)[0] : o);
  const num = v => (typeof v === "string" ? Number(v) : v);

  // Item name; procedural upgrades ("UP_SNSUIT#19801") use their base id.
  function itemName(id) {
    const i = strip(id).split("#")[0];
    if (D.items[i]) return D.items[i].n;
    return /^[\x20-\x7e]+$/.test(i) ? i : "Upgrade module";
  }

  // One inventory as a grid: { label, w, h, cells: [{ x, y, valid, sc, broken, item }] } in row order.
  // item = { id, seed, name, amount, max, type, damaged, installing, data (SheetData.items entry or null) }.
  // Instance items (hashed ids in newer saves) have no readable id; they show as "Upgrade module".
  function grid(inv, label) {
    if (!inv) return null;
    const w = num(g(inv, "Width")) || 0, h = num(g(inv, "Height")) || 0;
    const key = (x, y) => x + "," + y;
    const valid = new Set((g(inv, "ValidSlotIndices") || []).map(i => key(num(g(i, "X")), num(g(i, "Y")))));
    if (!valid.size || !w || !h) return null;
    const sc = new Set(), broken = new Set();
    for (const s of g(inv, "SpecialSlots") || []) {
      const t = path(s, "Type", "InventorySpecialSlotType"), i = g(s, "Index"), k = key(num(g(i, "X")), num(g(i, "Y")));
      if (t === "TechBonus") sc.add(k); else if (t === "BlockedByBrokenTech") broken.add(k);
    }
    const items = new Map();
    let order = 0;
    for (const s of g(inv, "Slots") || []) {
      const i = g(s, "Index"), raw = strip(g(s, "Id"));
      const [base, seed] = raw.split("#");
      const readable = /^[\x20-\x7e]+$/.test(base);
      items.set(key(num(g(i, "X")), num(g(i, "Y"))), {
        id: readable ? base : null, seed: seed || null, name: itemName(raw),
        amount: num(g(s, "Amount")), max: num(g(s, "MaxAmount")), type: path(s, "Type", "InventoryType"),
        // DamageFactor only means broken for technology; on goods it is something else
        damaged: base.startsWith("SHIPSLOT_DMG") ||
                 (path(s, "Type", "InventoryType") === "Technology" && (num(g(s, "DamageFactor")) || 0) > 0),
        installing: g(s, "FullyInstalled") === false, data: readable ? D.items[base] || null : null,
        damage: num(g(s, "DamageFactor")) || 0, order: order++,   // the game sums in this order
      });
    }
    // Trim rows and columns with no valid slots at all
    let maxX = 0, maxY = 0;
    for (const k of valid) { const [x, y] = k.split(",").map(Number); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    const cells = [];
    for (let y = 0; y <= Math.min(maxY, h - 1); y++) for (let x = 0; x <= Math.min(maxX, w - 1); x++) {
      const k = key(x, y);
      cells.push({ x, y, valid: valid.has(k), sc: sc.has(k), broken: broken.has(k), item: items.get(k) || null });
    }
    return { label, w: Math.min(maxX, w - 1) + 1, h: Math.min(maxY, h - 1) + 1, cells,
             used: [...items.keys()].filter(k => valid.has(k)).length, total: valid.size };
  }

  const cls = inv => path(inv, "Class", "InventoryClass") || "?";
  const slots = inv => (g(inv, "ValidSlotIndices") || []).length;
  const special = (inv, type) => (g(inv, "SpecialSlots") || [])
    .filter(s => path(s, "Type", "InventorySpecialSlotType") === type).length;

  function tech(...invs) {
    const out = [];
    for (const inv of invs) for (const s of g(inv, "Slots") || []) {
      if (path(s, "Type", "InventoryType") !== "Technology") continue;
      const id = strip(g(s, "Id"));
      if (id.startsWith("SHIPSLOT_DMG")) continue;
      const n = itemName(id);
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  // Corvette tech (CV_INV2#99003 …) comes from the corvette's parts, and the game shows it with the part's name
  // and icon. The ship's PlayerShipBase (UserData = index in ShipOwnership) lists the parts, and each part names
  // its tech (BuildableShipTechID, "v" in SheetData). Several parts can install the same tech (all habs give
  // CV_INV2), so they are handed out in the order they were built.
  function corvetteParts(p, index) {
    const out = new Map();
    for (const b of g(p, "PersistentPlayerBases") || []) {
      if (path(b, "BaseType", "PersistentBaseTypes") !== "PlayerShipBase" || num(g(b, "UserData")) !== index) continue;
      for (const o of g(b, "Objects") || []) {
        const id = strip(g(o, "ObjectID")), d = D.items[id];
        if (d && d.v) out.set(d.v, [...(out.get(d.v) || []), id]);
      }
    }
    return out;
  }

  // A corvette's built size, estimated from its parts' grid positions: the span of the positions plus one 3 u cell
  // on each axis. The game measures the finished model instead (its bounds on the ship's scene node), which the
  // save does not hold. Kubam: estimate 9 x 9 x 15 against 8.3 x 7.0 x 19.1 in the game, 168 against 170 maneuver.
  function corvetteSize(p, index) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of g(p, "PersistentPlayerBases") || []) {
      if (path(b, "BaseType", "PersistentBaseTypes") !== "PlayerShipBase" || num(g(b, "UserData")) !== index) continue;
      for (const o of g(b, "Objects") || []) {
        const pos = g(o, "Position");
        if (!Array.isArray(pos)) continue;
        pos.slice(0, 3).forEach((v, k) => { lo[k] = Math.min(lo[k], +v); hi[k] = Math.max(hi[k], +v); });
      }
    }
    return lo[0] === Infinity ? null : hi.map((v, k) => v - lo[k] + 3);
  }

  // Dress the CV_ items of a grid as their parts; returns the tech names in grid order for the summary list.
  function dressCorvette(gr, parts) {
    if (!gr) return;
    const left = new Map([...parts].map(([k, v]) => [k, [...v]]));
    for (const c of gr.cells) {
      const it = c.item;
      if (!it || !(it.id || "").startsWith("CV_")) continue;
      const ids = left.get(it.id);
      const part = ids && (ids.length > 1 ? ids.shift() : ids[0]);
      if (!part) continue;
      const pd = D.items[part];
      it.name = pd.n;
      it.part = part;
      it.data = Object.assign({}, it.data || { k: "u" }, { n: pd.n, i: pd.i, t: pd.t });
    }
  }

  // Filename fragment -> [table type, name in the game, slot table prefix]
  const SHIP_TYPES = [["SENTINELSHIP", "Robot", "Interceptor", "Robot"], ["DROPSHIP", "Dropship", "Hauler", "Drp"],
    ["FIGHTER", "Fighter", "Fighter", "Fgt"], ["SCIENTIFIC", "Scientific", "Explorer", "Sci"],
    ["SHUTTLE", "Shuttle", "Shuttle", "Sh"], ["ROYAL", "Royal", "Exotic", "Roy"], ["S-CLASS", "Royal", "Exotic", "Roy"],
    ["BIOSHIP", "Alien", "Living Ship", "Alien"], ["SAILSHIP", "Sail", "Solar", "Sail"], ["CORVETTE", "Corvette", "Corvette", null],
    // Corvettes are BIGGS/BIGGS.SCENE.MBIN in the save. No slot range: general slots follow the modules, not a roll.
    ["BIGGS", "Corvette", "Corvette", null]];
  const STAT_LABEL = { SHIP_DAMAGE: "Damage", SHIP_SHIELD: "Shield", SHIP_HYPERDRIVE: "Hyperdrive",
    SHIP_AGILE: "Maneuverability", WEAPON_DAMAGE: "Damage", WEAPON_MINING: "Mining", WEAPON_SCAN: "Scanning",
    FREI_HYPERDRIVE: "Hyperdrive", FREI_FLEET: "Fleet coordination" };
  const CLASSES = ["C", "B", "A", "S"];

  function stats(kind, type, inv, c) {
    const table = (D.ranges[kind] || {})[type] || {};
    return (g(inv, "BaseStatValues") || []).map(v => {
      const id = strip(g(v, "BaseStatID"));
      if (!STAT_LABEL[id]) return null;
      const all = {};
      for (const k of CLASSES) all[k] = (table[k] || {})[id] || null;
      // The corvette table gives C-class damage and agility as 0-0, yet they are rolled. Upgrades keep each
      // stat's place in its range (C -> B -> A on two corvettes), and C damage/agility fit that only when read in
      // the Fighter C range, so that range is used for them (an inference from measurements).
      if (kind === "ship" && type === "Corvette" && c === "C" && all.C && all.C[1] === 0) {
        const f = ((D.ranges.ship.Fighter || {}).C || {})[id];
        if (f && f[1] > 0) return { id, label: STAT_LABEL[id], value: num(g(v, "Value")), range: f, all, borrowed: "Fighter C" };
      }
      return { id, label: STAT_LABEL[id], value: num(g(v, "Value")), range: all[c], all };
    }).filter(Boolean);
  }

  // The stat class (WeaponStatClass) is not in the save, and the model file does not settle it: MULTITOOL.SCENE
  // is used by pistols, rifles, experimental, royal and alien tools, and the reward table gives e.g.
  // SWITCHMULTITOOL -> Rifle and GRUBCANNONMULTITOOL -> Alien. So pick the table the base stats fit best,
  // with the file name only breaking ties (Experimental and Royal share a table, Sentinel and Staff overlap).
  const WEAPON_LABEL = { Pistol: "Pistol", Rifle: "Rifle", Pristine: "Experimental", Royal: "Royal",
    Alien: "Alien", Robot: "Sentinel", Staff: "Staff", Atlas: "Atlantid", AtlasYellow: "Atlantid",
    AtlasBlue: "Atlantid" };
  const FILE_HINT = [["SENTINEL", "Robot"], ["ATLAS", "Atlas"], ["STAFF", "Staff"], ["GRUBCANNON", "Alien"],
    ["SWITCH", "Rifle"], ["ROYAL", "Royal"], ["ALIEN", "Alien"], ["PRISTINE", "Pristine"], ["RIFLE", "Rifle"]];
  // Tie order when the file gives no hint (the common tools first)
  const WEAPON_ORDER = ["Pistol", "Rifle", "Pristine", "Royal", "Alien", "Robot", "Staff", "Atlas"];

  function weaponType(fn, inv, c) {
    const hint = (FILE_HINT.find(h => fn.includes(h[0])) || [null, null])[1];
    const tables = Object.keys(D.ranges.weapon || {}).filter(t => WEAPON_LABEL[t]);
    const fit = t => stats("weapon", t, inv, c).filter(s => s.range && s.value >= s.range[0] - 0.01
                                                         && s.value <= s.range[1] + 0.01).length;
    const rank = t => (t === hint ? -2 : 0) + (WEAPON_ORDER.indexOf(t) + 1 || WEAPON_ORDER.length + 1) / 100;
    const best = tables.map(t => [t, fit(t)])
      .sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]))[0];
    const type = best ? best[0] : hint || "Pistol";
    let label = WEAPON_LABEL[type] || type;
    if (best && hint !== type && (type === "Pristine" || type === "Royal")
        && fit("Pristine") === fit("Royal")) label = "Experimental/Royal";
    return [type, label];
  }

  function slotRange(prefix) {
    if (!prefix) return null;
    const s = Object.entries(D.ranges.slots).filter(([k]) => k.startsWith(prefix));
    if (!s.length) return null;
    return { min: Math.min(...s.map(([, v]) => v.MinSlots)), max: Math.max(...s.map(([, v]) => v.MaxSlots)),
             tmin: Math.min(...s.map(([, v]) => v.MinTechSlots)), tmax: Math.max(...s.map(([, v]) => v.MaxTechSlots)) };
  }

  // A rank: the highest level whose threshold the value has reached. Rank 0 is the first level at or above 0;
  // the levels below it are the hostile ones.
  function level(stat, value) {
    const lv = (D.leveled.stats[stat] || {}).levels || [];
    value = value || 0;
    let idx = 0;
    lv.forEach((l, i) => { if (value >= l.min) idx = i; });
    const zero = Math.max(0, lv.findIndex(l => l.min >= 0));
    const cur = lv[idx], next = lv[idx + 1];
    return { value, title: cur ? cur.name : "", rank: idx - zero, ranks: lv.length - 1 - zero,
             min: cur ? cur.min : 0, next: next ? next.name : null, nextMin: next ? next.min : null,
             levels: lv.map(l => [l.name, l.min]) };
  }

  function compute(p, common, atlas) {
    const G = {};
    const groups = g(p, "Stats") || [];
    const glob = groups.find(x => strip(g(x, "GroupId")) === "GLOBAL_STATS") || groups[0];
    for (const s of g(glob, "Stats") || []) {
      const v = g(s, "Value");
      if (v && Object.keys(v).length) G[strip(g(s, "Id"))] = num(first(v));
    }
    const diff = g(p, "DifficultyState");
    const playTime = num(g(common, "TotalPlayTime")) || 0;

    // Systems from the atlas (it already knows names, regions and positions)
    const systems = atlas ? atlas.systems : [];
    const byKey = new Map(systems.map(s => [s.key, s]));
    const here = atlas && byKey.get(atlas.current);
    const visited = systems.filter(s => s.visited);
    const regions = new Set(visited.map(s => s.region.join(",")));
    const races = {};
    for (const s of visited) if (s.race) races[s.race] = (races[s.race] || 0) + 1;
    const systemAt = ua => {
      const ga = g(ua, "GalacticAddress");
      if (!ga || !atlas) return null;
      const key = `${g(ua, "RealityIndex") || 0}:${g(ga, "VoxelX")},${g(ga, "VoxelY")},${g(ga, "VoxelZ")}:${g(ga, "SolarSystemIndex")}`;
      return byKey.get(key) || null;
    };

    // ---- Ships
    const primary = num(g(p, "PrimaryShip"));
    const ships = [];
    (g(p, "ShipOwnership") || []).forEach((s, i) => {
      const fn = String(path(s, "Resource", "Filename") || "");
      if (!fn) return;
      const up = fn.toUpperCase().split("/").pop();
      const [type, label, pref] = (SHIP_TYPES.find(t => up.includes(t[0])) || [null, "Fighter", "Starship", "Fgt"]).slice(1);
      const inv = g(s, "Inventory"), techInv = g(s, "Inventory_TechOnly"), c = cls(inv);
      const techGrid = grid(techInv, "Technology");
      let techNames = tech(techInv, inv), size = null;
      if (type === "Corvette") {
        dressCorvette(techGrid, corvetteParts(p, i));
        size = corvetteSize(p, i);
        const named = new Map(techGrid ? techGrid.cells.filter(x => x.item && x.item.part).map(x => [x.item.id, x.item.name]) : []);
        techNames = [...new Set((g(techInv, "Slots") || []).concat(g(inv, "Slots") || [])
          .filter(x => path(x, "Type", "InventoryType") === "Technology")
          .map(x => { const id = strip(g(x, "Id")), b = id.split("#")[0]; return named.get(b) || itemName(id); }))];
      }
      ships.push({
        name: g(s, "Name") || "", type: label, table: type, class: c, active: i === primary,
        seed: (path(s, "Resource", "Seed") || [])[1], slots: slots(inv), techSlots: slots(techInv),
        supercharged: special(techInv, "TechBonus") + special(inv, "TechBonus"),
        stats: stats("ship", type, inv, c), slotRange: slotRange(pref),
        maxUp: (D.ranges.max_upgrade[type] || {}), tech: techNames,
        grids: [techGrid].filter(Boolean), size,
      });
      ships[ships.length - 1].shown = shownStats(ships[ships.length - 1]);
    });
    ships.sort((a, b) => b.active - a.active);

    // ---- Multi-tools
    const activeTool = num(g(p, "ActiveMultioolIndex"));
    const tools = [];
    (g(p, "Multitools") || []).forEach((m, i) => {
      const st = g(m, "Store");
      if (!slots(st)) return;
      const fn = String(path(m, "Resource", "Filename") || "").toUpperCase().split("/").pop();
      const c = cls(st);
      const [type, label] = weaponType(fn, st, c);
      tools.push({
        name: g(m, "Name") || "", type: label, table: type, class: c, active: i === activeTool,
        seed: (g(m, "Seed") || [])[1], slots: slots(st), supercharged: special(st, "TechBonus"),
        broken: special(st, "BlockedByBrokenTech"), stats: stats("weapon", type, st, c),
        slotRange: slotRange("Weapon"), tech: tech(st), grids: [grid(st, "Slots")].filter(Boolean),
      });
    });
    tools.sort((a, b) => b.active - a.active);

    // ---- Exosuit
    const inv = g(p, "Inventory"), invT = g(p, "Inventory_TechOnly"), invC = g(p, "Inventory_Cargo");
    const exosuit = { class: cls(inv), slots: slots(inv), techSlots: slots(invT), cargo: slots(invC),
                      supercharged: special(invT, "TechBonus"), tech: tech(invT, inv),
                      grids: [grid(invT, "Technology")].filter(Boolean) };

    // ---- Freighter and frigates
    let freighter = null;
    const cf = g(p, "CurrentFreighter");
    if (g(cf, "Filename")) {
      const fi = g(p, "FreighterInventory"), ft = g(p, "FreighterInventory_TechOnly"), c = cls(fi);
      const tp = (g(p, "TeleportEndpoints") || []).find(t => g(t, "TeleporterType") === "Freighter");
      const at = systemAt(g(p, "FreighterUniverseAddress"));
      freighter = {
        name: g(p, "PlayerFreighterName") || (tp && g(tp, "Name")) || "",
        type: /PIRATE/i.test(g(cf, "Filename")) ? "Pirate Dreadnought" : "Freighter", class: c,
        slots: slots(fi), techSlots: slots(ft), supercharged: special(ft, "TechBonus"),
        stats: stats("ship", "Freighter", fi, c), slotRange: slotRange("Freighter"),
        maxUp: D.ranges.max_upgrade.Freighter || {}, seed: (g(cf, "Seed") || [])[1],
        location: at ? at.name : null, tech: tech(ft, fi),
        grids: [grid(ft, "Technology")].filter(Boolean),
      };
    }
    const FSTATS = ["Combat", "Exploration", "Mining", "Diplomacy"];
    const RACE = { Traders: "Gek", Warriors: "Vy'keen", Explorers: "Korvax" };
    const frigates = (g(p, "FleetFrigates") || []).map(f => {
      const st = g(f, "Stats") || [];
      const ok = num(g(f, "TotalNumberOfSuccessfulEvents")) || 0, fail = num(g(f, "TotalNumberOfFailedEvents")) || 0;
      return {
        name: g(f, "CustomName") || "", role: path(f, "FrigateClass", "FrigateClass"),
        class: path(f, "InventoryClass", "InventoryClass"),
        race: RACE[path(f, "Race", "AlienRace")] || path(f, "Race", "AlienRace"),
        expeditions: num(g(f, "TotalNumberOfExpeditions")) || 0, ok, fail,
        successRate: ok + fail ? ok / (ok + fail) : null, damaged: num(g(f, "NumberOfTimesDamaged")) || 0,
        stats: Object.fromEntries(FSTATS.map((n, i) => [n, st[i] || 0])),
        traits: (g(f, "TraitIDs") || []).map(strip).filter(Boolean).map(t => D.traits[t] || t),
      };
    });

    // ---- Settlements the player owns
    const uid = g((g(common, "UsedDiscoveryOwnersV2") || [])[0], "UID");
    const hist = new Map((g(p, "SettlementHistory") || []).map(h => [String(g(h, "SeedValue")), h]));
    const settlements = (g(p, "SettlementStatesV2") || [])
      .filter(s => uid && g(g(s, "Owner"), "UID") === uid)
      .map(s => {
        const h = hist.get(String(g(s, "SeedValue"))) || {};
        const claimed = num(g(h, "PlayerClaimedTime"));
        return {
          name: g(s, "Name"), claimed: claimed ? new Date(claimed * 1000) : null,
          judgements: num(g(h, "JudgementsSettled")) || 0, initialPop: num(g(h, "InitialPopulation")) || 0,
          sentinelAttacks: num(g(h, "SentinelAttackCount")) || 0,
          perks: (g(s, "Perks") || []).map(strip).filter(k => !k.startsWith("PROC_")).map(k => D.perks[k] || k),
        };
      });

    // ---- Ranks
    const jm = G.JM || 0, ms = D.leveled.journey;
    let mi = 0;
    ms.forEach((m, i) => { if (jm >= m.points) mi = i; });
    const journey = { points: jm, title: ms[mi].title, index: mi, of: ms.length - 1,
                      from: ms[mi].points, next: ms[mi + 1] || null };

    const FACTIONS = [
      ["Gek", "Races", "TRA_STANDING", "TWORDS_LEARNT", "TSEEN_SYSTEMS", "TDONE_MISSIONS"],
      ["Korvax", "Races", "EXP_STANDING", "EWORDS_LEARNT", "ESEEN_SYSTEMS", "EDONE_MISSIONS"],
      ["Vy'keen", "Races", "WAR_STANDING", "WWORDS_LEARNT", "WSEEN_SYSTEMS", "WDONE_MISSIONS"],
      ["Autophage", "Races", "BUI_STANDING", "BWORDS_LEARNT", null, "BDONE_MISSIONS"],
      ["Merchants Guild", "Guilds", "TGUILD_STAND", null, null, "TGDONE_MISSIONS"],
      ["Mercenaries Guild", "Guilds", "WGUILD_STAND", null, null, "WGDONE_MISSIONS"],
      ["Explorers Guild", "Guilds", "EGUILD_STAND", null, null, "EGDONE_MISSIONS"],
      ["Outlaws", "Guilds", "PIRATE_STAND", null, null, "PIRATE_MISSIONS"],
    ];
    const factions = FACTIONS.map(([name, group, st, words, seen, miss]) => Object.assign(level(st, G[st]), {
      name, group, words: words ? G[words] || 0 : null, seen: seen ? G[seen] || 0 : null, missions: G[miss] || 0,
    }));

    // Six abilities, each one of the game's own ranked stats.
    const ABILITIES = [
      ["Combat", "ENEMIES_KILLED", "Ships destroyed"],
      ["Navigation", "DIST_WARP", "Warps"],
      ["Survival", "LONGEST_LIFE_EX", "Seconds survived in extreme hazard"],
      ["Xenology", "DISC_ALL_CREATU", "Planets with all fauna catalogued"],
      ["Lore", "WORDS_LEARNT", "Words learnt"],
      ["Diplomacy", "ALIENS_MET", "Aliens met"],
    ];
    const abilities = ABILITIES.map(([name, st, what]) =>
      Object.assign(level(st, G[st]), { name, what, statTitle: (D.leveled.stats[st] || {}).title }));

    const TITLE_LABELS = { PIRATES_KILLED: "Pirates destroyed", BOUNTIES: "Bounties claimed", DISC_FLORA: "Flora discovered", RARE_SCANNED: "Rare scans",
      NANITES_EVER: "Nanites earned", SMUGGLE_VALUE: "Contraband sold", DRONE_SHARDS: "Sentinel shards",
      HEAD_REPAIRS: "Sentinel heads repaired", PROC_PRODS: "Salvaged artefacts", FPODS_BROKEN: "Freighter pods cracked" };
    const titles = ["DIST_WALKED", "MONEY", "SENTINEL_KILLS", "PIRATES_KILLED", "BOUNTIES", "DISC_FLORA", "RARE_SCANNED",
                    "NANITES_EVER", "SMUGGLE_VALUE", "DRONE_SHARDS", "HEAD_REPAIRS", "PROC_PRODS", "FPODS_BROKEN"]
      .map(st => Object.assign(level(st, st === "MONEY" && G.MONEY_EVER != null ? G.MONEY_EVER : G[st]), { id: st, label: TITLE_LABELS[st] || (D.leveled.stats[st] || {}).title || st }))
      .filter(t => t.levels.length);

    const v = k => G[k] || 0;
    const log = [
      ["Travel", [["Systems visited", visited.length], ["Regions", regions.size], ["Warps", v("DIST_WARP")],
                  ["Planets landed on", v("VISIT_PLANETS")], ["Flown", v("DIST_FLY") / 1000, "k u"],
                  ["Walked", v("DIST_WALKED") / 1000, "k u"], ["Times in space", v("TIMES_IN_SPACE")]]],
      ["Discovery", [["Planets", v("DISC_PLANETS")], ["Creatures", v("DISC_CREATURES")], ["Flora", v("DISC_FLORA")],
                     ["Minerals", v("DISC_MINERALS")], ["Waypoints", v("DISC_WAYPOINTS")], ["Words learnt", v("WORDS_LEARNT")]]],
      ["Combat", [["Ships destroyed", v("ENEMIES_KILLED")], ["Pirates", v("PIRATES_KILLED")],
                  ["Sentinels", v("SENTINEL_KILLS")], ["Sentinel drones", v("DRONES_KILLED")],
                  ["Space battles", v("SPACE_BATTLES")], ["Freighter battles won", v("PIR_FREI_WINS")],
                  ["Dissonance resonators", v("CORRUPT_PILLAR")], ["Shots fired", v("AMMO_FIRED")]]],
      ["Trade", [["Units earned", v("MONEY_EVER"), "u"], ["Biggest sale", v("BIG_SELLER"), "u"],
                 ["Nanites earned", v("NANITES_EVER")], ["Ships bought", v("SHIPS_BOUGHT")],
                 ["Sentinel ships claimed", v("SENT_SHIP_CLAIM")], ["Frigate expeditions", v("EXPEDITIONS")],
                 ["Items teleported", v("ITEMS_TELEPRT")]]],
      ["Survival", [["Longest life", v("LONGEST_LIFE") / 3600, "h"], ["Longest in extreme hazard", v("LONGEST_LIFE_EX") / 60, "min"],
                    ["Terrain excavated", v("EXCAVATED")], ["Asteroids mined", v("ASTEROIDS")],
                    ["Play sessions", v("PLAY_SESSIONS")]]],
    ];

    const settings = g(diff, "Settings");
    return {
      who: {
        saveName: g(common, "SaveName") || "", playHours: playTime / 3600,
        mode: path(diff, "Preset", "DifficultyPresetType"),
        death: path(settings, "DeathConsequences", "DeathConsequencesDifficulty"),
        tutorial: !!g(settings, "TutorialEnabled"),
        where: g(p, "SaveSummary") || "",
        galaxy: atlas ? atlas.galaxy.name : "", system: here ? here.name : null, region: here ? here.regionName : null,
        star: here ? here.star : null, race: here ? here.race : null, economy: here ? here.economy : null,
        coreLy: here ? here.coreLy : null, portal: here ? here.code : null,
        mission: strip(g(p, "CurrentMissionID")), glyphs: (Number(g(p, "KnownPortalRunes")) >>> 0).toString(2).split("1").length - 1,
        units: num(g(p, "Units")) >>> 0, nanites: num(g(p, "Nanites")), quicksilver: num(g(p, "Specials")),
        knownTech: (g(p, "KnownTech") || []).length, knownProducts: (g(p, "KnownProducts") || []).length,
        refiner: (g(p, "KnownRefinerRecipes") || []).length, races,
      },
      journey, abilities, factions, titles, log, ships, tools, exosuit, freighter, frigates, settlements,
      corvetteRolls: corvetteRolls(p),
    };
  }

  // ---- Corvette part rolls: the module every part type gives in this save -----------------------------------------
  // The corvette builder names a part's module
  // "<tech>#<seed>" with seed = (MWC1(S) * 100000) >> 32, where S = FNV-1a-64 of the part id (16 bytes, zero padded)
  // + the save's GameSeed + n, n = how many of that tech the corvette already has. So every part type has three fixed
  // rolls per save (n = 0, 1, 2; only three of a tech count). Checked 13/13 in a save from after the 2026-11-25
  // update; older saves have no GameSeed.
  const U64 = (1n << 64n) - 1n;
  function fnv64(id) {
    let h = 0xcbf29ce484222325n;
    for (let i = 0; i < 16; i++) {
      let c = i < id.length ? id.charCodeAt(i) : 0;
      if (c > 127) c -= 256;
      h = ((h ^ (BigInt(c) & U64)) * 0x100000001b3n) & U64;
    }
    return h;
  }
  function moduleSeed(S) {
    const lo = Number(S & 0xffffffffn), hi = Number(S >> 32n);
    const ror16 = ((lo >>> 16) | (lo << 16)) >>> 0;
    const carry = (ror16 ^ hi ^ lo) >>> 0;
    const out = (BigInt(lo + (lo === 0 ? 1 : 0)) * 0x5a76f899n + BigInt(carry)) & 0xffffffffn;
    return Number((out * 100000n) >> 32n);
  }
  // How good one roll is: the mean place of its stats in their ranges (lower is better for costs and heat).
  const LOW_GOOD = /TakeOffCost|FuelSpending|CoolTime/;
  // Part kinds a corvette can only have one of, so only their first roll matters. The builder's checks
  // are: exactly one cockpit; at least one thruster, landing gear,
  // accessway, hab, reactor and weapon; all modules connected; a complexity limit. ("Too many habs" is only left in
  // the language file.)
  const ONE_PER_CORVETTE = new Set(["Corvette Cockpit"]);
  function rollQuality(def, stats) {
    const range = new Map(def.r.map(([st, lo, hi]) => [st, [lo, hi]]));
    const ts = stats.map(({ stat, value }) => {
      const r = range.get(stat);
      if (!r || r[1] === r[0]) return null;
      const t = Math.max(0, Math.min(1, (value - r[0]) / (r[1] - r[0])));
      return LOW_GOOD.test(stat) ? 1 - t : t;
    }).filter(t => t != null);
    return ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : null;
  }
  // A raw weapon damage bonus is shown in the game as a share of the weapon's own base damage: CV_SGUN3 +23.2 on a
  // Photon Cannon (320) reads "7%", +16.1 reads "5%" (Lars, 2026-12-03).
  function baseValue(def, stat) {
    for (const it of Object.values(D.items)) {
      if (it.k !== "t" || it.b !== def.b || !it.s) continue;
      const s = it.s.find(([st]) => st === stat);
      if (s && s[1] > 0) return s[1];
    }
    return null;
  }
  function formatRoll(def, stat, value) {
    const [, mode] = D.statDisplay[stat] || [];
    const base = mode === "raw" && /_Damage$/.test(stat) ? baseValue(def, stat) : null;
    if (!base) return formatStat(stat, value);
    const pct = value / base * 100, r = Math.round(pct * 100) / 100;
    return { label: formatStat(stat, value).label, value: r, text: `+${r.toLocaleString("en-GB")}%` };
  }
  function corvetteRolls(p) {
    const gs = g(p, "GameSeed");
    if (!gs || !window.ProcTech) return null;
    let K;
    try { K = BigInt(gs); } catch (e) { return null; }
    const groups = new Map();
    for (const [id, part] of Object.entries(D.items)) {
      const tech = part.v, def = tech && D.items[tech];
      if (!tech || !tech.startsWith("CV_") || !def || !def.r || !def.r.some(([, lo, hi]) => hi !== lo)) continue;
      const base = fnv64(id) + K;
      const copies = ONE_PER_CORVETTE.has(part.t) ? 1 : 3;
      const rolls = [0, 1, 2].slice(0, copies).map(n => {
        const seed = moduleSeed((base + BigInt(n)) & U64);
        const stats = ProcTech.roll(def, seed).stats;
        return { seed, quality: rollQuality(def, stats),
                 stats: stats.map(({ stat, value }) => Object.assign({ stat }, formatRoll(def, stat, value))) };
      });
      const cls = (/^([CBAS])-Class/.exec(def.n || "") || [])[1] || ({ 1: "C", 2: "B", 3: "A", 4: "S" })[tech.slice(-1)] || "";
      if (!groups.has(tech)) {
        // Modules without a name in the game (cockpit, reactors) are named by what they give.
        const what = def.r.filter(([, lo, hi]) => hi !== lo).map(([st]) => formatStat(st, 1).label).join(", ");
        groups.set(tech, { tech, cls, name: def.n || `${cls}-Class ${what}`, parts: [] });
      }
      groups.get(tech).parts.push({ id, name: part.n, cat: part.t || "", icon: part.i, rolls });
    }
    // n counts the modules of one tech on the corvette, whatever part gives them, so parts are compared per tech.
    for (const gr of groups.values()) {
      gr.parts.sort((a, b) => (b.rolls[0].quality || 0) - (a.rolls[0].quality || 0));
      if (gr.parts.length > 1) gr.parts[0].best = true;
    }
    // Shown by part type (the builder's categories), then part name; each part names the module it gives.
    const byType = new Map();
    for (const gr of groups.values()) for (const pt of gr.parts) {
      let type = pt.cat.replace(/^Corvette /, "") || "Other";
      if (/Engine|Thruster/.test(type)) type = "Engines and Thrusters";   // all of them give the same module (CV_PULSE…)
      if (!byType.has(type)) byType.set(type, { name: type, parts: [] });
      byType.get(type).parts.push(Object.assign(pt, { tech: gr.tech, module: gr.name }));
    }
    const types = [...byType.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const t of types) t.parts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { gameSeed: gs, groups: types };
  }

  // ---- Every container that holds goods, for the inventory page -------------------------------------------------
  // -> [{ id, group, name, note, grids: [grid] }] in the game's order. Technology grids are left out (the character
  // sheet shows them); procedural upgrades lying in cargo slots are included. Exocraft and the small special
  // containers are only listed when something is in them, since an unbuilt one looks the same in the save.
  const CHESTS = ["Chest1Inventory", "Chest2Inventory", "Chest3Inventory", "Chest4Inventory", "Chest5Inventory",
    "Chest6Inventory", "Chest7Inventory", "Chest8Inventory", "Chest9Inventory", "Chest10Inventory"];
  // VehicleOwnership has no type per entry; the order is fixed (index 4 is unused in current saves).
  const VEHICLES = ["Roamer", "Nomad", "Colossus", "Pilgrim", "Exocraft 5", "Nautilon", "Minotaur"];
  const OTHER = [["CookingIngredientsInventory", "Ingredient storage"], ["CorvetteStorageInventory", "Corvette parts storage"],
    ["ChestMagicInventory", "Special storage 1"], ["ChestMagic2Inventory", "Special storage 2"],
    ["RocketLockerInventory", "Rocket locker"], ["FishPlatformInventory", "Fishing platform"],
    ["FishBaitBoxInventory", "Bait box"], ["FoodUnitInventory", "Food unit"]];

  function containers(p) {
    const out = [];
    const hasItems = grids => grids.some(gr => gr.used);
    const add = (id, group, name, invs, opts = {}) => {
      const grids = invs.map(([inv, label]) => grid(inv, label)).filter(Boolean);
      if (!grids.length || (opts.ifUsed && !hasItems(grids))) return;
      out.push({ id, group, name, note: opts.note || "", grids });
    };

    add("exosuit", "Exosuit", "Exosuit", [[g(p, "Inventory"), "General"], [g(p, "Inventory_Cargo"), "Cargo"]]);

    const primary = num(g(p, "PrimaryShip"));
    (g(p, "ShipOwnership") || []).forEach((s, i) => {
      const fn = String(path(s, "Resource", "Filename") || "");
      if (!fn) return;
      const label = (SHIP_TYPES.find(t => fn.toUpperCase().split("/").pop().includes(t[0])) || [null, null, "Starship"])[2];
      add("ship" + i, "Starships", g(s, "Name") || `Unnamed ${label.toLowerCase()}`,
          [[g(s, "Inventory"), "General"], [g(s, "Inventory_Cargo"), "Cargo"]],
          { note: [label, i === primary ? "equipped" : ""].filter(Boolean).join(" · ") });
    });

    if (g(g(p, "CurrentFreighter"), "Filename")) {
      const tp = (g(p, "TeleportEndpoints") || []).find(t => g(t, "TeleporterType") === "Freighter");
      add("freighter", "Freighter", g(p, "PlayerFreighterName") || (tp && g(tp, "Name")) || "Freighter",
          [[g(p, "FreighterInventory"), "General"], [g(p, "FreighterInventory_Cargo"), "Cargo"]]);
    }

    CHESTS.forEach((k, i) => {
      const inv = g(p, k), custom = String(g(inv, "Name") || "");
      add("chest" + i, "Storage", custom && !custom.startsWith("BLD_") ? custom : `Storage Container ${i}`, [[inv, "Slots"]],
          { note: custom && !custom.startsWith("BLD_") ? `Storage Container ${i}` : "" });
    });
    for (const [k, name] of OTHER) add(k, "Storage", name, [[g(p, k), "Slots"]], { ifUsed: true });

    (g(p, "VehicleOwnership") || []).forEach((v, i) =>
      add("vehicle" + i, "Exocraft", VEHICLES[i] || `Exocraft ${i + 1}`, [[g(v, "Inventory"), "Slots"]], { ifUsed: true }));
    return out;
  }

  // A stat value as the game shows it (rules from gamedata/stat_display.json). Fixed base tech shows raw.
  function formatStat(stat, v, asUpgrade = true) {
    const [label, mode, sign, unit] = D.statDisplay[stat] || [stat.replace(/_/g, " "), "raw", "", ""];
    let n = v, pct = true;
    if (!asUpgrade || mode === "raw") { pct = false; }
    else if (mode === "pct") n = v * 100;
    else if (mode === "pct_minus1") n = (v - 1) * 100;
    else if (mode === "pct_one_minus") n = (1 - v) * 100;
    const r = Math.abs(n) >= 10 || Number.isInteger(n) ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
    const s = pct ? (sign === "-" ? "−" : "+") : (sign === "+" && asUpgrade ? "+" : "");
    return { label, value: pct ? (sign === "-" ? -Math.abs(r) : Math.abs(r)) : r,
             text: `${s}${Math.abs(r).toLocaleString("en-GB")}${pct ? "%" : unit || ""}` };
  }

  // ---- Tech bonuses in one inventory, re-implemented to match the game
  //  - A working tech (DamageFactor < 1) contributes each of its stats; procedural modules use their exact roll.
  //  - Supercharged slot: factor S = 1.25. Add/max stats v·S; multiply stats v·S (v/S when v < 1);
  //    type 3 v + (v − 1)·S above 1.
  //  - Adjacency: the four neighbours that are working tech of the same family (same BaseStat, or this one has none).
  //    n0 = neighbours sharing a stat group with this tech, unless one is the other's core; n1 = neighbours that are
  //    this module's core (one of its stat groups is a stat the neighbour has). Add stats (v > 0):
  //    v + v·0.06·n0 + v·0.05·n1; multiply stats (v > 1): v + v·0.04·n0 + v·0.03·n1.
  //  - Totals: add stats sum (from 0), multiply stats multiply (from 1), max stats take the largest.
  // Returns { cells: Map("x,y" -> { stats: [{ stat, base, value, sc, n0, n1 }] }), totals: Map(stat -> value) }.
  const F = Math.fround;
  const rule = stat => D.statRules[stat] || [stat, 0];
  function techOf(it) {
    if (!it || it.type !== "Technology" || !(it.damage < 1) || !it.data) return null;
    const d = it.data;
    let stats;
    if (d.k === "u") {
      if (it.seed == null || !window.ProcTech) return null;
      stats = ProcTech.roll(d, Number(it.seed)).stats;
    } else stats = (d.s || []).map(([stat, value]) => ({ stat, value: F(value) }));
    return { base: d.b || null, stats };
  }
  const linked = (a, b) => a.stats.some(sa => b.stats.some(sb => rule(sa.stat)[0] === sb.stat));
  const shareGroup = (a, b) => a.stats.some(sa => b.stats.some(sb => rule(sa.stat)[0] === rule(sb.stat)[0]));

  // Groups with more than the allowed number of tech in this inventory.
  function overGroups(gr) {
    const n = new Map();
    for (const c of gr.cells) {
      const d = c.valid && c.item && c.item.type === "Technology" && c.item.data;
      if (d && d.g) n.set(d.g, (n.get(d.g) || 0) + 1);
    }
    return new Set([...n].filter(([, k]) => k > D.bonus.groupLimit).map(([g]) => g));
  }

  function techBonuses(gr, opts = {}) {
    const B = D.bonus, S = F(B.supercharge);
    const at = new Map(), cells = new Map(), totals = new Map();
    // More than groupLimit (3) tech of one Group in the inventory: none of that group works (checked in the
    // game: 4 shield upgrades leave only the core's 0.65 shield). They give and get no adjacency either.
    const over = overGroups(gr);
    for (const c of gr.cells) if (c.valid && c.item) {
      if (c.item.data && over.has(c.item.data.g)) { cells.set(c.x + "," + c.y, { stats: [], n0: 0, n1: 0, overLimit: true }); continue; }
      const t = techOf(c.item);
      if (t) at.set(c.x + "," + c.y, Object.assign(t, { x: c.x, y: c.y, sc: c.sc, order: c.item.order }));
    }
    const list = [...at.entries()].sort((a, b) => a[1].order - b[1].order);
    for (const [key, t] of list) {
      let n0 = 0, n1 = 0;
      if (!opts.noAdjacency) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const n = at.get((t.x + dx) + "," + (t.y + dy));
        if (!n || (t.base && t.base !== n.base)) continue;
        if (shareGroup(n, t) && !linked(n, t) && !linked(t, n)) n0++;
        if (linked(t, n)) n1++;
      }
      const out = [];
      for (const s of t.stats) {
        const kind = rule(s.stat)[1];
        let v = s.value;
        if (t.sc) {
          if (kind === 1) v = v < 1 ? F(v * F(1 / S)) : F(v * S);
          else if (kind === 3) v = v < 1 ? F(v * F(1 / S)) : v > 1 ? F(v + F(F(v - 1) * S)) : v;
          else v = F(v * S);
        }
        if (kind === 0 && v > 0) v = F(F(F(F(v * F(B.adjAdd[0])) * n0) + v) + F(F(v * F(B.adjAdd[1])) * n1));
        else if ((kind === 1 || kind === 3) && v > 1) v = F(F(F(F(v * F(B.adjMul[0])) * n0) + v) + F(F(v * F(B.adjMul[1])) * n1));
        out.push({ stat: s.stat, base: s.value, value: v, sc: t.sc, n0, n1 });
        const prev = totals.get(s.stat);
        totals.set(s.stat, prev === undefined ? (kind === 1 || kind === 3 ? F(1 * v) : kind === 2 ? v : F(0 + v))
          : kind === 1 || kind === 3 ? F(prev * v) : kind === 2 ? Math.max(prev, v) : F(prev + v));
      }
      cells.set(key, { stats: out, n0, n1 });
    }
    return { cells, totals };
  }

  // The numbers the game's ship panel shows. Shield and hyperdrive match
  // the game exactly on haulers, Interceptors and a rebuilt corvette (right after Create a corvette showed no base).
  // Damage (weapon potential) and maneuverability are re-implemented below.
  function shownStats(ship) {
    const gr = ship.grids[0];
    if (!gr) return {};
    const T = techBonuses(gr).totals;
    const base = id => { const st = ship.stats.find(x => x.id === id); return st ? st.value : 0; };
    const out = {}, S = T.get("Ship_Armour_Shield_Strength"), J = T.get("Ship_Hyperdrive_JumpDistance");
    if (S > 0) out.SHIP_SHIELD = 100 * (1.65 + base("SHIP_SHIELD") / 85) * (2 - 0.65 / S);
    if (J > 0) out.SHIP_HYPERDRIVE = J * (1 + base("SHIP_HYPERDRIVE") / 100) + 1;
    // Maneuverability. A corvette is also scaled down by its built size, which is only
    // estimated here (corvetteSize); the game's bounds are not in the save.
    let man = maneuver(ship, T.get("Ship_Maneuverability") || 1, T.get("Ship_BoostManeuverability") || 1,
      base("SHIP_AGILE"));
    if (man != null && ship.table === "Corvette") {
      if (!ship.size) man = null;
      else {
        const MIN = [6, 4, 10], MAX = [48, 20, 48];
        const n = ship.size.reduce((a, v, k) => a + Math.min(1, Math.max(0, (v - MIN[k]) / (MAX[k] - MIN[k]))), 0);
        man *= 1 - 0.8 * Math.min(1, Math.max(0, 0.33 * n));
        out.estimated = ["SHIP_AGILE"];
      }
    }
    if (man != null) out.SHIP_AGILE = man;
    const dmg = damage(ship, gr, base("SHIP_DAMAGE"));
    if (dmg != null) out.SHIP_DAMAGE = dmg;
    return out;
  }

  // The two random numbers the ship panel draws from the ship's seed (one and two MWC steps).
  function seedRolls(seed) {
    let v;
    try { v = BigInt(seed); } catch (e) { return null; }
    const lo = Number(v & 0xffffffffn), hi = Number((v >> 32n) & 0xffffffffn);
    const ror16 = ((lo >>> 16) | (lo << 16)) >>> 0;
    const s1 = BigInt(lo + (lo === 0 ? 1 : 0)) * 0x5a76f899n + BigInt((ror16 ^ hi ^ lo) >>> 0);
    const c1 = Number(s1 & 0xffffffffn), c2 = Number((BigInt(c1) * 0x5a76f899n + (s1 >> 32n)) & 0xffffffffn);
    return [c1 / 4294967295, c2 / 4294967295];
  }

  // Damage: a base part plus 0-50 points for each of the seven weapon types, summed over all
  // installed weapons, not just the one in use. Per weapon only tech with that weapon as BaseStat
  // counts, without adjacency (range keeps it). [base stat, share divisor, heat constant or null for rockets].
  const WEAPONS = [["Ship_Weapons_Lasers", 1500], ["Ship_Weapons_Guns", 4000, 4], ["Ship_Weapons_Shotgun", 18000, 1.5],
    ["Ship_Weapons_MiniGun", 10000, 1], ["Ship_Weapons_Plasma", 8500, 1.5], ["Ship_Weapons_Missiles", 5000],
    ["Ship_Weapons_Rockets", 2000, 5]];
  function damage(ship, gr, baseDmg) {
    const rolls = seedRolls(ship.seed);
    if (!rolls) return null;
    let total = 215 * baseDmg / 60 + 33 + 4 * rolls[0];
    for (const [w, ref, heatK] of WEAPONS) {
      const only = Object.assign({}, gr, { cells: gr.cells.map(c => c.item && c.item.data && c.item.data.b === w ? c : Object.assign({}, c, { item: null })) });
      const has = only.cells.some(c => c.item);
      let dps;
      if (w === "Ship_Weapons_Lasers" || w === "Ship_Weapons_Missiles") {
        if (has) return null;            // the beam/missile branch with the weapon fitted is not ported
        dps = 3.2;                       // what the game gives when it is not fitted
      } else if (!has) dps = 0;
      else {
        const T = techBonuses(only, { noAdjacency: true }).totals, R = techBonuses(only).totals;
        const st = k => T.get("Ship_Weapons_Guns_" + k) || 0;
        const D = st("Damage") * (1 + baseDmg / 100), shots = Math.trunc(st("BulletsPerShot"));
        const reach = Math.min(1, Math.max(0, (R.get("Ship_Weapons_Guns_Range") || 0) / 1500));
        const heat = st("HeatTime");
        dps = w === "Ship_Weapons_Rockets" ? shots * st("Rate") * D / heatK * reach
          : shots * st("Rate") * D * reach * heat / (heat + heatK);
      }
      total += 50 * Math.min(1, Math.max(0, dps / ref));
    }
    return total;
  }

  // Ship type (GcSpaceshipClasses) -> the two handling offsets, and class -> roll ranges. Checked against
  // the game 2026-12-03; matches haulers and Interceptors to 0.05.
  const MAN_TYPE = { Dropship: [0.15, 0.7], Alien: [0.15, 0.7], Corvette: [0.15, 0.7], Robot: [0.15, 1.05],
    Fighter: [0.3, 1.65], Scientific: [0.3, 1.65], Royal: [0.3, 1.65], Sail: [0.3, 1.65], Shuttle: [0.25, 1.0] };
  const MAN_CLASS = { C: [[0, 0], [-0.05, 0.05], 5], B: [[0.05, -0.05], [0.1, 0], 10],
    A: [[0.05, -0.05], [0.15, 0], 15], S: [[0.1, 0], [0.25, 0.1], 20] };
  function maneuver(ship, M, BM, agile) {
    const ty = MAN_TYPE[ship.table], cl = MAN_CLASS[ship.class];
    if (!ty || !cl || ship.seed == null) return null;
    const rolls = seedRolls(ship.seed);
    if (!rolls) return null;
    const [r1, r2] = rolls;
    const [[b0, b1], [a0, a1], C] = cl;   // a0/a1 = x8[2]/x8[3], b0/b1 = x9[0]/x9[1]
    const A = r2 * (a0 - a1) + a1 + ty[1], B = r1 * (b0 - b1) + b1 + ty[0];
    // GetStat applies SHIP_AGILE twice to BoostManeuverability, and not to Maneuverability.
    for (let i = 0; i < 2; i++) BM += BM * agile * 0.01;
    return 10 * (15 * A + 35 * B + 50 * (M - 1) + 9 * (BM - 1)) + C;
  }

  window.Sheet = { compute, containers, level, formatStat, techBonuses, rule, techOf, linked, shareGroup, overGroups };
})();

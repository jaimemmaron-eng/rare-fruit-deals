(() => {
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = n => n == null ? "—" : "$" + (Math.round(n * 100) / 100).toFixed(Math.abs(n % 1) > 0.001 ? 2 : 0);
const moneyR = (lo, hi) => Math.abs(lo - hi) < 0.005 ? money(lo) : `${money(lo)}–${money(hi).slice(1)}`;
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const fmtDate = iso => { if (!iso) return ""; const [y,m,d] = iso.split("-").map(Number); return `${MON[m-1]} ${d}`; };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const clamp = (x, a, z) => Math.max(a, Math.min(z, x));
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
                set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

// ---------------------------------------------------------------- the owner's watch list, alerts, garden and wagon, synced
// For the board's owner, stars, alert prices, garden and wagon live in the board's own database (one private
// document, owner/state) so they follow them across devices and the nightly check can read them to send alerts.
// Everyone else keeps them in this browser only. Nothing here blocks the first paint.
const SYNC = { on: false, ref: null, last: "" };
const SYNC_KEYS = new Set(["rfd.starred2", "rfd.targets", "rfd.garden", "rfd.wagon"]);
const localSet = store.set.bind(store);
store.set = (k, v) => { localSet(k, v); if (SYNC_KEYS.has(k)) syncPush(); };
const syncState = () => ({ starred: [...S.starred].sort(), targets: S.targets, garden: GKEEP, wagon: W.items });
let syncTimer = null;
function syncPush() {
  if (!SYNC.on) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    const body = syncState(), j = JSON.stringify(body);
    if (j === SYNC.last) return;
    SYNC.last = j;
    try { await SYNC.ref.set({ ...JSON.parse(j), updated: new Date().toISOString() }); } catch (e) { console.warn("sync write failed", e?.code || e); }
  }, 700);
}
function syncApply(d, merge) {
  let starred = d.starred || [], targets = { ...(d.targets || {}) }, garden = (d.garden || []).slice(), wagon = (d.wagon || []).slice();
  if (merge) {   // first load on this device: keep anything only this browser had
    starred = [...new Set([...starred, ...S.starred])];
    for (const [k, t] of Object.entries(S.targets)) if (!(k in targets)) targets[k] = t;
    const gk = it => it.key || "name:" + norm(it.name);
    for (const it of G.items) if (!garden.some(x => gk(x) === gk(it))) garden.push(it);
    for (const it of W.items) if (!wagon.some(x => x.key === it.key)) wagon.push(it);
  }
  const next = { starred: [...starred].sort(), targets, garden, wagon };
  const j = JSON.stringify(next);
  if (j === JSON.stringify(syncState())) { if (!merge) SYNC.last = j; return false; }
  S.starred = new Set(starred); S.targets = targets; GKEEP = garden; W.items = wagon;
  localSet("rfd.starred2", next.starred); localSet("rfd.targets", targets); localSet("rfd.garden", garden); localSet("rfd.wagon", wagon);
  if (!merge) SYNC.last = j;
  OWNED = ownedSet(); updateGardenBtn(); updateWagonBtn();
  return true;
}
async function syncInit() {
  try {
    if (!window.claude?.use) return;
    const user = await claude.use("user");
    if (!user || !(await user.isOwner())) return;
    const db = await claude.use("db"); if (!db) return;
    SYNC.ref = db.doc("owner/state");
    const first = await SYNC.ref.get();
    SYNC.on = true;
    if (first.exists) syncApply(first.data(), true);
    syncPush();   // seeds the document, or saves what this device added
    SYNC.ref.onSnapshot(snap => { if (snap.exists && !snap.metadata.hasPendingWrites && syncApply(snap.data(), false)) render(); },
                        e => console.warn("sync listener stopped", e?.code));
    render();
  } catch (e) { console.warn("sync unavailable", e?.code || e); }
}
// Fruits seeded from chat before they have a nightly data file. If fruits.json later lists the same id, that wins.
const INLINE_FRUITS = {};
const DATA_BASE = document.querySelector('meta[name="rfd-data-base"]')?.content || "data/";
// clean page paths: /plants/pawpaw/ and /plants/pawpaw/sunflower/ (static copies are built by tools/prerender.mjs); old #pawpaw.sunflower links still work
const SITE = "https://fruithound.com/";
const PATH = (fruit, id) => `plants/${fruit}/${id ? id + "/" : ""}`;
const vhref = v => PATH(v.fruit, v.id);
function routeKey() {
  const h = decodeURIComponent(location.hash.slice(1)); if (h) return h;
  const m = location.pathname.match(/\/plants\/([a-z0-9-]+)\/(?:([a-z0-9-]+)\/)?(?:index\.html)?$/);
  return m ? (m[2] ? `${m[1]}.${m[2]}` : m[1]) : "";
}
const onPlantsPath = () => /\/plants\//.test(location.pathname);
const BOARD_URL = f => f === "all" ? (onPlantsPath() ? "./" : location.pathname) : PATH(f);
const newTabClick = e => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button || 0) > 0;
// referral links: data/affiliates.json maps a nursery id to its program's link format. Rankings never look at it.
// An entry's "domains" also match by website, so a nursery filed under a second id still gets its referral link.
const AFF = { n: {}, host: {} };
const affHost = u => { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
const affFor = o => AFF.n[o?.n?.id] || AFF.host[affHost(o?.url)] || null;
function affURL(o) {
  const a = affFor(o); if (!a || !o.url) return o?.url;
  if (a.template) return a.template.replace("{url}", encodeURIComponent(o.url)).replace("{rawurl}", o.url);
  if (a.params) { try { const u = new URL(o.url); for (const [k, v] of Object.entries(a.params)) u.searchParams.set(k, v); return u.href; } catch { return o.url; } }
  return o.url;
}
const isPaid = o => !!(o?.url && affFor(o) && affURL(o) !== o.url);
const outA = (o, vkey) => `href="${esc(affURL(o))}" target="_blank" rel="${isPaid(o) ? "sponsored noopener" : "noopener"}" data-out="${esc(o?.n?.id || "")}"${vkey ? ` data-ov="${esc(vkey)}"` : ""}${o?.price != null ? ` data-op="${o.price}"` : ""}`;
const paidTag = o => isPaid(o) ? `<small class="paid" title="FruitHound may earn a commission if you buy through this link">Paid link</small>` : "";
const affDisclose = () => Object.keys(AFF.n).length ? `<p class="disc">Some links to nurseries are paid links. If you buy through one, FruitHound may earn a commission at no extra cost to you. It never changes prices or the order sellers are shown in.</p>` : "";

const ICON = {
  tag: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1 1.5h4.6L11 6.9 6.9 11 1.5 5.6V1.5zM3.4 3.4h.01" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  bell: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5a4 4 0 00-4 4v2.8L2.6 11h10.8L12 8.3V5.5a4 4 0 00-4-4zM6.3 12.5a1.7 1.7 0 003.4 0" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/></svg>',
  award: '<svg viewBox="0 0 12 12"><path d="M3 1h6v3a3 3 0 01-6 0zM1.5 1.5H3v1.5a1.5 1.5 0 01-1.5-1.5zM10.5 1.5H9v1.5a1.5 1.5 0 001.5-1.5zM5 7h2v2h1.5v1.5h-5V9H5z" fill="currentColor"/></svg>',
  school: '<svg viewBox="0 0 12 12"><path d="M6 1L.5 4 6 7l5.5-3zM2.5 5.3v2.5C3.5 9 4.7 9.5 6 9.5s2.5-.5 3.5-1.7V5.3L6 7.3z" fill="currentColor"/></svg>',
  grower: '<svg viewBox="0 0 12 12"><path d="M6 11V6M6 6C6 3 8 1.5 11 1.5 11 4.5 9 6 6 6zM6 7.5C6 5.5 4.5 4 1.5 4 1.5 6 3 7.5 6 7.5z" stroke="currentColor" stroke-width="1.3" fill="none"/></svg>',
  flame: '<svg viewBox="0 0 14 14"><path d="M7 1c.5 2.5 3.5 3.8 3.5 7.2A3.5 3.5 0 017 12a3.5 3.5 0 01-3.5-3.8C3.5 6.5 5 5.6 5.4 4c.9.9 1.2 2 1.1 3C7.7 5.8 7.6 3 7 1z" fill="currentColor"/></svg>',
  star: '<svg viewBox="0 0 16 16"><path d="M8 1.5l1.9 4.1 4.4.5-3.3 3 .9 4.4L8 11.3l-3.9 2.2.9-4.4-3.3-3 4.4-.5z" fill="currentColor"/></svg>',
  starO: '<svg viewBox="0 0 16 16"><path d="M8 1.5l1.9 4.1 4.4.5-3.3 3 .9 4.4L8 11.3l-3.9 2.2.9-4.4-3.3-3 4.4-.5z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// ---------------------------------------------------------------- fruit artwork (one entry per fruit; new fruits fall back to `generic`)
const hash = id => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const ART = {
  pawpaw(v, cut) {
    const h = hash(v.id), ry = Math.min(17 * (1 + (h % 7) / 18), 20), tilt = (h % 13) - 6, seeds = 2 + (h % 3);
    let s = `<g transform="rotate(${tilt} 24 24)"><ellipse cx="24" cy="25" rx="13" ry="${ry}" fill="var(--skin)"/>`;
    if (cut) { s += `<ellipse cx="24" cy="25" rx="9.8" ry="${ry - 3.2}" fill="var(--flesh)"/>`;
      for (let i = 0; i < seeds; i++) s += `<ellipse cx="${24 + (i % 2 ? 2.4 : -2.4)}" cy="${25 + (i - (seeds - 1) / 2) * 7.5}" rx="2.3" ry="3.4" fill="var(--seed)"/>`; }
    return s + `<path d="M24 ${25 - ry}c0-3 1.5-4.5 4-5" stroke="var(--skin-d)" stroke-width="2" fill="none" stroke-linecap="round"/></g>`;
  },
  raspberry(v) {
    const col = { black: "var(--rb-black)", purple: "var(--rb-purple)", gold: "var(--rb-gold)", red: "var(--rb-red)" }[v.color] || "var(--rb-red)";
    const h = hash(v.id), rows = [[24], [18, 30], [13, 24, 35], [18, 30], [24]], r = 5.4 + (h % 3) * 0.3;
    let s = `<g transform="rotate(${(h % 11) - 5} 24 26)">`;
    rows.forEach((xs, i) => xs.forEach(x => { s += `<circle cx="${x}" cy="${14 + i * 7.2}" r="${r}" fill="${col}"/><circle cx="${x - 1.4}" cy="${12.6 + i * 7.2}" r="1.3" fill="#fff" opacity=".28"/>`; }));
    return s + `<path d="M24 9V3M19 6.5h10" stroke="var(--skin-d)" stroke-width="2" stroke-linecap="round"/></g>`;
  },
  kiwi(v, cut) {
    const h = hash(v.id), col = v.color === "red" ? "var(--kw-red)" : "var(--kw-green)", small = v.species === "kolomikta" || v.species === "polygama";
    const r = small ? 7 : 9, pts = v.sex === "male" ? [[24, 26]] : [[17, 30], [30, 29], [24, 18]];
    let s = `<g transform="rotate(${(h % 13) - 6} 24 26)"><path d="M24 6c0 4-2 7-6 9M24 6c1 5 3 8 7 9" stroke="var(--skin-d)" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
    if (v.sex === "male") s += `<g fill="#fff" stroke="var(--skin-d)" stroke-width="1"><circle cx="24" cy="18" r="4.5"/><circle cx="18" cy="24" r="4.5"/><circle cx="30" cy="24" r="4.5"/><circle cx="20.5" cy="31" r="4.5"/><circle cx="27.5" cy="31" r="4.5"/></g><circle cx="24" cy="25.5" r="3.4" fill="var(--flesh)"/>`;
    else pts.forEach(([x, y], i) => { s += `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${r * 1.18}" fill="${col}"/>`; if (cut && i === pts.length - 1) s += `<ellipse cx="${x}" cy="${y}" rx="${r * .62}" ry="${r * .74}" fill="var(--kw-flesh)"/><circle cx="${x}" cy="${y}" r="1.6" fill="#f4f1dc"/>`; });
    return s + "</g>";
  },
  persimmon(v, cut) {
    const h = hash(v.id), col = { american: "var(--ps-am)", hybrid: "var(--ps-hy)", asian: "var(--ps-as)" }[v.type] || "var(--ps-am)";
    const rx = v.type === "american" ? 12.5 : 15.5, ry = v.type === "asian" ? 12.5 : 12;
    let s = `<g transform="rotate(${(h % 11) - 5} 24 26)"><ellipse cx="24" cy="28" rx="${rx}" ry="${ry}" fill="${col}"/><ellipse cx="${24 - rx * .35}" cy="${28 - ry * .4}" rx="${rx * .25}" ry="${ry * .18}" fill="#fff" opacity=".25"/>`;
    s += `<path d="M24 16.5l-6.5-3.5 3 5.2zM24 16.5l6.5-3.5-3 5.2zM24 16.5l-4 5.5 4-1.5 4 1.5z" fill="var(--ps-cap)"/><path d="M24 16.5v-5" stroke="var(--skin-d)" stroke-width="2" stroke-linecap="round"/>`;
    return s + "</g>";
  },
  gooseberry(v, cut) {
    const h = hash(v.id), col = `var(--gb-${["red", "pink", "green", "yellow", "white", "black"].includes(v.color) ? v.color : "green"})`;
    const josta = (v.tags || []).includes("Gooseberry × currant"), r = josta ? 7.5 : 11;
    const pts = josta ? [[16, 30], [28, 32], [23, 20]] : [[24, 28]];
    let s = `<g transform="rotate(${(h % 13) - 6} 24 26)"><path d="M24 4c-1 4-3 7-7 9" stroke="var(--skin-d)" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
    pts.forEach(([x, y]) => {
      s += `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${r * 1.1}" fill="${col}"/>`;
      if (!josta) s += `<g stroke="#fff" stroke-opacity=".35" stroke-width="1" fill="none"><path d="M${x} ${y - r * 1.05}v${r * 2.1}"/><path d="M${x - r * .5} ${y - r * .95}q-3 ${r} 0 ${r * 1.9}"/><path d="M${x + r * .5} ${y - r * .95}q3 ${r} 0 ${r * 1.9}"/></g>`;
      s += `<ellipse cx="${x - r * .35}" cy="${y - r * .4}" rx="${r * .22}" ry="${r * .16}" fill="#fff" opacity=".3"/>`;
    });
    if (!josta) s += `<path d="M22 39.5l2 3 2-3" stroke="var(--seed)" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M24 17v-4" stroke="var(--skin-d)" stroke-width="1.8" stroke-linecap="round"/>`;
    return s + "</g>";
  },
  grape(v) {
    const h = hash(v.id), col = { blue: "#4b3a7a", red: "#a8324f", green: "#9fc15a", black: "#2a1f3d" }[v.color] || "#4b3a7a";
    const rows = [[13, 21, 29, 37], [17, 25, 33], [21, 29], [25]], r = 5.3;
    let s = `<g transform="rotate(${(h % 11) - 5} 24 26)"><path d="M24 9c0-3 1-4.5 3-6M24 9c-3-1-6-.5-8 2" stroke="var(--skin-d)" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
    rows.forEach((xs, i) => xs.forEach(x => { s += `<circle cx="${x}" cy="${15 + i * 7.6}" r="${r}" fill="${col}"/><circle cx="${x - 1.5}" cy="${13.4 + i * 7.6}" r="1.4" fill="#fff" opacity=".3"/>`; }));
    return s + "</g>";
  },
  cornelian(v) {
    const h = hash(v.id), col = { red: "#b3122e", dark: "#4a0f1f", yellow: "#e6a91f", coral: "#e0472f" }[v.color] || "#b3122e";
    const hi = v.color === "yellow" ? "#fff6c8" : "#fff";
    let s = `<g transform="rotate(${(h % 11) - 5} 24 24)"><path d="M24 4c-2 5-6 9-9 13M24 4c2 6 5 10 9 12" stroke="var(--skin-d)" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
    for (const [x, y, r] of [[15, 29, -12], [33, 28, 10]]) {
      s += `<g transform="rotate(${r} ${x} ${y})"><ellipse cx="${x}" cy="${y}" rx="6.6" ry="10.2" fill="${col}"/><ellipse cx="${x - 2.2}" cy="${y - 4}" rx="1.7" ry="3" fill="${hi}" opacity=".35"/><circle cx="${x}" cy="${y + 9.6}" r="1" fill="var(--seed)" opacity=".6"/></g>`;
    }
    return s + `<path d="M15 19l0-2M33 18l0-2" stroke="var(--skin-d)" stroke-width="1.4" stroke-linecap="round"/></g>`;
  },
  honeyberry(v) {
    const h = hash(v.id), late = v.bloom === "Late bloomer";
    let s = `<g transform="rotate(${(h % 13) - 6} 24 24)"><path d="M24 5c-3 4-7 7-11 9M24 5c3 5 6 8 11 9" stroke="var(--skin-d)" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
    const pts = late ? [[16, 28, -14, 6.4, 11], [32, 27, 12, 6.8, 10.4]] : [[15, 29, -16, 5.4, 12.5], [25, 30, 0, 5.6, 13], [34, 28, 16, 5.2, 12]];
    for (const [x, y, r, rx, ry] of pts) s += `<g transform="rotate(${r} ${x} ${y})"><ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#3d4f8f"/><ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#b8c6e6" opacity=".28"/><ellipse cx="${x - rx * .35}" cy="${y - ry * .35}" rx="${rx * .25}" ry="${ry * .3}" fill="#fff" opacity=".3"/><path d="M${x - 1.6} ${y + ry - .6}l1.6 1.8 1.6-1.8" stroke="#2a3566" stroke-width="1.1" fill="none"/></g>`;
    return s + "</g>";
  },
  asianpear(v) {
    const h = hash(v.id), col = v.skin === "smooth" ? "var(--ap-smooth)" : "var(--ap-russet)";
    let s = `<g transform="rotate(${(h % 11) - 5} 24 26)">`;
    if (v.type === "chinese") s += `<path d="M24 12c-4 0-5 4-5 8 0 3-7 6-7 13 0 6 5 10 12 10s12-4 12-10c0-7-7-10-7-13 0-4-1-8-5-8z" fill="${col}"/>`;
    else s += `<circle cx="24" cy="28" r="14" fill="${col}"/>`;
    s += `<g fill="var(--ap-dot)" opacity=".45">${[[18,24],[28,22],[22,32],[31,31],[16,33],[26,37]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".9"/>`).join("")}</g>`;
    s += `<ellipse cx="19" cy="22" rx="3" ry="2" fill="#fff" opacity=".28"/><path d="M24 14V7" stroke="var(--skin-d)" stroke-width="2" stroke-linecap="round"/><path d="M24 9c3-3 7-3 9-1-3 2-6 2-9 1z" fill="var(--skin)"/>`;
    return s + "</g>";
  },
  fig(v, cut) {
    const h = hash(v.id), col = { dark: "#4b2747", brown: "#7a5236", green: "#8aa84a", yellow: "#cdb84c" }[v.color] || "#4b2747";
    const tilt = (h % 13) - 6, small = (v.tags || []).includes("Compact");
    const sc = small ? .9 : 1;
    let s = `<g transform="rotate(${tilt} 24 26) translate(24 26) scale(${sc}) translate(-24 -26)">`;
    s += `<path d="M24 9c2.6 0 3.4 3 4.6 6.2 1.6 4.2 7.6 7.4 7.6 14.6 0 7-5.4 11.4-12.2 11.4S11.8 36.8 11.8 29.8c0-7.2 6-10.4 7.6-14.6C20.6 12 21.4 9 24 9z" fill="${col}"/>`;
    if (v.color === "green" && (v.tags || []).includes("Striped")) s += `<g stroke="#e9d66b" stroke-width="1.6" fill="none" opacity=".9"><path d="M19 17c-3 6-4 12-3 21"/><path d="M24 12v29"/><path d="M29 17c3 6 4 12 3 21"/></g>`;
    if (cut) s += `<path d="M24 22c3.8 0 7.6 3.4 7.6 8.2 0 4.4-3.4 7.4-7.6 7.4s-7.6-3-7.6-7.4c0-4.8 3.8-8.2 7.6-8.2z" fill="#e0607a"/><path d="M24 25c2.2 0 4.4 2.2 4.4 5.2 0 2.8-2 4.6-4.4 4.6s-4.4-1.8-4.4-4.6c0-3 2.2-5.2 4.4-5.2z" fill="#f2a3b0"/>` + [[22,28],[26,29],[23.5,32],[25.5,26.5],[21.5,31]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".8" fill="#fbe3c0"/>`).join("");
    s += `<ellipse cx="${19.5}" cy="${21}" rx="1.8" ry="3.2" fill="#fff" opacity=".18" transform="rotate(20 19.5 21)"/><path d="M24 9V4.5" stroke="var(--skin-d)" stroke-width="2" stroke-linecap="round"/><path d="M24 6c2.5-2.6 6-2.6 8-.8-2.6 1.8-5.4 2-8 .8z" fill="var(--skin)"/>`;
    return s + "</g>";
  },
  chestnut(v) {
    const h = hash(v.id), t = v.type || "chinese";
    const big = t === "japanese" || t === "eurojapanese", sc = big ? 1.12 : t === "european" ? 1.04 : .94;
    const col = { chinese: "#7a4a24", japanese: "#8a5527", european: "#6b3d1f", eurojapanese: "#7d4822", hybrid: "#734522" }[t] || "#7a4a24";
    let s = `<g transform="rotate(${(h % 11) - 5} 24 24)">`;
    // spiny bur behind
    let sp = ""; for (let i = 0; i < 22; i++) { const a = i / 22 * Math.PI * 2, x1 = 24 + Math.cos(a) * 9.5, y1 = 17 + Math.sin(a) * 8.5, x2 = 24 + Math.cos(a) * 14, y2 = 17 + Math.sin(a) * 12.5; sp += `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`; }
    s += `<path d="${sp}" stroke="var(--skin)" stroke-width="1.3" stroke-linecap="round"/><ellipse cx="24" cy="17" rx="10.5" ry="9.5" fill="var(--skin)"/><ellipse cx="24" cy="18" rx="7" ry="5.5" fill="var(--skin-d)" opacity=".55"/>`;
    // two nuts in front
    for (const [x, y, r] of [[17.5, 31, -14], [30.5, 31, 14]]) {
      s += `<g transform="translate(${x} ${y}) rotate(${r}) scale(${sc})"><path d="M0-10.5c1.2 0 1.6 1.4 2.4 2.6C5.6-5.6 8.6-3 8.6 1.6 8.6 6.4 4.8 9 0 9S-8.6 6.4-8.6 1.6C-8.6-3-5.6-5.6-2.4-7.9-1.6-9.1-1.2-10.5 0-10.5z" fill="${col}"/>`;
      s += `<path d="M-7.6 4.8C-5 8.4 5 8.4 7.6 4.8 6.4 8 3.6 9 0 9s-6.4-1-7.6-4.2z" fill="#d9b98c"/><ellipse cx="-3" cy="-3" rx="1.6" ry="3.4" fill="#fff" opacity=".22" transform="rotate(25 -3 -3)"/><path d="M0-10.5v-1.6" stroke="#c9a676" stroke-width="1.4" stroke-linecap="round"/></g>`;
    }
    return s + "</g>";
  },
  perennial(v) {
    const h = hash(v.id), g1 = "#5f9a3f", g2 = "#7bb04f", gd = "#3f6f2a";
    const k = v.kind || "leaf";
    let s = `<g transform="rotate(${(h % 9) - 4} 24 26)">`;
    if (k === "shoot") {
      const c = v.color === "purple" ? "#7a4a8c" : "#6fa544", cd = v.color === "purple" ? "#57316a" : "#4d7d2c";
      for (const [x, top] of [[15, 12], [24, 5], [33, 14]]) s += `<path d="M${x - 3.2} 44V${top + 9}c0-4 1.4-7 3.2-9 1.8 2 3.2 5 3.2 9V44z" fill="${c}"/><path d="M${x - 3.2} ${top + 13}l3.2-3 3.2 3M${x - 3.2} ${top + 19}l3.2-3 3.2 3M${x - 3.2} ${top + 26}l3.2-3 3.2 3" stroke="${cd}" stroke-width="1.2" fill="none"/>`;
    } else if (k === "stalk") {
      s += `<path d="M18 44l4-22M24 44V20M30 44l-4-22" stroke="${v.crop === "rhubarb" ? "#c23a4b" : "#8fb35a"}" stroke-width="4.4" stroke-linecap="round"/><path d="M8 17c4-10 28-10 32 0-6 8-26 8-32 0z" fill="${g1}"/><path d="M12 17h24" stroke="${gd}" stroke-width="1.2" opacity=".6"/>`;
    } else if (k === "root") {
      s += `<path d="M24 20c-3-6-8-9-13-9M24 20c0-7 1-11 4-15M24 20c4-5 8-7 13-7" stroke="${g1}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
      for (const [x, r] of [[17, -14], [24, 0], [31, 14]]) s += `<path d="M${x - 3.4} 20c2.2-1.4 4.6-1.4 6.8 0-.3 9-1.3 17-3.4 24-2.1-7-3.1-15-3.4-24z" fill="#efe3c6" stroke="#b79f74" stroke-width="1.1" transform="rotate(${r} 24 20)"/>`;
    } else if (k === "tuber") {
      for (const [x, y, r] of [[17, 27, 9], [30, 24, 8], [27, 35, 7.5], [36, 33, 5]]) s += `<circle cx="${x}" cy="${y}" r="${r}" fill="#c9a36a"/><circle cx="${x - r * .35}" cy="${y - r * .35}" r="${r * .22}" fill="#fff" opacity=".28"/>`;
      s += `<path d="M20 18c0-6 2-10 5-13" stroke="${g1}" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M24 9c3-3 7-3 9-1-3 2-6 2-9 1z" fill="${g2}"/>`;
    } else if (k === "allium") {
      const c = /red|potato/.test(v.id) ? "#b4476a" : "#efe6cf";
      s += `<path d="M21 26C18 17 16 10 17 4M24 26V3M27 26c3-9 5-15 4-21" stroke="${g1}" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M24 44c-7 0-10.5-4.5-10.5-8.5 0-5 5.5-7 7-11.500h7c1.5 4.5 7 6.5 7 11.5 0 4-3.5 8.5-10.5 8.500z" fill="${c}" stroke="#b79f74" stroke-width="1"/><path d="M21 44l-1 2.500M24 44v3M27 44l1 2.5" stroke="#b79f74" stroke-width="1.1" stroke-linecap="round"/>`;
    } else if (k === "fern") {
      s += `<path d="M20 45V24c0-9 14-9 14 0 0 6-9 6-9 0 0-2 3-2 3 0" fill="none" stroke="${g1}" stroke-width="4" stroke-linecap="round"/><path d="M14 45V32c0-5 7-5 7 0" fill="none" stroke="${g2}" stroke-width="3" stroke-linecap="round"/>`;
    } else {
      s += `<path d="M24 43C11 37 8 22 12 9c9 5 14 17 12 34z" fill="${g1}"/><path d="M24 43c13-6 16-21 12-34-9 5-14 17-12 34z" fill="${g2}"/><path d="M24 43V17M24 30l-6-6M24 34l7-8" stroke="${gd}" stroke-width="1.4" stroke-linecap="round" fill="none"/>`;
    }
    if (v.sold === "seed") s += `<g fill="var(--seed)" stroke="var(--card2)" stroke-width="1"><ellipse cx="37" cy="40" rx="2.6" ry="3.6" transform="rotate(-24 37 40)"/><ellipse cx="43" cy="42.5" rx="2.4" ry="3.3" transform="rotate(18 43 42.5)"/><ellipse cx="40.5" cy="35" rx="2.2" ry="3" transform="rotate(8 40.5 35)"/></g>`;
    return s + "</g>";
  },
  generic() { return `<circle cx="24" cy="26" r="15" fill="var(--skin)"/><path d="M24 11c0-4 2-6 5-7" stroke="var(--skin-d)" stroke-width="2" fill="none" stroke-linecap="round"/>`; },
};
const ICON_FILE = v => {
  switch (v.fruit) {
    case "pawpaw": return "pawpaw"; case "asianpear": return "asian_pear"; case "fig": return "fig"; case "persimmon": return "persimmon";
    case "honeyberry": return "honeyberry"; case "kiwi": return "hardy_kiwi";
    case "grape": return { green: "green_grape", red: "red_grape" }[v.color] || "grape";
    case "raspberry": return { black: "black_raspberry", gold: "gold_raspberry", purple: "purple_raspberry" }[v.color] || "red_raspberry";
    case "apple": {
      const t = ((v.summary || "") + " " + (v.description || "")).toLowerCase(), n = (v.name || "").toLowerCase();
      if (v.color === "red") return /strip|streak|splash/.test(t) ? "striped_apple" : /dark|purpl|maroon|black|deep red|crimson/.test(t) ? "dark_red_apple" : /blush|pink|flush/.test(t) ? "pink_apple" : "apple";
      if (v.color) return { gold: "yellow_apple", green: "green_apple", russet: "russet_apple" }[v.color] || "apple";
      return /russet/.test(n) ? "russet_apple" : /gold|yellow/.test(n) ? "yellow_apple" : /green/.test(n) ? "green_apple" : /\bred\b/.test(n) ? "apple" : /black/.test(n) ? "dark_red_apple" : /pink/.test(n) ? "pink_apple" : "cut_apple";
    }
    case "gooseberry": return (v.tags || []).includes("Gooseberry × currant") ? "black_currant" : ({ green: "green_gooseberry", white: "green_gooseberry", yellow: "yellow_gooseberry", black: "black_gooseberry" }[v.color] || "red_gooseberry");
  }
  return null;
};
const fruitArt = (v, cut = true) => { const f = ICON_FILE(v); return f ? `<img class="fart${v.inStock === false ? " out" : ""}" src="img/fruit/${f}.webp" alt="" loading="lazy" decoding="async" width="96" height="96">` : `<svg viewBox="0 0 48 48" aria-hidden="true">${(ART[v.fruit] || ART.generic)(v, cut)}</svg>`; };

// ---------------------------------------------------------------- pricing (shared rules; see ROADMAP.md)
function shipping(n, price, l) {
  const r = n.shipping || { type: "estimate", low: 20, high: 40 };
  if (l.ship_est && r.type === "estimate") return { lo: l.ship_est[0], hi: l.ship_est[1], ok: false, how: "est" };
  switch (r.type) {
    case "flat": return { lo: r.amount, hi: r.amount, ok: true, how: "flat" };
    case "included": return { lo: 0, hi: 0, ok: true, how: "incl" };
    case "pickup": return { lo: 0, hi: 0, ok: true, how: "pickup" };
    case "percent": {
      if (price == null) return { lo: null, hi: null, ok: false, how: "pct" };
      const t = r.tiers.find(([max]) => price <= max) || r.tiers[r.tiers.length - 1];
      const v = Math.max(r.min || 0, Math.round(price * t[1] * 100) / 100) + (r.plus || 0); return { lo: v, hi: v, ok: true, how: "pct" };
    }
    case "table": {
      if (price == null) return { lo: null, hi: null, ok: false, how: "table" };
      const t = r.table.find(([max]) => price <= max); const v = t ? t[1] : Math.round(price * r.over_pct * 100) / 100;
      return { lo: v, hi: v, ok: true, how: "table" };
    }
    default: return { lo: r.low, hi: r.high, ok: false, how: "est" };
  }
}
// plant form: a listing's own "form" field wins; otherwise it is read from the size / notes text the nightly checks record
const FORMS = [["potted", "Live potted plant"], ["bareroot", "Bareroot"], ["scion", "Scion wood / cuttings"], ["liner", "Liner / plug / seedling"], ["tuber", "Tubers, bulbs & root cuttings"], ["seed", "Seeds"], ["unknown", "Form not stated"]];
function formOf(l) {
  if (l.form && FORMS.some(f => f[0] === l.form)) return l.form;
  const t = [l.sold_as, ...(l.notes || [])].filter(Boolean).join(" ").toLowerCase();
  const sa = String(l.sold_as || "").toLowerCase();
  if (/\bseeds\b|\bseed packets?\b|\bpackets?\b|\bpkt\b/.test(sa)) return "seed";
  if (/\btubers?\b|\bbulbs?\b|\bbulbils?\b|\brhizomes?\b|root cuttings?|\bbundle of roots\b/.test(sa)) return "tuber";
  if (/\bcrowns?\b|\bdivisions?\b/.test(sa)) return "bareroot";
  if (/scion|budwood|graft ?wood|cuttings?\b/.test(t)) return "scion";
  if (/\bliners?\b|\bplugs?\b|seedlings?|tissue[- ]culture|\b[2-4](\.\d)?\s?(-|\s)?(in\b|inch|"|”)|\bquart\b|starter/.test(t)) return "liner";
  if (/bare[- ]?root|\bbr\b|2-yr|dormant/.test(t)) return "bareroot";
  if (/gal(lon)?\b|container|\bpots?\b|potted|#\d/.test(t)) return "potted";
  // nothing on the listing: fall back to how the nursery describes its stock (only when it names exactly one form)
  const w = ((D.timing[l.nursery] || {}).why || "").toLowerCase(), br = /bare[- ]?root|dormant/.test(w), pt = /potted|container|\bpots?\b|greenhouse|1-gal/.test(w);
  if (br !== pt) return br ? "bareroot" : "potted";
  return "unknown";
}
const FORM_LABEL = Object.fromEntries(FORMS);
function priceOffer(l, nurseries) {
  const n = nurseries[l.nursery] || { name: l.nursery, shipping: {} };
  const s = shipping(n, l.price, l);
  const ok = s.ok && l.price_confirmed !== false && l.price != null;
  const lo = l.price == null || s.lo == null ? null : l.price + s.lo, hi = l.price == null || s.hi == null ? null : l.price + s.hi;
  // on sale: the nursery shows a marked-down price (was_price = its regular / compare-at price), or flags a sale without one
  const was = typeof l.was_price === "number" && l.price != null && l.was_price > l.price ? l.was_price : null;
  const sale = l.status === "in_stock" && (was != null || l.on_sale === true) ? { was, pct: was ? Math.round((1 - l.price / was) * 100) : null } : null;
  return { ...l, form: formOf(l), sale, n, ship: s, lo, hi, mid: lo == null ? null : (lo + hi) / 2, ok, pickup: s.how === "pickup" };
}

// ---------------------------------------------------------------- ship-to ZIP (data/shipping.json + a distance model; same as tools/shipping.py)
// The nightly data is priced for HOME_ZIP. For any other ZIP, localize() rewrites each nursery's rule before pricing:
// published regional rates pick the visitor's region, checkout-only estimates scale by carrier zone, and
// nurseries that won't ship to the visitor's state (or are pickup-only and far away) drop off the buyable board.
const HOME_ZIP = "08801";
const ZIP3 = [[5,5,"NY-NYC"],[6,9,"PR"],[10,27,"MA"],[28,29,"RI"],[30,38,"NH"],[39,49,"ME"],[50,54,"VT"],[55,55,"MA"],[56,59,"VT"],[60,69,"CT"],[70,89,"NJ"],[100,119,"NY-NYC"],[120,149,"NY-UP"],[150,168,"PA-W"],[169,196,"PA-E"],[197,199,"DE"],[200,205,"DC"],[206,219,"MD"],[220,246,"VA"],[247,268,"WV"],[270,289,"NC"],[290,299,"SC"],[300,319,"GA"],[320,329,"FL-N"],[330,349,"FL-S"],[350,369,"AL"],[370,385,"TN"],[386,397,"MS"],[398,399,"GA"],[400,427,"KY"],[430,459,"OH"],[460,479,"IN"],[480,499,"MI"],[500,528,"IA"],[530,549,"WI"],[550,567,"MN"],[569,569,"DC"],[570,577,"SD"],[580,588,"ND"],[590,599,"MT"],[600,629,"IL"],[630,658,"MO"],[660,679,"KS"],[680,693,"NE"],[700,714,"LA"],[716,729,"AR"],[730,732,"OK"],[733,733,"TX-C"],[734,749,"OK"],[750,769,"TX-N"],[770,779,"TX-H"],[780,789,"TX-C"],[790,799,"TX-W"],[800,816,"CO"],[820,831,"WY"],[832,838,"ID"],[840,847,"UT"],[850,865,"AZ"],[870,884,"NM"],[885,885,"TX-W"],[889,898,"NV"],[900,935,"CA-S"],[936,961,"CA-N"],[967,968,"HI"],[970,976,"OR-W"],[977,979,"OR-E"],[980,986,"WA-W"],[988,994,"WA-E"],[995,999,"AK"]];
const CENTRE = {"AL":[33.0,-86.8],"AK":[61.2,-149.9],"AZ":[33.5,-111.9],"AR":[35.0,-92.4],"CA-N":[38.0,-121.6],"CA-S":[34.1,-117.9],"CO":[39.7,-105.0],"CT":[41.6,-72.7],"DE":[39.2,-75.6],"DC":[38.9,-77.0],"FL-N":[29.8,-82.5],"FL-S":[27.0,-81.0],"GA":[33.3,-84.0],"HI":[21.3,-157.8],"ID":[43.8,-115.6],"IL":[41.2,-88.6],"IN":[39.9,-86.3],"IA":[41.9,-93.4],"KS":[38.5,-97.0],"KY":[37.8,-85.3],"LA":[30.8,-91.6],"ME":[44.4,-69.8],"MD":[39.1,-76.8],"MA":[42.3,-71.6],"MI":[42.8,-84.4],"MN":[45.3,-93.6],"MS":[32.6,-89.7],"MO":[38.4,-92.2],"MT":[46.6,-110.5],"NE":[41.0,-97.2],"NV":[36.6,-115.5],"NH":[43.2,-71.5],"NJ":[40.4,-74.5],"NM":[34.8,-106.4],"NY-NYC":[40.8,-73.9],"NY-UP":[42.9,-75.8],"NC":[35.6,-79.5],"ND":[47.2,-99.0],"OH":[40.4,-82.7],"OK":[35.6,-96.9],"OR-W":[44.9,-122.9],"OR-E":[44.2,-119.5],"PA-E":[40.4,-76.0],"PA-W":[40.6,-79.6],"PR":[18.3,-66.4],"RI":[41.8,-71.4],"SC":[34.0,-81.0],"SD":[44.0,-98.9],"TN":[35.8,-86.4],"TX-N":[32.7,-96.8],"TX-H":[29.8,-95.4],"TX-C":[29.9,-97.9],"TX-W":[32.0,-102.0],"UT":[40.6,-111.9],"VT":[44.3,-72.8],"VA":[37.8,-77.9],"WA-W":[47.4,-122.3],"WA-E":[47.2,-118.6],"WV":[38.6,-80.9],"WI":[43.9,-89.2],"WY":[42.6,-107.3]};
const STATE_REGION = {"NY":"NY-UP","PA":"PA-E","FL":"FL-N","TX":"TX-N","CA":"CA-N","OR":"OR-W","WA":"WA-W"};
const FACTOR = {"2":1.0,"3":1.1,"4":1.2,"5":1.367,"6":1.533,"7":1.667,"8":1.833,"9":3.167};
const ZONE_MILES = [[50, 1], [150, 2], [300, 3], [600, 4], [1000, 5], [1400, 6], [1800, 7]];
const regionOfZip = z => { const p = parseInt(String(z || "").slice(0, 3), 10); if (isNaN(p)) return null; const r = ZIP3.find(([a, b]) => p >= a && p <= b); return r ? r[2] : null; };
const stateOf = r => r ? r.split("-")[0] : null;
const regionOfState = st => STATE_REGION[st] || (CENTRE[st] ? st : null);
function miles(a, b) {
  const R = x => x * Math.PI / 180, [la1, lo1] = CENTRE[a], [la2, lo2] = CENTRE[b];
  const h = Math.sin(R(la2 - la1) / 2) ** 2 + Math.cos(R(la1)) * Math.cos(R(la2)) * Math.sin(R(lo2 - lo1) / 2) ** 2;
  return 3959 * 2 * Math.asin(Math.sqrt(h));
}
function zoneOf(o, d) {
  if (!o || !d) return 5;
  if (["AK", "HI", "PR"].includes(stateOf(d)) && stateOf(o) !== stateOf(d)) return 9;
  if (o === d) return 2;
  const m = miles(o, d);
  for (const [lim, z] of ZONE_MILES) if (m <= lim) return Math.max(z, 2);
  return 8;
}
const validZip = z => /^\d{5}$/.test(z) && !!regionOfZip(z);
function boardRule(sub, old, f, hint) {
  switch (sub?.type) {
    case "percent": return { type: "percent", confirmed: true, tiers: sub.tiers, min: sub.min || 0, plus: sub.flat_plus || sub.plus || 0 };
    case "table": return sub.basis === "items" ? { type: "flat", confirmed: true, amount: sub.table[0][1] } : { type: "table", confirmed: true, table: sub.table, over_pct: sub.over_pct ?? 0 };
    case "flat": return { type: "flat", confirmed: true, amount: sub.amount };
    case "included": return { type: "included", confirmed: true };
    case "per_item": return { type: "flat", confirmed: true, amount: sub.first_item };
    default: return scaleEst(old?.type === "estimate" ? old : { type: "estimate", low: 16, high: 25 }, f, hint);
  }
}
function scaleEst(r, f, hint) {
  let lo = r.low * f, hi = r.high * f;
  if (hint) { lo = Math.min(Math.max(lo, hint[0]), hint[1]); hi = Math.min(Math.max(hi, hint[0]), hint[1]); }
  return { ...r, type: "estimate", confirmed: false, low: Math.round(lo), high: Math.round(hi) };
}
function localize(fruit, fd) {
  if (D.shipTo === HOME_ZIP) return;
  const dr = D.shipRegion, ds = stateOf(dr), hr = regionOfZip(HOME_ZIP);
  const N = {};
  for (const n of fd.nurseries || []) {
    N[n.id] = n;
    const rec = D.ship[n.id], sf = rec?.ship_from || {};
    const o = sf.zip ? regionOfZip(sf.zip) : regionOfState(sf.state || n.state);
    const z = zoneOf(o, dr), f = FACTOR[z] / FACTOR[zoneOf(o, hr)];
    const excl = new Set([...(rec?.excluded_states || []), ...(rec?.excluded_by_fruit?.[fruit.id] || []), ...(n.excluded_states || [])]);
    n._blocked = !!ds && (excl.has(ds) || (["AK", "HI", "PR"].includes(ds) && !!rec?.lower48_only));
    const r = n.shipping || {}, rr = rec?.rule, hint = rr?.range_hint;
    if (r.type === "pickup") { n._far = !o || z >= 3; continue; }
    if (rr?.type === "region") {
      const g = rr.regions.find(x => (x.states || []).includes(ds)) || rr.regions.find(x => !x.states?.length || x.states[0] === "*");
      n.shipping = g ? boardRule(g.rule, r, f, hint) : rr.else ? boardRule(rr.else, r, f, hint) : scaleEst({ low: 16, high: 25 }, f);
    } else if (r.type === "estimate") { n.shipping = scaleEst(r, f, hint); n._f = f; }
  }
  for (const l of fd.listings) {
    const n = N[l.nursery]; if (!n) continue;
    if (l.status === "no_ship" && !n._blocked) l.status = "in_stock";
    else if (l.status === "in_stock" && n._blocked) l.status = "no_ship";
    if (l.status === "in_stock" && n._far) l.status = "far_pickup";
    if (l.ship_est && n._f) l.ship_est = l.ship_est.map(x => Math.round(x * n._f));
  }
  D.blocked += (fd.nurseries || []).filter(n => n._blocked && fd.listings.some(l => l.nursery === n.id && l.status === "no_ship")).length;
}
function initZipUI() {
  const btn = $("#zipBtn"), form = $("#zipForm"), inp = $("#zipIn"), msg = $("#zipMsg");
  const tip = msg.textContent;
  const open = on => { form.hidden = !on; btn.setAttribute("aria-expanded", on); if (on) { inp.value = D.shipTo; msg.textContent = tip; msg.className = ""; inp.select(); inp.focus(); } };
  btn.addEventListener("click", () => open(form.hidden));
  inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 5); });
  const go = z => { store.set("rfd.zip", z); location.reload(); };
  form.addEventListener("submit", e => {
    e.preventDefault(); const z = inp.value.trim();
    if (!validZip(z)) { msg.textContent = "That doesn't look like a US ZIP code. Use 5 digits, like 98101."; msg.className = "err"; inp.focus(); return; }
    if (z === D.shipTo) return open(false);
    msg.textContent = "Repricing for " + z + "…"; msg.className = ""; go(z);
  });
  
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !form.hidden) { open(false); btn.focus(); } });
  document.addEventListener("click", e => { if (!form.hidden && !e.target.closest(".zipwrap")) open(false); });
}

// hero ZIP field: the same saved setting as the header's "Deliver to" box
function heroZipGo() {
  const inp = $("#heroZip"), msg = $("#heroZipMsg"); if (!inp) return;
  const z = inp.value.trim();
  if (!validZip(z)) { inp.setAttribute("aria-invalid", "true"); msg.textContent = "Use a 5-digit US ZIP code, like 98101."; msg.className = "hzip-msg err"; inp.focus(); return; }
  if (z === D.shipTo) { msg.textContent = ""; return; }
  msg.textContent = "Repricing for " + z + "…"; msg.className = "hzip-msg";
  store.set("rfd.zip", z); location.reload();
}
document.addEventListener("input", e => { if (e.target.id === "heroZip") { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 5); e.target.removeAttribute("aria-invalid"); e.target.closest(".hzip")?.classList.toggle("dirty", e.target.value !== D.shipTo); } });
document.addEventListener("keydown", e => { if (e.target.id === "heroZip" && e.key === "Enter") { e.preventDefault(); heroZipGo(); } });
document.addEventListener("click", e => { if (e.target.closest?.("[data-herozip]")) { e.preventDefault(); heroZipGo(); } });

// ---------------------------------------------------------------- state
// every variety is keyed "<fruit>.<variety id>" so two fruits can never collide
const D = { fruits: [], meta: {}, files: {}, all: [], byKey: {}, ship: {}, blocked: 0, timing: {} };
const S = { fruit: "all", q: "", f: new Set(store.get("rfd.filters", []).filter(k => k !== "notmine")), forms: new Set(store.get("rfd.forms", [])), sort: store.get("rfd.sort", "deal"), open: null, starred: new Set(store.get("rfd.starred2", [])), targets: store.get("rfd.targets", {}) || {}, statusOpen: !!store.get("rfd.statusOpen", false) };
S.need = new Set(); S.cmp = (store.get("rfd.cmp", []) || []).filter(Boolean).slice(0, 3); S.spin = null; S.spun = false; S.vkey = null;
const FILTERS = [
  ["watched", "★ Watching"], ["confirmed", "Confirmed total"], ["award", "Award winners"], ["pedigree", "Famous breeder / university"],
  ["budget", "Budget price"], ["new", "New this week"], ["shipsnow", "Ships to you"], ["drops", "Price drops"], ["sale", "On sale"],
];

// A price check sometimes saves a note as plain text instead of a list; accept both so one odd entry can't blank the page.
const asList = x => Array.isArray(x) ? x : x == null || x === "" ? [] : [String(x)];
function prepare(fruit, fd) {
  fd.varieties = fd.varieties || []; fd.listings = fd.listings || [];
  for (const o of [...fd.varieties, ...fd.listings, ...(fd.nurseries || [])]) { if (o.notes != null) o.notes = asList(o.notes); }
  for (const v of fd.varieties) { for (const k of ["aliases", "awards", "tags"]) if (v[k] != null) v[k] = asList(v[k]); }
  const today = fd.last_run?.date || fd.updated;
  // when prices were really checked: the median last_checked of in-stock listings (a catalog run adds varieties but checks no prices)
  const ckd = fd.listings.filter(l => l.status === "in_stock" && l.last_checked).map(l => l.last_checked).sort();
  const checked = ckd.length ? ckd[Math.floor(ckd.length / 2)] : null;
  const nurseries = Object.fromEntries((fd.nurseries || []).map(n => [n.id, n]));
  const vs = fd.varieties.map(v => ({ ...v, fruit: fruit.id, F: fruit, key: `${fruit.id}.${v.id}`, offers: [], out: [] }));
  const byId = Object.fromEntries(vs.map(v => [v.id, v]));
  for (const l of fd.listings) {
    const v = byId[l.variety]; if (!v) continue;
    (l.status === "in_stock" ? v.offers : v.out).push(priceOffer(l, nurseries));
  }
  // a price far below what other sellers charge is usually a tiny size (liner, plug) or a misread page; a nursery whose
  // pages haven't shown a readable price for two or more nights may be out of date. Neither ranks as a deal.
  for (const v of vs) {
    const all = [...v.offers, ...v.out];
    for (const o of all) {
      const others = all.filter(x => x !== o && x.price != null).map(x => x.price).sort((a, b) => a - b), k = others.length;
      const med = k >= 2 ? (k % 2 ? others[(k - 1) / 2] : (others[k / 2 - 1] + others[k / 2]) / 2) : null;
      if (o.price != null && med && o.price < 0.3 * med && o.price < 0.5 * others[1]) o.suspect = `Much cheaper than other sellers (typically ${money(Math.round(med))}): usually a small size such as a liner or plug, or a misread price. Check the size before ordering.`;
      const u = o.n?.unreadable;
      if (!o.suspect && u && (u.nights || 0) >= 2) o.suspect = `${o.n.name}'s page hasn't shown a readable price since ${fmtDate(u.since)}, so this price may be out of date.`;
    }
  }
  const mids = {};
  for (const v of vs) {
    v.offers.sort((a, b) => (!!a.suspect - !!b.suspect) || (a.mid ?? 1e9) - (b.mid ?? 1e9) || (b.ok - a.ok));
    v.best = v.offers[0] || null;
    v.inStock = v.offers.length > 0;
    v.newest = v.offers.map(o => o.first_seen).sort().pop();
    v.fresh = v.offers.some(o => o.first_seen && daysBetween(o.first_seen, today) <= 3);
    if (v.best?.mid != null) (mids[v.sold || ""] ||= []).push(v.best.mid);
    v.lastSeen = v.out.filter(o => o.price != null).sort((a, b) => a.price - b.price)[0] || null;
  }
  const medians = {};
  for (const [g, a] of Object.entries(mids)) { a.sort((x, y) => x - y); medians[g] = a[Math.floor(a.length / 2)]; }
  const allMids = Object.values(mids).flat().sort((a, b) => a - b);
  for (const v of vs) {
    if (!v.best) { v.score = -1; v.why = []; continue; }
    const median = medians[v.sold || ""] || 50;
    const b = v.best, next = v.offers.slice(1).find(o => o.mid != null);
    v.vsFruit = median - b.mid;
    v.savings = next ? Math.max(0, next.mid - b.mid) : 0;
    let s = 35 + clamp(v.vsFruit / median, -0.5, 0.5) * 60 + (next ? clamp(v.savings / b.mid, 0, 0.5) * 30 : 0);
    if (b.ok) s += 12; if (b.price_confirmed === false) s -= 15; if (b.suspect) s -= 25; if (b.sale) s += 5;
    if (v.awards?.length) s += 8; if (v.breeder) s += 4; if (v.fresh) s += 4;
    if (v.offers.length === 1) s += 3;   // one seller: scarce
    if (b.pickup) s -= 8;                // needs a drive
    if (v.sex === "male") s -= 12;      // pollinator: useful, but not a headline deal
    v.score = Math.round(clamp(s, 1, 99));
    v.why = [];
    if (b.sale && !b.suspect) v.why.push(b.sale.was ? `On sale, ${money(Math.round(b.sale.was - b.price))} off` : "On sale");
    if (b.suspect) v.why.push("Check price");
    else if (b.ok) v.why.push(b.pickup ? "Firm price, no shipping" : "Price + shipping confirmed");
    if (next && v.savings >= 3) v.why.push(`${money(Math.round(v.savings))} less than the next seller`);
    else if (v.vsFruit >= 5) v.why.push(`${money(Math.round(v.vsFruit))} under the typical ${money(Math.round(median))}`);
    if (v.awards?.length) v.why.push("Award winner");
    if (v.offers.length === 1) v.why.push("Only 1 seller");
  }
  const liveVs = vs.filter(v => v.inStock);
  D.meta[fruit.id] = { fd, median: allMids[Math.floor(allMids.length / 2)] || 50, today, checked, nurseries, allFresh: liveVs.length > 5 && liveVs.every(v => v.fresh) };
  return vs;
}

// ---------------------------------------------------------------- render bits
const fruitChip = v => `<span class="b fruit">${esc(v.F.name)}</span>`;
function badges(v, compact) {
  const out = [];
  if (compact !== "nofruit") { const fc = fruitChip(v); if (fc) out.push(fc); }
  if (owns(v.key)) out.push(`<span class="b own">${ICON.grower}In your garden</span>`);
  for (const a of v.awards || []) out.push(`<span class="b award" data-tip="${esc(a)}">${ICON.award}${compact ? "Award" : esc(a.length > 34 ? "Award winner" : a)}</span>`);
  if (v.breeder) {
    const uni = v.breeder.kind === "university", short = v.breeder.short || (uni && /Kentucky State/.test(v.breeder.name) ? "KSU" : uni && /Cornell/.test(v.breeder.name) ? "Cornell" : v.breeder.name);
    out.push(`<span class="b ${uni ? "school" : "grower"}" data-tip="${esc((uni ? "University release: " : "Breeder: ") + v.breeder.name)}">${uni ? ICON.school : ICON.grower}${esc(compact ? short : v.breeder.name)}</span>`);
  }
  for (const t of v.tags || []) out.push(`<span class="b plain">${esc(t)}</span>`);
  if (v.fresh) out.push(`<span class="b new">New seller ${fmtDate(v.newest)}</span>`);
  const so = v.best?.sale ? v.best : v.offers.find(o => o.sale);
  if (so) out.push(`<span class="b sale" data-tip="${esc(`${so.n.name} has it on sale${so.sale.was ? `: ${money(so.price)}, regularly ${money(so.sale.was)}` : ""}`)}">${ICON.tag}${so.sale.pct ? `On sale −${so.sale.pct}%` : "On sale"}${!compact && so !== v.best ? ` at ${esc(so.n.name)}` : ""}</span>`);
  if (compact !== "nofruit" && v.inStock) out.push(...priceBadges(v, compact));
  return out.length ? `<div class="bd">${out.join("")}</div>` : "";
}
const totalHTML = o => o.lo == null ? `<span class="total t-est">call</span>` : `<span class="total ${o.ok ? "t-ok" : "t-est"}">${o.ok ? "" : "~"}${moneyR(o.lo, o.hi)}${o.price_confirmed === false ? "†" : ""}</span>`;
function shipLabel(o) {
  const s = o.ship;
  if (s.how === "pickup") return `<span class="flag pick">Pickup only</span>`;
  if (s.how === "incl") return `<span class="money">$0</span> <span class="flag ok">included</span>`;
  if (s.lo == null) return "—";
  return `<span class="money">${s.ok ? "" : "~"}${moneyR(s.lo, s.hi)}</span> <span class="flag ${s.ok ? "ok" : "est"}">${s.ok ? "published" : "estimate"}</span>`;
}
const STATUS = { sold_out: "Sold out", unconfirmed: "Unconfirmed", season_closed: "Season closed", in_stock: "In stock", no_ship: "Doesn't ship to NJ", far_pickup: "Pickup only, far away" };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// ship timing (data/ship_timing.json): is a late-fall arrival in zone 6b/7a OK from this nursery?
const TIMING = { safe: "Safe timing", ask: "Pick ship date", risky: "Ships any season", unknown: "Timing unknown" };
const timing = o => o.form === "seed" ? { t: "safe", why: "Seed packets ship in any season." } : D.timing[o.nursery] || { t: "unknown", why: "No shipping season on file for this nursery." };
const safeShip = o => !o.pickup && timing(o).t === "safe";
const safeMode = () => S.f.has("shipsnow") && D.shipTo === HOME_ZIP;
const shownOffers = v => safeMode() ? [...v.offers.filter(safeShip), ...v.offers.filter(o => !safeShip(o))] : v.offers;
const timingHTML = o => { if (o.pickup || D.shipTo !== HOME_ZIP) return ""; const t = timing(o); return `<span class="tm"><span class="flag tm-${esc(t.t)}">${esc(TIMING[t.t] || t.t)}</span>${esc(t.why)}</span>`; };

const unitOf = v => v.sold === "seed" ? "packet" : v.crop ? "item" : (v.F.unit || "plant");
function breakdown(o, unit) {
  const s = o.ship, p = o.price == null ? "Price not listed" : `${o.price_from ? "from " : ""}${money(o.price)} ${unit || "plant"}`;
  if (s.how === "pickup") return `${p}, pickup only`;
  if (s.how === "incl") return `${p}, shipping included`;
  if (s.lo == null) return `${p} + shipping (not listed)`;
  return `${p} + ${s.ok ? "" : "~"}${moneyR(s.lo, s.hi)} shipping`;
}
function dealCard(v) {
  const b = v.best;
  return `<div class="deal" role="button" tabindex="0" data-open="${v.key}" aria-label="${esc(v.name)}: see sellers and details">
    <span class="art">${fruitArt(v)}</span>
    <span class="dmain"><span class="nm">${esc(v.name)}</span>
      <span class="where">${S.fruit === "all" ? esc(v.F.name) + " · " : ""}${esc(b.n.name)}</span></span>
    <span class="price-row">${totalHTML(b)}<span class="breakdown">${esc(breakdown(b, unitOf(v)))}</span></span>
    <span class="why">${esc(v.why.slice(0, 2).join(" · ") || "Lowest delivered price for this variety")}</span>
    ${wagonBtn(v, "icon")}
  </div>`;
}

function alertHTML(v) {
  if (!SYNC.on) return "";
  const t = S.targets[v.key], on = S.starred.has(v.key);
  return `<form class="alertset" data-alertform="${v.key}">
    <label>${ICON.bell} Alert me under $<input name="t" type="number" min="1" step="0.01" inputmode="decimal" value="${t ?? ""}" placeholder="price" aria-label="Alert price for ${esc(v.name)}"></label>
    <button type="submit">${t != null ? "Update" : "Set alert"}</button>${t != null ? `<button type="button" class="lnk" data-alertclear="${v.key}">Remove</button>` : ""}
    <span class="hint">${t != null ? `You'll get a notification when the lowest ${esc(v.F.unit || "plant")} price drops under ${money(t)}${on ? ", or when it's back in stock" : ""}.` : on ? "Watching: you'll get a notification when it's back in stock or a new seller lists it." : "Setting a price also watches it."}</span>
  </form>`;
}

function starBtn(v) {
  const on = S.starred.has(v.key);
  return `<button class="pill" data-star="${v.key}" aria-pressed="${on}">${on ? ICON.star : ICON.starO}${on ? "Watching" : "Watch"}</button>`;
}

const rowTotal = o => o.lo != null && !o.ok && o.hi - o.lo >= 1 ? `<span class="total t-est">about ${money(Math.round(o.mid))}${o.price_confirmed === false ? "†" : ""}</span>` : totalHTML(o);
function rowBadges(v) {
  const ident = [], out = [];
  if (S.fruit === "all") ident.push(fruitChip(v));
  if (v.crop) { if (v.named) ident.push(`<span class="b plain">${esc(v.crop_name)}</span>`); if (v.sold === "seed") ident.push(`<span class="b plain">Seeds</span>`); }
  // one status badge per row, most useful first: on sale, price news, award, new seller
  const so = v.best?.sale ? v.best : v.offers.find(o => o.sale);
  if (so) out.push(`<span class="b sale" data-tip="${esc(`${so.n.name} has it on sale${so.sale.was ? `: ${money(so.price)}, regularly ${money(so.sale.was)}` : ""}`)}">${ICON.tag}${so.sale.pct ? `On sale −${so.sale.pct}%` : "On sale"}</span>`);
  out.push(...priceBadges(v, true).slice(0, 1));
  if (v.awards?.length) out.push(`<span class="b award" data-tip="${esc(v.awards.join("; "))}">${ICON.award}Award winner</span>`);
  if (v.fresh && !D.meta[v.fruit]?.allFresh) out.push(`<span class="b new">New seller</span>`);
  const all = [...ident, ...out.slice(0, 1)];
  return all.length ? `<div class="bd">${all.join("")}</div>` : "";
}
function rowHTML(v) {
  const b = (safeMode() && v.offers.find(safeShip)) || v.best, open = S.open === v.key, n = v.offers.length;
  return `<div class="row${open ? " open" : ""}" id="${v.key}">
    <div class="rh" role="button" tabindex="0" aria-expanded="${open}" data-toggle="${v.key}">
      <span class="art">${fruitArt(v)}</span>
      <span class="rmain"><span class="nm">${esc(v.name)}${S.starred.has(v.key) ? `<span class="starred" title="On your watch list">${ICON.star}</span>` : ""}${inWagon(v.key) ? `<span class="b sale">In wagon</span>` : ""}</span>
        <span class="sm">${esc(v.summary)}</span>
        ${rowBadges(v)}</span>
      <span class="best">${rowTotal(b)}<small>${b.pickup ? "pickup only" : "delivered"} · ${n} seller${n > 1 ? "s" : ""}</small>${b.suspect ? `<small class="warn">check price</small>` : ""}</span>
      ${ICON.chev}
    </div>
    ${open ? detailHTML(v) : ""}
  </div>`;
}

const goURL = o => !!o?.url && /^https?:\/\//i.test(o.url);
function offerHTML(o, best, unit) {
  const meta = [o.n.location, o.n.distance, o.form && o.form !== "unknown" ? FORM_LABEL[o.form] : "", o.sold_as ? `sold as “${o.sold_as}”` : "", o.ships].filter(Boolean).join(" · ");
  const flags = [];
  if (o.sale) flags.push(`<span class="flag sale">On sale${o.sale.was ? ` · was ${money(o.sale.was)}` : ""}</span>`);
  if (o.suspect) flags.push(`<span class="flag chk">Check price</span>${tip(o.suspect)}`);
  if (o.price_confirmed === false) flags.push(`<span class="flag est">Unconfirmed</span>${tip("unconf")}`);
  else if (!o.ok && !o.pickup && o.lo != null) flags.push(`<span class="flag est">Shipping estimated</span>${tip("est")}`);
  if (o.price_from) flags.push(`<span class="flag out">Smallest size</span>${tip("from")}`);
  return `<div class="offer${best ? " is-best" : ""}">
    <div class="o-main">${best ? `<span class="o-tag">Lowest delivered price</span>` : ""}
      <span class="n">${esc(o.n.name)}</span>
      ${meta ? `<span class="loc">${esc(meta)}</span>` : ""}${timingHTML(o)}${o.last_checked ? `<span class="o-chk">Price checked ${fmtDate(o.last_checked)}</span>` : ""}</div>
    <div class="o-price">${o.lo == null ? `<span class="total t-est">Ask seller</span>` : `<span class="total ${o.ok ? "t-ok" : "t-est"}">${o.ok ? "" : "~"}${moneyR(o.lo, o.hi)}</span>`}
      <small>${esc(breakdown(o, unit))}</small>
      ${flags.length ? `<span class="fl">${flags.join("")}</span>` : ""}
      ${o.url ? `<a class="o-go" ${outA(o)}>View at nursery ↗</a>${paidTag(o)}` : ""}</div>
  </div>`;
}
function detailHTML(v) {
  const unit = unitOf(v);
  const facts = [];
  if (v.breeder) facts.push(`<span>${v.breeder.kind === "university" ? "University" : "Breeder"}: <b>${esc(v.breeder.name)}</b></span>`);
  if (v.aliases?.length) facts.push(`<span>Also sold as: <b>${esc(v.aliases.join(", "))}</b></span>`);
  for (const a of v.awards || []) facts.push(`<span>Award: <b>${esc(a)}</b></span>`);
  for (const t of v.tags || []) facts.push(`<span><b>${esc(t)}</b></span>`);
  const offers = shownOffers(v), all = S.allOffers === v.key || offers.length <= 4, shown = all ? offers : offers.slice(0, 3);
  const notes = [...new Set([...(v.notes || []), ...v.offers.flatMap(o => [...(o.notes || []), o.n.caveat ? `${o.n.name}: ${o.n.caveat}` : "", o.n.note ? `${o.n.name}: ${o.n.note}` : ""])].filter(Boolean))];
  const out = v.out.map(o => `<a ${outA(o)}>${esc(o.n.name)} · ${esc(STATUS[o.status] || o.status)}${o.price != null ? " · " + money(o.price) : ""}${isPaid(o) ? " · Paid link" : ""}</a>`).join("");
  return `<div class="rb">
    <p class="desc">${esc(v.description)}</p>
    ${facts.length ? `<div class="facts">${facts.join("")}</div>` : ""}
    <div class="acts">${wagonBtn(v, "big")}${starBtn(v)}${tip("watch")}${v.ph ? `<button class="pill" data-hist="${v.key}">${ICON_CHART}Price history</button>` : ""}</div>
    ${alertHTML(v)}
    ${offers.length ? `<div class="subh">Where to buy · ${offers.length} seller${offers.length > 1 ? "s" : ""}, cheapest first${tip("delivered")}</div>
      <div class="sellers-list">${shown.map((o, i) => offerHTML(o, i === 0, unit)).join("")}</div>
      ${all ? "" : `<button class="morebtn" data-alloffers="${v.key}">Show all ${offers.length} sellers</button>`}` : ""}
    ${notes.length ? `<details class="fold"><summary>Notes on sizes and sellers (${notes.length})</summary><ul>${notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></details>` : ""}
    ${v.out.length ? `<details class="fold"><summary>Sold out at ${v.out.length} other seller${v.out.length > 1 ? "s" : ""}</summary><div class="oos">${out}</div></details>` : ""}
  </div>`;
}

function watchCard(v) {
  const ls = v.lastSeen;
  const where = v.out.length ? `Listed by ${v.out.length} seller${v.out.length > 1 ? "s" : ""}` : "No sellers yet";
  return `<div class="wc" id="${v.key}">
    <span class="art">${fruitArt(v, false)}</span>
    <span class="nm">${esc(v.name)}${starBtn(v)}</span>
    <span class="sm">${S.fruit === "all" ? esc(v.F.name) + " · " : ""}${esc(v.summary)}</span>
    ${SYNC.on ? `<span style="grid-column:2">${alertHTML(v)}</span>` : ""}
    <span class="last" style="grid-column:2">${where}${ls ? ` · last price <b>${money(ls.price)}</b> at ${esc(ls.n.name)}` : ""}</span>
    ${v.out.length ? `<details style="grid-column:2"><summary style="font-size:12px;color:var(--link);cursor:pointer">Where it's listed</summary>
      <div class="oos" style="margin-top:6px">${v.out.map(o => `<a ${outA(o)}>${esc(o.n.name)} · ${esc(STATUS[o.status] || o.status)}${o.price != null ? " · " + money(o.price) : ""}</a>`).join("")}</div></details>` : ""}
  </div>`;
}


// ---------------------------------------------------------------- wagon (cart): plan the cheapest set of orders
const WAGON_SVG = '<svg viewBox="0 0 30 23" fill="none" aria-hidden="true"><path d="M2.5 6.5h18.5l-2.2 9.2H4.7z" fill="currentColor"/><path d="M5.5 9.5h13M6 12.5h12" stroke="var(--hdr)" stroke-opacity=".35" stroke-width="1"/><path d="M21 6.5l6.5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="7.5" cy="19" r="3" fill="currentColor" stroke="var(--card)" stroke-width="1.2"/><circle cx="16.5" cy="19" r="3" fill="currentColor" stroke="var(--card)" stroke-width="1.2"/></svg>';
// Coupon snapshot: codes reported on coupon sites (WeThrift, SimplyCodes, DontPayFull), not verified. data/coupons.json, if a nightly run adds one, replaces this.
let COUPONS = { checked: null, stores: {} };   // unverified coupon codes were removed before the public launch
const W = { items: store.get("rfd.wagon", []).filter(i => i && i.key) };
S.view = "board"; S.plan = store.get("rfd.wagon.plan", "cheapest"); S.pickup = store.get("rfd.wagon.pickup", false);
const inWagon = k => W.items.some(i => i.key === k);
const wagonCount = () => W.items.reduce((s, i) => s + (i.qty || 1), 0);
function updateWagonBtn(bump) {
  const n = wagonCount();
  for (const b of document.querySelectorAll("#wagonBtn,#wagonTop")) {
    const ct = b.querySelector(".ct");
    ct.textContent = n; ct.dataset.n = n;
    b.setAttribute("aria-label", `Wagon, ${n} plant${n === 1 ? "" : "s"}`);
    if (S.view === "wagon") b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    if (bump) { b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump"); }
  }
}
function saveWagon(bump) { store.set("rfd.wagon", W.items); updateWagonBtn(bump); }
function wagonToggle(k) {
  if (inWagon(k)) W.items = W.items.filter(i => i.key !== k);
  else W.items.push({ key: k, qty: 1, lock: null });
  saveWagon(inWagon(k));
}
function wagonBtn(v, kind) {
  if (!v.inStock) return "";
  const on = inWagon(v.key), lab = `${on ? "Remove" : "Add"} ${v.name} ${on ? "from" : "to"} wagon`;
  if (kind === "icon") return `<button class="wadd" data-wagon="${v.key}" aria-pressed="${on}" aria-label="${esc(lab)}" title="${on ? "In your wagon. Tap to remove." : "Add to your wagon (shopping list)"}">${WAGON_SVG}${on ? "Added" : "Add"}</button>`;
  return `<button class="wadd${kind === "big" ? " big" : ""}" data-wagon="${v.key}" aria-pressed="${on}" aria-label="${esc(lab)}">${WAGON_SVG}${on ? "In your wagon" : "Add to wagon"}</button>`;
}

// one "store" per nursery name, so the same business listed under two ids still counts as one order
const gidOf = n => String(n.name || n.id).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const originOf = u => { try { return new URL(u).origin; } catch { return u || ""; } };
function buildGroups() {
  D.groups = {};
  for (const f of D.fruits) {
    const m = D.meta[f.id]; if (!m) continue;
    for (const n of Object.values(m.nurseries)) {
      const g = D.groups[gidOf(n)] ||= { id: gidOf(n), name: n.name, location: n.location, home: originOf(n.url), domain: hostOf(n.url), phone: n.phone, rules: [], notes: new Set() };
      g.rules.push(n.shipping || { type: "estimate", low: 20, high: 40 });
      if (n.caveat) g.notes.add(n.caveat);
      if (!g.phone && n.phone) g.phone = n.phone;
    }
  }
  for (const g of Object.values(D.groups)) {
    g.rule = g.rules.find(r => r.confirmed && ["flat", "percent", "table", "included"].includes(r.type))
      || g.rules.filter(r => r.type === "estimate").sort((a, b) => (b.high || 0) - (a.high || 0))[0]
      || g.rules[0];
  }
}
const groupOf = gid => D.groups[gid.replace(/#pickup$/, "")] || { name: gid, rule: { type: "estimate", low: 20, high: 40 }, notes: new Set() };

// buyable options for one wagon line, cheapest listing per store
function lineOptions(it) {
  const v = D.byKey[it.key];
  if (!v) return { v: null, opts: [], all: [] };
  const byG = {};
  for (const o of v.offers) {
    if (o.price == null) continue;
    const gid = gidOf(o.n) + (o.pickup ? "#pickup" : "");
    if (!byG[gid] || o.price < byG[gid].price) byG[gid] = { gid, o, price: o.price };
  }
  const all = Object.values(byG).sort((a, b) => a.price - b.price);
  let opts = all;
  if (it.lock && byG[it.lock]) opts = [byG[it.lock]];
  else if (!S.pickup && all.some(x => !x.o.pickup)) opts = all.filter(x => !x.o.pickup);
  return { v, opts, all };
}

// shipping for everything going in one box from one store
function boxShip(gid, lines) {
  const sub = lines.reduce((s, l) => s + l.price * l.qty, 0), units = lines.reduce((s, l) => s + l.qty, 0);
  if (gid.endsWith("#pickup")) return { lo: 0, hi: 0, ok: true, how: "pickup", sub };
  const r = groupOf(gid).rule || {};
  switch (r.type) {
    case "flat": return { lo: r.amount, hi: r.amount, ok: true, how: "flat", sub };
    case "included": return { lo: 0, hi: 0, ok: true, how: "incl", sub };
    case "percent": { const t = r.tiers.find(([m]) => sub <= m) || r.tiers[r.tiers.length - 1]; const v = Math.max(r.min || 0, Math.round(sub * t[1] * 100) / 100) + (r.plus || 0); return { lo: v, hi: v, ok: true, how: "pct", pct: t[1], min: r.min, plus: r.plus, sub }; }
    case "table": { const t = r.table.find(([m]) => sub <= m); const v = t ? t[1] : Math.round(sub * r.over_pct * 100) / 100; return { lo: v, hi: v, ok: true, how: "table", sub }; }
    default: {
      // one-plant estimate, plus a little per extra plant in the same box
      let lo = 0, hi = 0;
      for (const l of lines) { const e = l.o.ship_est || [r.low ?? 20, r.high ?? 40]; lo = Math.max(lo, e[0]); hi = Math.max(hi, e[1]); }
      const x = units - 1;
      return { lo: Math.min(lo + 2 * x, lo * 2), hi: Math.min(hi + 5 * x, hi * 2.5), ok: false, how: "est", sub };
    }
  }
}
function planOf(lines, choice) {
  const by = {};
  lines.forEach((ln, i) => { const c = choice[i]; (by[c.gid] ||= []).push({ ...ln, o: c.o, price: c.price }); });
  let lo = 0, hi = 0; const boxes = [];
  for (const [gid, ls] of Object.entries(by)) {
    const s = boxShip(gid, ls), blo = s.sub + s.lo, bhi = s.sub + s.hi;
    lo += blo; hi += bhi; boxes.push({ gid, g: groupOf(gid), lines: ls, ship: s, lo: blo, hi: bhi });
  }
  boxes.sort((a, b) => b.lines.length - a.lines.length || b.hi - a.hi);
  return { lo, hi, mid: (lo + hi) / 2, n: boxes.length, boxes, ok: boxes.every(b => b.ship.ok) };
}
function optimize(lines, mode) {
  const N = lines.length; if (!N) return null;
  const O = lines.map(l => l.opts);
  const score = p => (mode === "fewest" ? p.n * 1e6 : 0) + p.mid;
  let space = 1; for (const o of O) { space *= o.length; if (space > 40000) break; }
  if (space <= 40000) {
    const idx = new Array(N).fill(0); let best = null, bs = Infinity;
    for (;;) {
      const p = planOf(lines, idx.map((k, i) => O[i][k])), s = score(p);
      if (s < bs) { bs = s; best = p; }
      let q = 0; while (q < N) { if (++idx[q] < O[q].length) break; idx[q++] = 0; }
      if (q === N) break;
    }
    return best;
  }
  // big wagon: start from two guesses, then improve by moving single plants and emptying whole boxes
  const single = O.map((os, i) => os.reduce((b, o) => { const c = planOf([lines[i]], [o]).mid; return c < b.c ? { o, c } : b; }, { o: os[0], c: Infinity }).o);
  const left = new Set(lines.keys()), cover = new Array(N);
  while (left.size) {
    const cnt = {}; for (const i of left) for (const o of O[i]) cnt[o.gid] = (cnt[o.gid] || 0) + 1;
    const gid = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
    for (const i of [...left]) { const o = O[i].find(x => x.gid === gid); if (o) { cover[i] = o; left.delete(i); } }
  }
  let best = null, bs = Infinity;
  for (const start of [single, cover]) {
    let ch = start.slice(), cur = planOf(lines, ch), cs = score(cur);
    for (let pass = 0, moved = true; moved && pass < 40; pass++) {
      moved = false;
      for (let i = 0; i < N; i++) for (const o of O[i]) {
        if (o === ch[i]) continue;
        const t = ch.slice(); t[i] = o; const p = planOf(lines, t), s = score(p);
        if (s < cs - 0.005) { ch = t; cur = p; cs = s; moved = true; }
      }
      for (const gid of new Set(ch.map(c => c.gid))) {
        const open = new Set(ch.map(c => c.gid)); open.delete(gid);
        const t = ch.slice(); let can = true;
        for (let i = 0; i < N && can; i++) if (t[i].gid === gid) { const alt = O[i].filter(o => open.has(o.gid)).sort((a, b) => a.price - b.price)[0]; if (alt) t[i] = alt; else can = false; }
        if (!can) continue;
        const p = planOf(lines, t), s = score(p);
        if (s < cs - 0.005) { ch = t; cur = p; cs = s; moved = true; }
      }
    }
    if (cs < bs) { bs = cs; best = cur; }
  }
  return best;
}
function couponsFor(box) {
  const codes = COUPONS.stores?.[box.g.domain] || [];
  const sub = box.ship.sub;
  const val = c => (c.min && sub < c.min) ? 0 : c.pct ? Math.round(sub * c.pct * 100) / 100 : (c.off || 0);
  const list = codes.map(c => ({ ...c, val: val(c) })).sort((a, b) => b.val - a.val);
  return { list, best: list[0]?.val || 0 };
}
const shipWords = s => ({
  flat: "flat rate per order (published)", incl: "included in the price", pickup: "pickup, no shipping",
  pct: `${s.plus ? `$${s.plus} + ` : ""}${Math.round((s.pct || 0) * 100)}% of the order${s.min ? `, $${s.min} minimum` : ""} (published)`, table: "by order value (published table)",
  est: "estimate, the cart shows the real number",
}[s.how] || "");

function wagonModel() {
  const lines = [], parked = [];
  for (const it of W.items) {
    const { v, opts, all } = lineOptions(it);
    if (!v || !opts.length) parked.push({ it, v }); else lines.push({ it, v, qty: it.qty || 1, opts, all });
  }
  const cheap = optimize(lines, "cheapest"), few = optimize(lines, "fewest");
  const separate = lines.reduce((s, l) => s + Math.min(...l.opts.map(o => planOf([l], [o]).mid)), 0);
  return { lines, parked, cheap, few, separate };
}

function wagonView() {
  const M = wagonModel();
  const head = `<div class="wg-head"><div><h1>${WAGON_SVG}Your wagon</h1>
    <p>Your shopping list. The wagon works out which nurseries to order from so everything costs the least, shipped to ${esc(D.shipTo)}. You pay on each nursery's own site.</p></div></div>`;
  if (!W.items.length) return head + `<div class="wg-empty">${WAGON_SVG}<b>Your wagon is empty</b><p>Tap <b style="display:inline;font-size:inherit;color:var(--deal)">Add</b> on any plant, then come back here to see the cheapest way to order everything.</p><button class="btn" data-go="home">Browse fruit</button></div>`;

  const twoPlans = M.cheap && M.few && M.few.n < M.cheap.n;
  const plan = twoPlans && S.plan === "fewest" ? M.few : M.cheap;
  const fmt = p => `<span class="total ${p.ok ? "t-ok" : "t-est"}">${p.ok ? "" : "~"}${moneyR(p.lo, p.hi)}</span>`;
  const save = p => { const s = Math.round(M.separate - p.mid); return s >= 1 ? ` · <b>saves ~${money(s)}</b> vs. ordering each plant on its own` : ""; };
  const cpnBest = plan ? plan.boxes.reduce((s, b) => s + couponsFor(b).best, 0) : 0;
  const nPl = M.lines.reduce((s, l) => s + l.qty, 0);

  let plans = "";
  if (plan) {
    plans = `<div class="plans">
      <button class="plan" data-plan="cheapest" aria-pressed="${plan === M.cheap}" ${twoPlans ? "" : "disabled"}><span class="pl">Cheapest total <span>${M.cheap.n} order${M.cheap.n > 1 ? "s" : ""}</span></span>${fmt(M.cheap)}<span class="pm">${nPl} plant${nPl > 1 ? "s" : ""}, shipping included${save(M.cheap)}</span></button>
      ${twoPlans ? `<button class="plan" data-plan="fewest" aria-pressed="${plan === M.few}"><span class="pl">Fewest boxes <span>${M.few.n} order${M.few.n > 1 ? "s" : ""}</span></span>${fmt(M.few)}<span class="pm">~${money(Math.round(M.few.mid - M.cheap.mid))} more than the cheapest plan, ${M.cheap.n - M.few.n} fewer deliver${M.cheap.n - M.few.n > 1 ? "ies" : "y"} to track</span></button>` : ""}
    </div>
    <div class="wg-opts">
      ${!twoPlans ? `<span>The cheapest plan is also the one with the fewest orders.</span>` : ""}
      <label><input type="checkbox" id="wpickup" ${S.pickup ? "checked" : ""}> Allow pickup-only sellers</label>
      ${cpnBest >= 1 ? `<span>If the codes below work: about <b style="color:var(--ok)">${money(Math.round(cpnBest))} off</b></span>` : ""}
    </div>`;
  }

  const lineHTML = (ln, box) => {
    const v = ln.v, o = ln.o, flags = [];
    if (o.price_from) flags.push("“from” price, smallest size");
    if (o.price_confirmed === false) flags.push("price is a ceiling");
    if (o.sold_as) flags.push(`listed as “${o.sold_as}”`);
    const sel = `<select data-lock="${v.key}" aria-label="Seller for ${esc(v.name)}"><option value="">Best seller (auto)</option>${ln.all.map(x => `<option value="${esc(x.gid)}" ${ln.it.lock === x.gid ? "selected" : ""}>${esc(x.o.n.name)}${x.o.pickup ? " (pickup)" : ""}: ${money(x.price)}${x.o.price_from ? "+" : ""}</option>`).join("")}</select>`;
    return `<div class="it">
      <span class="art">${fruitArt(v)}</span>
      <span style="min-width:0"><span class="nm"><a href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a></span>
        <span class="sm">${esc(v.F.name)}${flags.length ? " · " + esc(flags.join(", ")) : ""}${o.ships ? " · " + esc(o.ships) : ""}</span></span>
      <span class="line">${money(o.price * ln.qty)}${o.price_from ? "+" : ""}${ln.qty > 1 ? `<small>${ln.qty} × ${money(o.price)}</small>` : ""}</span>
      <span class="ctl"><span class="qty"><button data-qty="${v.key}" data-d="-1" aria-label="One fewer">−</button><span>${ln.qty}</span><button data-qty="${v.key}" data-d="1" aria-label="One more">+</button></span>
        ${ln.all.length > 1 ? sel : ""}<button class="rm" data-rm="${v.key}">Remove</button></span>
    </div>`;
  };

  const boxHTML = (b, i, total) => {
    const g = b.g, cp = couponsFor(b), pickup = b.ship.how === "pickup";
    const steps = [];
    const one = b.lines.length === 1 && b.lines[0].o.url;
    steps.push(`Go to <a ${one ? outA(b.lines[0].o, b.lines[0].v.key) : `href="${esc(g.home)}" target="_blank" rel="noopener" data-out="${esc(b.lines[0].o.n?.id || "")}"`}>${esc(g.name)}</a>${one ? paidTag(b.lines[0].o) : ""}${g.domain ? ` (${esc(g.domain)})` : ""}.`);
    steps.push(`Add ${b.lines.map(l => `${l.qty > 1 ? l.qty + " × " : ""}<a ${l.o.url ? outA(l.o, l.v.key) : `href="${esc(g.home)}" target="_blank" rel="noopener"`}>${esc(l.o.sold_as || l.v.name)}</a>${paidTag(l.o)}`).join(", ")}${b.lines.length > 1 ? " to one cart" : ""}.`);
    if (pickup) steps.push(`Pickup only${g.location ? ` in ${esc(g.location)}` : ""}${g.phone ? `: call ${esc(g.phone)} to set a time` : ": arrange a pickup time with the nursery"}.`);
    else if (b.ship.how === "incl") steps.push(`Ship to ${esc(D.shipTo)}. Shipping is included in the price.`);
    else steps.push(`Ship to ${esc(D.shipTo)}. Expect shipping of ${b.ship.ok ? "" : "about "}${moneyR(b.ship.lo, b.ship.hi)}${b.ship.ok ? "; if the cart shows much more, check the sizes match" : ""}.`);
    if (cp.list.length) steps.push(`Before paying, try ${cp.list.length > 1 ? "these codes, best first" : "this code"}:<div class="codes">${cp.list.map(c => `<span class="code"><b>${esc(c.code)}</b>${esc(c.what)}${c.val >= 1 ? `, ~${money(Math.round(c.val))} here` : c.min ? `, needs $${c.min}+` : ""}<button data-copy="${esc(c.code)}">Copy</button></span>`).join("")}</div>`);
    const notes = [...g.notes];
    if (b.lines.some(l => l.o.price_from)) notes.push("“From” prices are the smallest size; a bigger size costs more.");
    return `<section class="order" aria-label="Order ${i + 1}: ${esc(g.name)}">
      <div class="oh"><span class="step">${i + 1}</span><h2>${esc(g.name)}</h2><span class="loc">${esc([g.location, `${b.lines.length} variet${b.lines.length > 1 ? "ies" : "y"}`].filter(Boolean).join(" · "))}</span>
        <span class="ot"><span class="total ${b.ship.ok ? "t-ok" : "t-est"}">${b.ship.ok ? "" : "~"}${moneyR(b.lo, b.hi)}</span><small>order ${i + 1} of ${total}</small></span></div>
      <div>${b.lines.map(l => lineHTML(l, b)).join("")}</div>
      <div class="osum">
        <div><span>Plants</span><span class="money">${money(b.ship.sub)}</span></div>
        <div><span>Shipping <span style="color:var(--faint)">· ${esc(shipWords(b.ship))}</span></span><span class="money">${b.ship.ok ? "" : "~"}${moneyR(b.ship.lo, b.ship.hi)}</span></div>
        ${cp.best >= 1 ? `<div class="sv"><span>With code ${esc(cp.list[0].code)}, if it works</span><span class="money">−${money(cp.best)}</span></div>` : ""}
        <div class="tt"><span>Order total, before tax</span><span class="money">${b.ship.ok ? "" : "~"}${moneyR(b.lo, b.hi)}</span></div>
      </div>
      <div class="how"><h3>How to order</h3><ol>${steps.map(s => `<li>${s}</li>`).join("")}</ol>${notes.length ? `<p class="note">${notes.map(esc).join(" ")}</p>` : ""}</div>
    </section>`;
  };

  const parkedHTML = M.parked.length ? `<section class="order parked" aria-label="Not buyable right now">
      <div class="oh"><span class="step">–</span><h2>Not buyable right now</h2><span class="loc">Sold out everywhere today. These stay in your wagon and join a plan the night they restock.</span></div>
      <div>${M.parked.map(({ it, v }) => `<div class="it"><span class="art">${v ? fruitArt(v, false) : ""}</span><span><span class="nm">${esc(v ? v.name : it.key)}</span><span class="sm">${v ? esc(v.F.name) + (v.lastSeen ? ` · last ${money(v.lastSeen.price)} at ${esc(v.lastSeen.n.name)}` : "") : "No longer tracked"}</span></span><span></span><span class="ctl"><button class="rm" data-rm="${esc(it.key)}">Remove</button></span></div>`).join("")}</div>
    </section>` : "";

  const text = plan ? plan.boxes.map((b, i) => `${i + 1}. ${b.g.name}${b.g.domain ? " (" + b.g.domain + ")" : ""} ${b.ship.ok ? "" : "~"}${moneyR(b.lo, b.hi)}\n` + b.lines.map(l => `   - ${l.qty} x ${l.o.sold_as || l.v.name} (${l.v.F.name}) ${money(l.o.price)}${l.o.price_from ? "+" : ""} each`).join("\n") + `\n   shipping ${b.ship.ok ? "" : "~"}${moneyR(b.ship.lo, b.ship.hi)}` + (couponsFor(b).list.length ? `\n   try code: ${couponsFor(b).list.map(c => c.code).join(" / ")}` : "")).join("\n") + `\nTotal ${plan.ok ? "" : "~"}${moneyR(plan.lo, plan.hi)} shipped to ${D.shipTo}` : "";

  return head + plans + `<div class="cols" style="margin-top:0">
    <div>${plan ? plan.boxes.map((b, i, a) => boxHTML(b, i, a.length)).join("") : ""}${parkedHTML}</div>
    <aside class="side">
      ${plan ? `<div class="box"><h3>Plan at a glance</h3><ul>${plan.boxes.map((b, i) => `<li><span>${i + 1}. ${esc(b.g.name)}</span><span class="num">${b.ship.ok ? "" : "~"}${money(Math.round((b.lo + b.hi) / 2))}</span></li>`).join("")}<li style="border-top:1px solid var(--line);padding-top:7px;font-weight:800"><span>Total</span><span class="num" style="color:var(--ink)">${fmt(plan)}</span></li></ul></div>
      <div class="box"><h3>Shopping list</h3><p>Copy it into a note or text it to yourself.</p><textarea class="listtxt" id="wlist" readonly>${esc(text)}</textarea><button class="btn ghost" data-copylist style="margin-top:8px;width:100%">Copy list</button></div>` : ""}
      <div class="box"><h3>How the plan is picked</h3><p>Every way of splitting your plants across the nurseries that stock them is priced, using each nursery's own shipping rule for the whole box, and the cheapest wins. Fewest boxes trades a little money for fewer orders to track.</p><p>Where a nursery doesn't publish shipping, the box is estimated from its one-plant rate plus a few dollars per extra plant.</p></div>
    </aside></div>`;
}

// First visit: prices include shipping, so ask where to deliver before showing any.
let ZIP_MEM = null;
function zipGate() {
  document.body.classList.add("gate");
  $("#app").innerHTML = `<section class="zipgate" aria-labelledby="zg-h"><h1 id="zg-h">Where should plants be delivered?</h1>
    <p>Every price here includes shipping to your door, so we need a ZIP code to show prices. It stays in this browser.</p>
    <form id="zipGate"><input id="zgIn" inputmode="numeric" autocomplete="postal-code" maxlength="5" placeholder="ZIP code" aria-label="ZIP code"><button class="btn" type="submit">Show prices</button></form>
    <p class="err" id="zgMsg" role="alert"></p></section>`;
  const inp = $("#zgIn");
  inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 5); });
  $("#zipGate").addEventListener("submit", e => { e.preventDefault(); const z = inp.value.trim();
    if (!validZip(z)) { $("#zgMsg").textContent = "That doesn't look like a US ZIP code. Use 5 digits, like 98101."; inp.focus(); return; }
    ZIP_MEM = z; store.set("rfd.zip", z);   // no page reload: it can fail inside an embedded viewer, and storage may be unavailable there
    document.body.classList.remove("gate"); $("#app").innerHTML = `<div class="loading">Loading prices…</div>`; load(); });
  inp.focus();
}
async function loadCoupons() {
  try {
    const r = await fetch(DATA_BASE + "coupons.json", { cache: "no-cache" });
    if (!r.ok) return;
    const c = await r.json();
    if (c && c.stores) { COUPONS = c; if (S.view === "wagon") render(); }
  } catch {}
}
function setView(view) {
  S.view = view; S.open = view !== "board" ? null : S.open;
  try { history.replaceState(null, "", view !== "board" ? "#" + view : BOARD_URL(S.fruit)); } catch {}
  renderTabs(); render(); updateWagonBtn(); updateGardenBtn();
  window.scrollTo({ top: 0 });
}
function copyText(txt, btn, el) {
  const done = () => { const t = btn.textContent; btn.textContent = "Copied"; setTimeout(() => { btn.textContent = t; }, 1400); };
  const fallback = () => { if (el) { el.focus?.(); if (el.select) el.select(); else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } btn.textContent = "Selected, press copy"; } };
  try { navigator.clipboard.writeText(txt).then(done, fallback); } catch { fallback(); }
}

const LEAF_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 19c0-8 5-14 15-15-1 10-7 15-15 15z" fill="currentColor"/><path d="M5 19c3-4 6-7 10-10" stroke="var(--hdr)" stroke-opacity=".5" stroke-width="1.4" stroke-linecap="round"/></svg>';
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const gid = () => Math.random().toString(36).slice(2, 10);
// The My garden page was removed (Nov 2026). Anything the owner saved there is kept untouched in the synced document.
let GKEEP = store.get("rfd.garden", []);
const G = { items: [] }, owns = () => false, ownedSet = () => new Set(), updateGardenBtn = () => {};
let OWNED = new Set();
const shipBest = v => v.offers.find(o => !o.pickup && o.mid != null) || v.best;
// ---------------------------------------------------------------- predictive search
const AC = { list: [], idx: [], active: -1, open: false };
function buildSearchIndex() {
  const idx = [];
  for (const v of D.all) {
    idx.push({ type: "variety", label: v.name, key: v.key, v });
    for (const a of v.aliases || []) if (norm(a) !== norm(v.name)) idx.push({ type: "variety", label: a, alias: true, key: v.key, v });
  }
  for (const f of D.fruits) if (D.meta[f.id]) { idx.push({ type: "fruit", label: f.plural, id: f.id, n: D.all.filter(v => v.fruit === f.id).length }); if (f.latin) idx.push({ type: "fruit", label: f.latin, sub: f.plural, id: f.id, n: D.all.filter(v => v.fruit === f.id).length }); }
  const nurs = {};
  for (const v of D.all) for (const o of [...v.offers, ...v.out]) { const k = o.n.name; (nurs[k] ||= { label: k, loc: o.n.location, keys: new Set() }).keys.add(v.key); }
  for (const n of Object.values(nurs)) idx.push({ type: "nursery", label: n.label, sub: n.loc, n: n.keys.size });
  const br = {};
  for (const v of D.all) if (v.breeder?.name) (br[v.breeder.name] ||= { label: v.breeder.name, n: 0 }).n++;
  for (const b of Object.values(br)) idx.push({ type: "breeder", label: b.label, n: b.n });
  const tags = {};
  for (const v of D.all) for (const t of v.tags || []) (tags[t] ||= { label: t, n: 0 }).n++;
  for (const t of Object.values(tags)) if (t.n > 1) idx.push({ type: "tag", label: t.label, n: t.n });
  for (const e of idx) { e.n_ = norm(e.label); e.words = e.n_.split(" "); }
  AC.idx = idx;
}
// typo tolerance: 1 edit for 4+ letters, 2 for 8+, against the start of each word
function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let x = 1; x <= a.length; x++) {
    const cur = [x];
    for (let y = 1; y <= b.length; y++) cur[y] = Math.min(prev[y] + 1, cur[y - 1] + 1, prev[y - 1] + (a[x - 1] === b[y - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function near(t, w) {
  const k = t.length >= 8 ? 2 : 1;
  for (let L = t.length - k; L <= t.length + k; L++) if (L > 0 && L <= w.length && lev(t, w.slice(0, L)) <= k) return true;
  return false;
}
function acScore(e, q, toks) {
  if (e.n_.startsWith(q)) return 100;
  let s = 0;
  for (const t of toks) {
    if (e.words.some(w => w.startsWith(t))) s += 30;
    else if (e.n_.includes(t)) s += 12;
    else if (t.length >= 4 && e.words.some(w => near(t, w))) s += 8;
    else return 0;
  }
  return s;
}
const TYPE_W = { variety: 6, fruit: 9, nursery: 3, breeder: 2, tag: 1 };
const TYPE_LABEL = { variety: "Varieties", fruit: "Fruit", nursery: "Nurseries", breeder: "Breeders & programs", tag: "Traits" };
function acSuggest(raw) {
  const q = norm(raw); if (!q) return [];
  const toks = q.split(" ");
  const seen = new Set(), out = [];
  for (const e of AC.idx) {
    let s = acScore(e, q, toks); if (!s) continue;
    s += TYPE_W[e.type];
    if (e.type === "variety") { s += e.v.inStock ? 4 : 0; s -= e.alias ? 3 : 0; }
    out.push({ ...e, s });
  }
  out.sort((a, b) => b.s - a.s || a.label.length - b.label.length);
  const res = [], per = { variety: 6, fruit: 2, nursery: 3, breeder: 2, tag: 2 };
  for (const e of out) {
    const id = e.type === "variety" ? e.key : e.type + e.label;
    if (seen.has(id) || (per[e.type]-- <= 0)) continue;
    seen.add(id); res.push(e);
    if (res.length >= 10) break;
  }
  return res;
}
function hl(label, q) {
  const n = label.toLowerCase(), t = q.trim().toLowerCase();
  const i = t ? n.indexOf(t) : -1;
  return i < 0 ? esc(label) : esc(label.slice(0, i)) + "<b>" + esc(label.slice(i, i + t.length)) + "</b>" + esc(label.slice(i + t.length));
}
function acRender() {
  const box = $("#qsug"), inp = $("#q"), raw = inp.value;
  AC.list = acSuggest(raw);
  AC.open = AC.list.length > 0 && document.activeElement === inp;
  if (AC.active >= AC.list.length) AC.active = -1;
  inp.setAttribute("aria-expanded", AC.open);
  box.hidden = !AC.open;
  updateGhost();
  if (!AC.open) { box.innerHTML = ""; inp.removeAttribute("aria-activedescendant"); return; }
  const order = ["variety", "fruit", "nursery", "breeder", "tag"];
  // keep the top hit first; group the rest by type
  const first = AC.list[0];
  const rest = AC.list.slice(1);
  const groups = [[first.type, [first]], ...order.map(t => [t, rest.filter(e => e.type === t)]).filter(([, l]) => l.length)];
  const merged = []; for (const [t, l] of groups) { const g = merged.find(m => m[0] === t); g ? g[1].push(...l) : merged.push([t, [...l]]); }
  AC.list = merged.flatMap(([, l]) => l);
  let i = 0;
  box.innerHTML = merged.map(([t, l]) => `<div class="grp" role="presentation">${TYPE_LABEL[t]}</div>` + l.map(e => {
    const id = `qo${i}`, sel = i === AC.active; i++;
    let ic, sub, rt;
    if (e.type === "variety") {
      const v = e.v; ic = fruitArt(v, v.inStock);
      sub = (e.alias ? `also sold as ${esc(e.label)} · ` : "") + esc(v.F.name) + "";
      rt = v.inStock ? totalHTML(v.best) : `<span class="rt dim">sold out</span>`;
      return `<div role="option" id="${id}" aria-selected="${sel}" data-ac="${i - 1}"><span class="ic">${ic}</span><span class="lb">${hl(e.alias ? v.name : e.label, e.alias ? "" : raw)}<small>${sub}</small></span><span class="rt">${rt}</span></div>`;
    }
    ic = { fruit: D.fruits.find(f => f.id === e.id)?.emoji || "🌱", nursery: "🏡", breeder: "🌱", tag: "#" }[e.type];
    sub = { fruit: e.sub ? `${esc(e.sub)} · ` : "", nursery: e.sub ? `${esc(e.sub)} · ` : "", breeder: "", tag: "" }[e.type] + `${e.n} variet${e.n === 1 ? "y" : "ies"}`;
    rt = `<span class="rt dim">${{ fruit: "open tab", nursery: "filter", breeder: "filter", tag: "filter" }[e.type]}</span>`;
    return `<div role="option" id="${id}" aria-selected="${sel}" data-ac="${i - 1}"><span class="ic">${ic}</span><span class="lb">${hl(e.label, raw)}<small>${sub}</small></span>${rt}</div>`;
  }).join("")).join("") + `<div class="foot">↑ ↓ to move · Enter to pick · Tab to complete · Esc to close</div>`;
  if (AC.active >= 0) inp.setAttribute("aria-activedescendant", `qo${AC.active}`); else inp.removeAttribute("aria-activedescendant");
}
// inline completion of the top suggestion, when it starts with what's typed
function acCompletion() {
  const raw = $("#q").value; if (!raw || !AC.open) return "";
  const e = AC.active >= 0 ? AC.list[AC.active] : AC.list[0]; if (!e) return "";
  const label = e.label;
  return label.toLowerCase().startsWith(raw.toLowerCase()) && label.length > raw.length ? label : "";
}
function updateGhost() {
  const g = $("#qghost"), c = acCompletion(), raw = $("#q").value;
  g.innerHTML = c ? `<i>${esc(raw)}</i>${esc(c.slice(raw.length))}` : "";
}
function acClose() { AC.open = false; AC.active = -1; $("#qsug").hidden = true; $("#q").setAttribute("aria-expanded", "false"); $("#q").removeAttribute("aria-activedescendant"); $("#qghost").innerHTML = ""; }
function toBoard() {
  if (S.view === "board") return;
  S.view = "board";
  try { history.replaceState(null, "", BOARD_URL(S.fruit)); } catch {}
  renderTabs(); updateWagonBtn(); updateGardenBtn();
}
function setQuery(text) { const inp = $("#q"); inp.value = text; S.q = text; if (S.fruit !== "all") { S.fruit = "all"; S.open = null; renderTabs(); } toBoard(); render(); }
function acPick(e) {
  acClose();
  const inp = $("#q");
  if (e.type === "variety") {
    const v = e.v;
    inp.value = ""; S.q = ""; S.f.clear(); S.forms.clear(); store.set("rfd.filters", []); store.set("rfd.forms", []); S.crop = ""; S.vsold = "all"; S.vnamed = "all";
    openProfile(v.key);
    inp.blur();
  } else if (e.type === "fruit") { inp.value = ""; S.q = ""; setFruit(e.id); inp.blur(); }
  else { setQuery(e.label); inp.blur(); }
}
function initSearchUI() {
  const inp = $("#q"), lab = inp.closest(".search");
  inp.insertAdjacentHTML("beforebegin", '<span class="ghost" id="qghost" aria-hidden="true"></span>');
  lab.insertAdjacentHTML("afterend", "");
  const box = document.createElement("div"); box.className = "qsug"; box.id = "qsug"; box.setAttribute("role", "listbox"); box.setAttribute("aria-label", "Suggestions"); box.hidden = true;
  lab.appendChild(box);
  inp.setAttribute("role", "combobox"); inp.setAttribute("aria-autocomplete", "both"); inp.setAttribute("aria-controls", "qsug"); inp.setAttribute("aria-expanded", "false");
  inp.addEventListener("input", () => { AC.active = -1; acRender(); });
  inp.addEventListener("focus", () => { if (inp.value) acRender(); });
  inp.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== inp) acClose(); }, 120));
  inp.addEventListener("scroll", updateGhost);
  inp.addEventListener("keydown", ev => {
    if (!AC.open && ev.key === "ArrowDown" && inp.value) { acRender(); }
    if (!AC.open) return;
    const n = AC.list.length;
    if (ev.key === "ArrowDown") { ev.preventDefault(); AC.active = (AC.active + 1) % n; acRender(); $("#" + "qo" + AC.active)?.scrollIntoView({ block: "nearest" }); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); AC.active = AC.active <= 0 ? n - 1 : AC.active - 1; acRender(); $("#" + "qo" + AC.active)?.scrollIntoView({ block: "nearest" }); }
    else if (ev.key === "Enter") { ev.preventDefault(); if (AC.active >= 0) acPick(AC.list[AC.active]); else acClose(); }
    else if (ev.key === "Escape") { ev.preventDefault(); acClose(); }
    else if ((ev.key === "Tab" && !ev.shiftKey) || (ev.key === "ArrowRight" && inp.selectionStart === inp.value.length)) {
      const c = acCompletion();
      if (c) { ev.preventDefault(); inp.value = c; S.q = c; toBoard(); render(); AC.active = -1; acRender(); }
    }
  });
  // mousedown so the pick lands before the input's blur closes the list
  box.addEventListener("mousedown", ev => { const o = ev.target.closest("[data-ac]"); if (!o) return; ev.preventDefault(); acPick(AC.list[+o.dataset.ac]); });
}

// ---------------------------------------------------------------- price history (tree price only; built from each listing's nightly history)
// A listing's history only gains an entry when its price or stock changes, so a seller's price on any day
// is its last entry on or before that day. "Lowest anywhere" = the cheapest in-stock seller that ships, per day.
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const pct = (a, b) => b ? Math.round((a - b) / b * 100) : 0;
function sellerSteps(o, today) {
  const h = (o.history || []).filter(x => x && x.date).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!h.length) h.push({ date: o.first_seen || o.last_checked || today, price: o.price, status: o.status });
  const last = h[h.length - 1];
  if (last.status !== o.status || last.price !== o.price) h.push({ date: today, price: o.price, status: o.status });
  return h;
}
function priceHist(v) {
  const today = D.meta[v.fruit]?.today; if (!today) return null;
  const sellers = [];
  for (const o of [...v.offers, ...v.out]) {
    if (o.pickup || o.suspect || o.n?._blocked || o.n?._far) continue;
    sellers.push({ o, name: o.n.name, steps: sellerSteps(o, today) });
  }
  if (!sellers.length) return null;
  let start = sellers.map(s => s.steps[0].date).sort()[0];
  if (start > today) start = today;
  const days = []; for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
  for (const s of sellers) {
    let k = -1;
    s.daily = days.map(d => { while (k + 1 < s.steps.length && s.steps[k + 1].date <= d) k++; const e = s.steps[k]; return e && e.status === "in_stock" && e.price != null ? e.price : null; });
    const seen = s.daily.filter(x => x != null);
    s.now = s.daily[s.daily.length - 1]; s.lo = seen.length ? Math.min(...seen) : null; s.hi = seen.length ? Math.max(...seen) : null;
    // the day we first actually knew this seller's stock or price (an "unconfirmed, no price" entry isn't knowing)
    s.known = s.steps.find(e => !(e.status === "unconfirmed" && e.price == null))?.date || null;
  }
  const lowOf = (set, i) => { let best = null, who = null; for (const s of set) { const p = s.daily[i]; if (p != null && (best == null || p < best)) { best = p; who = s.name; } } return { best, who }; };
  const low = days.map((d, i) => { const r = lowOf(sellers, i); return { date: d, p: r.best, who: r.who }; });
  const n = days.length, now = low[n - 1].p, w30 = Math.max(0, n - 31);
  // changes are like-for-like: only sellers already tracked at the start of the 30-day window, so finding a new,
  // cheaper seller doesn't count as a price drop (the board's "New seller" badge covers that)
  const est = sellers.filter(s => s.known && s.known <= days[w30]);
  const trend = days.map((d, i) => lowOf(est, i).best);
  const tAll = trend.filter(p => p != null), t30 = trend.slice(w30).filter(p => p != null);
  const ref = trend.slice(w30).find(p => p != null) ?? null, tNow = trend[n - 1];
  const all = low.filter(x => x.p != null).map(x => x.p);
  const out = { days, low, trend, sellers, now, tNow, start, today, ref, changed: new Set(tAll).size > 1 || (tAll.length && trend.some(p => p == null) && tNow != null),
    allLo: all.length ? Math.min(...all) : null, allHi: all.length ? Math.max(...all) : null, badges: [],
    found: sellers.filter(s => s.known && s.known > start).map(s => ({ date: s.known, name: s.name })) };
  out.chg = tNow != null && ref != null ? tNow - ref : 0; out.pct = tNow != null && ref != null ? pct(tNow, ref) : 0;
  out.lastLow = now ?? [...low].reverse().find(x => x.p != null)?.p ?? null;
  if (now != null && tNow != null) {
    if (tNow <= now && tNow <= Math.min(...tAll) && Math.max(...tAll) > tNow) out.badges.push("lowest");
    else if (tNow <= now && tNow <= Math.min(...t30) && Math.max(...t30) > tNow) out.badges.push("low30");
    if (out.pct <= -10) out.badges.push("drop");
  }
  if (now != null) {
    // back in stock: sold out everywhere at some point in the last 14 days, after being buyable before that
    const base = Math.max(0, n - 15), recent = low.slice(base, n - 1), firstGap = base + recent.findIndex(x => x.p == null);
    if (recent.some(x => x.p == null) && low.slice(0, Math.max(0, firstGap)).some(x => x.p != null)) out.badges.push("back");
  }
  return out;
}
const ICON_CHART = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 4v16h18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M6.5 9.5h4v4h3.5v3H20" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const TRI_D = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 3h8L5 8.5z" fill="currentColor"/></svg>';
const TRI_U = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 7.5h8L5 2z" fill="currentColor"/></svg>';
function priceBadges(v, compact) {
  const h = v.ph; if (!h) return [];
  const out = [];
  if (h.badges.includes("lowest")) out.push(`<span class="b low" data-tip="Lowest price anywhere since tracking began (${fmtDate(h.start)})">${TRI_D}${compact ? "Lowest seen" : "Lowest price seen"}</span>`);
  if (h.badges.includes("low30")) out.push(`<span class="b low" data-tip="Lowest price anywhere in the last 30 days">${TRI_D}Lowest in 30 days</span>`);
  if (h.badges.includes("drop")) out.push(`<span class="b drop" data-tip="Lowest price anywhere was ${money(h.ref)} 30 days ago (or when tracking began)">${TRI_D}Down ${-h.pct}%${compact ? "" : " in 30 days"}</span>`);
  if (h.badges.includes("back")) out.push(`<span class="b back">Back in stock</span>`);
  return out;
}
// small step-line of the lowest-anywhere price; only drawn once the price has actually moved
function sparkSVG(h, w = 64, ht = 18) {
  if (!h || !h.changed) return "";
  const pts = h.trend.slice(-60).map(p => ({ p })), ps = pts.filter(x => x.p != null).map(x => x.p);
  const lo = Math.min(...ps), hi = Math.max(...ps), X = i => 1 + i * (w - 4) / Math.max(1, pts.length - 1), Y = p => hi === lo ? ht / 2 : 2 + (hi - p) / (hi - lo) * (ht - 4);
  let d = "", pen = false;
  pts.forEach((x, i) => { if (x.p == null) { pen = false; return; } const y = Y(x.p).toFixed(1); d += pen ? `H${X(i).toFixed(1)}V${y}` : `M${X(i).toFixed(1)} ${y}`; pen = true; });
  const e = pts[pts.length - 1];
  return `<svg class="spark" width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>${e.p != null ? `<circle cx="${X(pts.length - 1)}" cy="${Y(e.p)}" r="2.2" fill="currentColor"/>` : ""}</svg>`;
}
function trendHTML(v) {
  const h = v.ph; if (!h || !h.changed) return "";
  const cls = h.pct < 0 ? "dn" : h.pct > 0 ? "up" : "";
  const lab = h.pct ? `${h.pct < 0 ? TRI_D : TRI_U}${Math.abs(h.pct)}%` : "flat";
  return `<button class="trend ${cls}" data-hist="${v.key}" title="Lowest price over the last 30 days at sellers already tracked then. Open price history." aria-label="${esc(v.name)} price history">${sparkSVG(h)}<span>${lab}</span></button>`;
}

const PHF = [["all", "All"], ["drops", "Price drops"], ["rises", "Price rises"], ["lowest", "Lowest seen"], ["back", "Back in stock"]];
const PHS = { change: "Biggest change", drop: "Biggest drop", rise: "Biggest rise", price: "Lowest price", name: "A–Z" };
S.phf = store.get("rfd.phf", "all"); S.phs = store.get("rfd.phs", "drop"); S.phOpen = null;
// ---------------------------------------------------------------- Sales: on sale now, or cheaper than at any point in the last 30 days
// One row per seller listing (in stock, price believable). "Was" is the higher of the nursery's own regular price and
// this listing's highest in-stock price in the last 30 days, so a markdown and a quiet price cut are measured the same way.
const SF = [["all", "All"], ["sale", "Marked on sale"], ["drop", "Price dropped"]];
const SS = { pct: "Biggest % off", off: "Most $ off", total: "Lowest total", recent: "Newest first", name: "A–Z" };
S.sf = store.get("rfd.sf", "all"); S.ss = store.get("rfd.ss", "pct");
function saleDeals(fruitFilter) {
  const out = [];
  for (const v of D.all) {
    if (fruitFilter && !fruitFilter(v)) continue;
    const today = D.meta[v.fruit]?.today; if (!today) continue;
    const start = addDays(today, -30);
    for (const o of v.offers) {
      if (o.price == null || o.suspect || o.n?._blocked) continue;
      const h = (o.history || []).filter(e => e.date);
      let atStart = null; const inWin = [];
      for (const e of h) { if (e.date <= start) atStart = e; else inWin.push(e); }
      const pts = [atStart, ...inWin].filter(e => e && e.status === "in_stock" && typeof e.price === "number");
      const peak = pts.length ? Math.max(...pts.map(e => e.price)) : null;
      // a cut of more than half is almost always a switch to a smaller size, not a price drop; so is a "from" price moving
      const drop = peak != null && peak > o.price + 0.004 && o.price >= peak * 0.5 && !o.price_from ? peak : null;
      let when = null;
      if (drop) for (let i = h.length - 1; i > 0; i--) { const a = h[i], b = h[i - 1]; if (a.date > start && typeof a.price === "number" && typeof b.price === "number" && a.price < b.price) { when = a.date; break; } }
      if (!o.sale && !drop) continue;
      const was = Math.max(o.sale?.was || 0, drop || 0) || null;
      out.push({ v, o, sale: !!o.sale, drop: !!drop, was, off: was ? was - o.price : null, pct: was ? Math.round((1 - o.price / was) * 100) : null, when, peak: drop });
    }
  }
  return out;
}
function salesCount() { const n = saleDeals().length, c = $("#salesCt"); if (c) { c.textContent = n; c.dataset.n = n; } return n; }
function salesView() {
  const one = S.fruit !== "all" ? D.fruits.find(f => f.id === S.fruit) : null;
  const q = S.q.trim().toLowerCase();
  const all = saleDeals(v => S.fruit === "all" || v.fruit === S.fruit);
  const match = d => (S.sf === "all" || (S.sf === "sale" && d.sale) || (S.sf === "drop" && d.drop)) &&
    (!q || q.split(/\s+/).every(t => [d.v.name, d.v.F.name, d.o.n.name, ...(d.v.aliases || [])].join(" ").toLowerCase().includes(t)));
  const sorts = { pct: (a, b) => (b.pct ?? -1) - (a.pct ?? -1) || (a.o.mid ?? 1e9) - (b.o.mid ?? 1e9), off: (a, b) => (b.off ?? -1) - (a.off ?? -1),
    total: (a, b) => (a.o.mid ?? 1e9) - (b.o.mid ?? 1e9), recent: (a, b) => (b.when || "").localeCompare(a.when || "") || (b.pct ?? -1) - (a.pct ?? -1),
    name: (a, b) => a.v.name.localeCompare(b.v.name) || (a.o.mid ?? 1e9) - (b.o.mid ?? 1e9) };
  const list = all.filter(match).sort(sorts[S.ss] || sorts.pct);
  const nSale = all.filter(d => d.sale).length, nDrop = all.filter(d => d.drop).length;
  const best = all.filter(d => d.pct).sort((a, b) => b.pct - a.pct)[0];
  const saved = all.reduce((t, d) => t + (d.off || 0), 0);
  const tile = (n, l, k) => `<button class="tile${S.sf === k ? " on" : ""}" data-sf="${k}"><span class="v">${n}</span><span class="l">${l}</span></button>`;
  const row = d => {
    const { v, o } = d;
    const tags = [d.sale ? `<span class="b sale">${ICON.tag}${o.sale?.pct ? `On sale −${o.sale.pct}%` : "On sale"}</span>` : "",
      d.drop ? `<span class="b drop">${TRI_D}Price drop${d.when ? " · " + fmtDate(d.when) : ""}</span>` : ""].join("");
    return `<div class="sl-row">
      <span class="art">${fruitArt(v)}</span>
      <span class="sl-main"><a class="nm" href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a>
        <span class="sl-where">${esc(o.n.name)}${o.sold_as ? ` · ${esc(o.sold_as)}` : ""}${o.form && o.form !== "unknown" ? ` · ${esc(FORM_LABEL[o.form])}` : ""}</span>
        <div class="bd">${fruitChip(v)}${tags}</div></span>
      <span class="sl-price"><b>${money(o.price)}${o.price_from ? "+" : ""}</b>${d.was ? `<s>${money(d.was)}</s>` : ""}${d.pct ? `<em>−${d.pct}%${d.off >= 1 ? ` · ${money(Math.round(d.off))} off` : ""}</em>` : ""}</span>
      <span class="sl-total">${totalHTML(o)}<small>${o.pickup ? "pickup" : "delivered"}</small></span>
      <span class="sl-act">${wagonBtn(v, "icon")}${o.url ? `<a class="sl-buy" ${outA(o, v.key)}>View at nursery ↗</a>${paidTag(o)}` : ""}</span>
    </div>`;
  };
  return `<div class="wg-head"><div><h1><span class="ph-ic">${ICON.tag}</span>Sales and price drops</h1>
      <p>Plants a nursery has marked down, plus plants that cost less than at any point in the last 30 days.${tip("sale")}</p></div></div>
    <div class="filters" role="group" aria-label="Sale filters">${SF.map(([k, t]) => `<button class="chip" data-sf="${k}" aria-pressed="${S.sf === k}">${t} <small>${({ all: all.length, sale: nSale, drop: nDrop })[k]}</small></button>`).join("")}
      <select id="sssort" aria-label="Sort by">${Object.entries(SS).map(([k, t]) => `<option value="${k}" ${S.ss === k ? "selected" : ""}>Sort: ${t}</option>`).join("")}</select></div>
    <div class="list sl-list">${list.length ? list.map(row).join("") : `<div class="empty">Nothing ${S.sf === "sale" ? "marked on sale" : S.sf === "drop" ? "has dropped in price" : "on sale or cheaper"}${one ? ` for ${esc(one.plural.toLowerCase())}` : ""}${q ? ` matching “${esc(S.q)}”` : ""} right now. Sales and price cuts show up here after each price check.</div>`}</div>
    <p class="ph-foot">${list.length} of ${all.length} listings shown${saved >= 1 ? ` · ${money(Math.round(saved))} off across all of them` : ""}. The crossed-out price is the plant alone; the delivered price adds shipping to ${esc(D.shipTo)}.</p>`;
}
function pricesView() {
  const inView = v => (S.fruit === "all" || v.fruit === S.fruit) && v.ph;
  const vs = D.all.filter(inView);
  const q = S.q.trim().toLowerCase();
  const match = v => {
    if (q && !q.split(/\s+/).every(t => [v.name, v.F.name, ...(v.aliases || [])].join(" ").toLowerCase().includes(t))) return false;
    const h = v.ph;
    return S.phf === "all" || (S.phf === "drops" && h.pct < 0) || (S.phf === "rises" && h.pct > 0) || (S.phf === "lowest" && (h.badges.includes("lowest") || h.badges.includes("low30"))) || (S.phf === "back" && h.badges.includes("back"));
  };
  const sorts = { change: (a, b) => Math.abs(b.ph.pct) - Math.abs(a.ph.pct) || (a.ph.now == null) - (b.ph.now == null) || a.name.localeCompare(b.name), drop: (a, b) => a.ph.pct - b.ph.pct || (a.ph.now == null) - (b.ph.now == null) || a.name.localeCompare(b.name),
    rise: (a, b) => b.ph.pct - a.ph.pct || a.name.localeCompare(b.name), price: (a, b) => (a.ph.now ?? 1e9) - (b.ph.now ?? 1e9), name: (a, b) => a.name.localeCompare(b.name) };
  const list = vs.filter(match).sort(sorts[S.phs] || sorts.change);
  const nDrop = vs.filter(v => v.ph.pct < 0).length, nRise = vs.filter(v => v.ph.pct > 0).length;
  const nLow = vs.filter(v => v.ph.badges.includes("lowest") || v.ph.badges.includes("low30")).length, nBack = vs.filter(v => v.ph.badges.includes("back")).length;
  const since = vs.map(v => v.ph.start).sort()[0];
  const one = S.fruit !== "all" ? D.fruits.find(f => f.id === S.fruit) : null;
  const P = paged(list, "ph", 20, S.phOpen);
  const tile = (n, l, k) => `<button class="tile${S.phf === k ? " on" : ""}" data-phf="${k}"><span class="v">${n}</span><span class="l">${l}</span></button>`;
  const row = v => {
    const h = v.ph, open = S.phOpen === v.key;
    const chg = h.pct ? `<span class="chg ${h.pct < 0 ? "dn" : "up"}">${h.pct < 0 ? TRI_D : TRI_U}${Math.abs(h.pct)}%<small>${h.chg < 0 ? "−" : "+"}${money(Math.abs(h.chg))}</small></span>` : `<span class="chg flat">no change</span>`;
    return `<div class="ph-row${open ? " open" : ""}" id="ph-${v.key}">
      <div class="ph-h" role="button" tabindex="0" aria-expanded="${open}" data-phtoggle="${v.key}">
        <span class="art">${fruitArt(v, v.inStock)}</span>
        <span style="min-width:0"><span class="nm">${esc(v.name)}</span><div class="bd">${fruitChip(v)}${priceBadges(v).join("")}</div></span>
        <span class="sp">${sparkSVG(h, 96, 26)}</span>
        <span class="nowp">${h.now != null ? `<b>${money(h.now)}</b><small>lowest now</small>` : `<b class="so">sold out</b><small>${h.lastLow != null ? "last " + money(h.lastLow) : "everywhere"}</small>`}</span>
        ${chg}${ICON.chev}
      </div>${open ? phDetail(v) : ""}</div>`;
  };
  return `<div class="wg-head"><div><h1><span class="ph-ic">${ICON_CHART}</span>Price tracker</h1>
      <p>How the lowest plant price for each variety has moved, without shipping. Tap a variety for its chart${since ? `. Tracking began ${fmtDate(since)}` : ""}.${tip("history")}</p></div></div>
    <div class="filters" role="group" aria-label="Price filters">${PHF.map(([k, t]) => `<button class="chip" data-phf="${k}" aria-pressed="${S.phf === k}">${t} <small>${({ all: vs.length, drops: nDrop, rises: nRise, lowest: nLow, back: nBack })[k]}</small></button>`).join("")}
      <select id="phsort" aria-label="Sort by">${Object.entries(PHS).map(([k, t]) => `<option value="${k}" ${S.phs === k ? "selected" : ""}>Sort: ${t}</option>`).join("")}</select></div>
    <div class="list ph-list">${list.length ? P.page.map(row).join("") : `<div class="empty">No varieties match${q ? ` “${esc(S.q)}”` : ""}. Try another filter.</div>`}</div>${P.more}
    <p class="ph-foot">${vs.length} varieties tracked · showing ${list.length}. Pickup-only sellers are left out of the lowest price. “From” prices are a seller's smallest size.</p>`;
}
function phDetail(v) {
  const h = v.ph;
  const seenS = h.sellers.filter(s => s.lo != null), never = h.sellers.filter(s => s.lo == null);
  const rows = seenS.slice().sort((a, b) => (a.now ?? 1e9) - (b.now ?? 1e9) || (a.lo ?? 1e9) - (b.lo ?? 1e9)).map(s => `<tr class="${s.now == null ? "off" : ""}">
      <td><span class="n">${s.o.url ? `<a ${outA(s.o, v.key)}>${esc(s.name)}</a>${paidTag(s.o)}` : esc(s.name)}</span>${s.o.price_from ? ` <span class="flag out" title="Smallest size's price">from</span>` : ""}</td>
      <td class="r money">${s.now != null ? money(s.now) : `<span class="so">${esc(STATUS[s.o.status] || "out")}</span>`}</td>
      <td class="r money">${money(s.lo)}</td><td class="r money">${money(s.hi)}</td>
      <td class="r ts">${fmtDate(s.steps[0].date)}</td></tr>`).join("");
  const cur = h.now != null ? `<b>${money(h.now)}</b> today at ${esc(h.low[h.low.length - 1].who)}` : "Sold out everywhere today";
  return `<div class="ph-b">${alertHTML(v)}
    <p class="ph-sum">${cur}${h.allLo != null ? ` · lowest seen <b>${money(h.allLo)}</b> · highest <b>${money(h.allHi)}</b>` : ""} · since ${fmtDate(h.start)}</p>
    <div class="ph-legend" aria-hidden="true"><span><i class="k-low"></i>Lowest anywhere</span><span><i class="k-sel"></i>Each seller</span>${h.found.length ? `<span><i class="k-new">◆</i>New seller found</span>` : ""}</div>
    <div class="phc" data-chart="${v.key}" role="img" aria-label="${esc(`${v.name} lowest price anywhere from ${fmtDate(h.start)} to ${fmtDate(h.today)}: ${h.allLo != null ? `between ${money(h.allLo)} and ${money(h.allHi)}` : "never in stock"}, ${h.now != null ? `now ${money(h.now)}` : "sold out now"}.`)}"></div>
    <div class="offers ph-t"><table><thead><tr><th>Seller</th><th class="r">Now</th><th class="r">Low</th><th class="r">High</th><th class="r ts">Tracked since</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${never.length ? `<p class="more">Also tracked, not in stock at any point since tracking began: ${never.map(s => esc(s.name)).join(", ")}.</p>` : ""}
    <p class="more"><a href="${vhref(v)}" data-open="${v.key}">See sellers for ${esc(v.name)}</a></p>
  </div>`;
}
// full chart, drawn after layout so text stays a real 11px at any width
function drawCharts() {
  document.querySelectorAll(".phc[data-chart]").forEach(el => {
    const v = D.byKey[el.dataset.chart], h = v?.ph; if (!h) return;
    const W = Math.max(260, el.clientWidth), H = 210, m = { l: 44, r: 52, t: 12, b: 26 };
    const ps = h.sellers.flatMap(s => s.daily).filter(p => p != null);
    if (!ps.length) { el.innerHTML = `<div class="empty">Never in stock at a seller that ships since tracking began.</div>`; return; }
    let lo = Math.min(...ps), hi = Math.max(...ps);
    if (hi - lo < 4) { lo -= 3; hi += 3; }
    const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi = hi + pad;
    const n = h.days.length, X = i => m.l + (n === 1 ? (W - m.l - m.r) / 2 : i * (W - m.l - m.r) / (n - 1)), Y = p => m.t + (hi - p) / (hi - lo) * (H - m.t - m.b);
    const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 3))), nice = [1, 2, 2.5, 5, 10].map(k => k * step).find(k => (hi - lo) / k <= 4) || step * 10;
    const ticks = []; for (let t = Math.ceil(lo / nice) * nice; t <= hi; t += nice) ticks.push(t);
    const path = arr => { let d = "", pen = false; arr.forEach((p, i) => { if (p == null) { pen = false; return; } const y = Y(p).toFixed(1); d += pen ? `H${X(i).toFixed(1)}V${y}` : `M${X(i).toFixed(1)} ${y}`; if (n === 1) d += `H${(X(i) + 1).toFixed(1)}`; pen = true; }); return d; };
    const nx = Math.min(W < 420 ? 3 : 5, n), xt = [...new Set(Array.from({ length: nx }, (_, k) => Math.round(k * (n - 1) / Math.max(1, nx - 1))))];
    const lowArr = h.low.map(x => x.p);
    const gaps = []; let g0 = null; lowArr.forEach((p, i) => { if (p == null && g0 == null) g0 = i; if ((p != null || i === n - 1) && g0 != null) { gaps.push([g0, p == null ? i : i - 1]); g0 = null; } });
    const end = lowArr[n - 1], minI = lowArr.indexOf(h.allLo);
    el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${gaps.map(([a, b]) => `<rect x="${X(a) - 3}" y="${m.t}" width="${Math.max(6, X(b) - X(a) + 6)}" height="${H - m.t - m.b}" class="gapband"/>`).join("")}
      ${ticks.map(t => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}" class="grid"/><text x="${m.l - 6}" y="${Y(t) + 4}" class="ax" text-anchor="end">${money(t)}</text>`).join("")}
      ${xt.map(i => `<text x="${X(i)}" y="${H - 7}" class="ax" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${fmtDate(h.days[i])}</text>`).join("")}
      ${h.sellers.map(s => `<path d="${path(s.daily)}" class="sel"/>`).join("")}
      <path d="${path(lowArr)}" class="lowln"/>
      ${minI >= 0 && end != null && h.allLo < end ? `<circle cx="${X(minI)}" cy="${Y(h.allLo)}" r="4" class="lowpt"/>` : ""}
      ${end != null ? `<circle cx="${X(n - 1)}" cy="${Y(end)}" r="4.5" class="lowend"/><text x="${X(n - 1) + 8}" y="${Y(end) + 4}" class="endlab">${money(end)}</text>` : ""}
      ${h.found.map(f => { const i = h.days.indexOf(f.date); return i < 0 ? "" : `<path d="M${X(i)} ${H - m.b - 7}l4 4-4 4-4-4z" class="newmk"/>`; }).join("")}
      <line class="xh" y1="${m.t}" y2="${H - m.b}" x1="0" x2="0" visibility="hidden"/><circle class="xhd" r="4.5" cx="0" cy="0" visibility="hidden"/>
      <rect class="hit" x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent"/>
    </svg><div class="tip" hidden></div>`;
    const svg = el.querySelector("svg"), tip = el.querySelector(".tip"), xh = el.querySelector(".xh"), xd = el.querySelector(".xhd");
    const show = ev => {
      const r = svg.getBoundingClientRect(), px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
      const i = clamp(Math.round((px - m.l) / ((W - m.l - m.r) / Math.max(1, n - 1))), 0, n - 1), x = h.low[i];
      xh.setAttribute("x1", X(i)); xh.setAttribute("x2", X(i)); xh.setAttribute("visibility", "visible");
      if (x.p != null) { xd.setAttribute("cx", X(i)); xd.setAttribute("cy", Y(x.p)); xd.setAttribute("visibility", "visible"); } else xd.setAttribute("visibility", "hidden");
      const others = h.sellers.filter(s => s.daily[i] != null && s.name !== x.who).sort((a, b) => a.daily[i] - b.daily[i]).slice(0, 4);
      tip.innerHTML = `<b>${fmtDate(x.date)}</b>${x.p != null ? `<div class="tl"><i class="k-low"></i>Lowest <b>${money(x.p)}</b><span>${esc(x.who)}</span></div>` : `<div class="tl">Sold out at every seller</div>`}${others.map(s => `<div class="tl"><i class="k-sel"></i>${money(s.daily[i])}<span>${esc(s.name)}</span></div>`).join("")}${h.found.filter(f => f.date === x.date).map(f => `<div class="tl nf">◆ Started tracking ${esc(f.name)}</div>`).join("")}`;
      tip.hidden = false;
      const tw = tip.offsetWidth; tip.style.left = clamp(X(i) + 12 + tw > W ? X(i) - tw - 12 : X(i) + 12, 0, Math.max(0, W - tw)) + "px"; tip.style.top = "8px";
    };
    const hide = () => { tip.hidden = true; xh.setAttribute("visibility", "hidden"); xd.setAttribute("visibility", "hidden"); };
    svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show); svg.addEventListener("pointerleave", hide);
  });
}
let rzT; addEventListener("resize", () => { clearTimeout(rzT); rzT = setTimeout(() => { if (S.view === "prices") drawCharts(); }, 150); });

// ---------------------------------------------------------------- views
const VEG = { sold: [["all", "Plants & seeds"], ["plant", "Live plants & roots"], ["seed", "Seeds"]], named: [["all", "All"], ["named", "Named cultivars"], ["species", "Plain species"]] };
const isVegF = f => f?.group_by === "crop";
const vegOn = () => !!isVegF(D.fruits.find(f => f.id === S.fruit));
const vegFiltering = () => vegOn() && (!!S.crop || S.vsold !== "all" || S.vnamed !== "all");
function vegBar(vs) {
  const crops = {};
  for (const v of vs) { const c = crops[v.crop] ||= { name: v.crop_name, n: 0, live: 0 }; c.n++; if (v.inStock) c.live++; }
  const opts = Object.entries(crops).sort((a, b) => a[1].name.localeCompare(b[1].name));
  if (S.crop && !crops[S.crop]) S.crop = "";
  const seg = (key, cur) => `<span class="seg" role="group">${VEG[key].map(([k, t]) => `<button data-veg="${key}" data-v="${k}" aria-pressed="${cur === k}">${t}</button>`).join("")}</span>`;
  return `<div class="vegbar" role="group" aria-label="Vegetable filters">
    <label>Crop <select id="cropsel" aria-label="Crop"><option value="">All ${opts.length} crops</option>${opts.map(([id, c]) => `<option value="${esc(id)}" ${S.crop === id ? "selected" : ""}>${esc(c.name)} (${c.live} in stock)</option>`).join("")}</select></label>
    ${seg("sold", S.vsold)}${seg("named", S.vnamed)}
  </div>`;
}
const pubScope = s => String(s || "").replace(/\s*\(Annandale, NJ\)/g, "");
function matches(v) {
  if (v.crop && S.fruit === v.fruit) {
    if (S.crop && v.crop !== S.crop) return false;
    if (S.vsold !== "all" && v.sold !== S.vsold) return false;
    if (S.vnamed !== "all" && (S.vnamed === "named") !== !!v.named) return false;
  }
  const q = S.q.trim().toLowerCase();
  if (q) {
    const hay = [v.name, v.summary, lineOf(v), v.F.name, v.color, v.crop_name, v.latin, ...(v.tags || []), ...(v.aliases || []), v.breeder?.name, ...(v.awards || []), ...v.offers.map(o => o.n.name), ...v.out.map(o => o.n.name)].join(" ").toLowerCase();
    if (!q.split(/\s+/).every(t => hay.includes(t))) return false;
  }
  const b = v.best, f = S.f;
  if (S.forms.size && !v.offers.some(o => S.forms.has(o.form))) return false;
  if (f.has("watched") && !S.starred.has(v.key)) return false;
  if (f.has("notmine") && owns(v.key)) return false;
  if (!b) return !["confirmed", "budget", "new", "shipsnow", "drops", "sale"].some(k => f.has(k)) && (!f.has("award") || v.awards?.length) && (!f.has("pedigree") || v.breeder);
  if (f.has("confirmed") && !v.offers.some(o => o.ok)) return false;
  if (f.has("award") && !v.awards?.length) return false;
  if (f.has("pedigree") && !v.breeder) return false;
  if (f.has("budget") && !(b.mid != null && b.hi <= (v.F.budget_under || 50))) return false;
  if (f.has("new") && !v.fresh) return false;
  if (f.has("sale") && !v.offers.some(o => o.sale)) return false;
  if (f.has("drops") && !(v.ph && (v.ph.pct < 0 || v.ph.badges.some(b => b === "lowest" || b === "low30")))) return false;
  if (f.has("shipsnow") && !v.offers.some(o => safeMode() ? safeShip(o) : !o.pickup)) return false;
  return true;
}
const SORTS = {
  deal: (a, b) => b.score - a.score,
  price: (a, b) => (a.best?.mid ?? 1e9) - (b.best?.mid ?? 1e9),
  name: (a, b) => a.name.localeCompare(b.name),
  sellers: (a, b) => b.offers.length - a.offers.length || a.best.mid - b.best.mid,
};
// in the All view, take the best of each fruit in turn so one fruit can't crowd out the rest
// last night's checks: one summary line, details in a drawer that starts closed
function nightTally(runs) {
  const t = { back: 0, out: 0, price: 0, added: 0 };
  for (const { f, r } of runs) {
    const fd = D.meta[f.id]?.fd; if (!fd || !r.date) continue;
    for (const l of fd.listings) {
      const h = l.history || [];
      const i = h.findIndex(e => e.date === r.date); if (i < 0) continue;
      let j = i; while (j + 1 < h.length && h[j + 1].date === r.date) j++;
      const a = h[j], b = i > 0 ? h[i - 1] : null;
      if (!b) t.added++;
      else if (a.status === "in_stock" && b.status !== "in_stock") t.back++;
      else if (b.status === "in_stock" && a.status !== "in_stock") t.out++;
      else if (a.price !== b.price) t.price++;
    }
  }
  return t;
}
function statusHTML(runs) {
  const t = nightTally(runs), last = runs.map(x => x.r.date).filter(Boolean).sort().pop();
  const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const bits = [t.back && pl(t.back, "back in stock", "back in stock"), t.out && pl(t.out, "sold out", "sold out"),
                t.price && pl(t.price, "price change", "price changes"), t.added && pl(t.added, "new listing", "new listings")].filter(Boolean);
  return `<details class="status" id="nightly"${S.statusOpen ? " open" : ""}>
    <summary><span class="dot"></span><span><b>Latest update</b>${last ? ` · ${fmtDate(last)}` : ""}${bits.length ? ` · ${bits.join(", ")}` : " · no stock or price changes"}</span><span class="more-lbl">${S.statusOpen ? "Hide" : "Details"}</span></summary>
    ${runs.map(({ f, r }) => `<p class="run"><b>${esc(f.plural)}</b> checked <b>${fmtDate(r.date)}</b><span class="run-sum">${esc(r.summary || "")}</span></p>`).join("")}
    <p class="run muted">This box lists each fruit's latest catalog or price run. Each seller's own check date shows on the variety page.</p>
  </details>`;
}

// nurseries counted as businesses: two ids for the same website count once
function nurseryCount(fds) {
  const used = new Set();
  for (const fd of fds) { const N = Object.fromEntries((fd.nurseries || []).map(n => [n.id, n]));
    for (const l of fd.listings || []) { const n = N[l.nursery]; let h = ""; try { h = new URL(n?.url || "").hostname.replace(/^www\./, ""); } catch {} used.add(h || l.nursery); } }
  return used.size;
}
// the date most in-stock prices were last checked, across every fruit
function pricesCheckedLabel() {
  const ds = D.fruits.filter(f => D.meta[f.id]).flatMap(f => D.meta[f.id].fd.listings.filter(l => l.status === "in_stock" && l.last_checked).map(l => l.last_checked)).sort();
  return ds.length ? `Most prices checked ${fmtDate(ds[Math.floor(ds.length / 2)])}` : "Prices checked regularly";
}
const HOME_TITLE = "FruitHound — Compare Rare Fruit Tree & Berry Prices (Delivered)";
// one short line from a run summary: drop the cultivar list after the colon, cap the length
function updLine(txt) {
  let t = String(txt || "").trim().replace(/^catalog:\s*/i, ""); t = t.charAt(0).toUpperCase() + t.slice(1);
  const c = t.indexOf(": "); if (c > 20) t = t.slice(0, c);
  t = t.replace(/[.;]\s.*$/, "").replace(/\.$/, "");
  return t.length > 110 ? t.slice(0, 107).replace(/\s+\S*$/, "") + "…" : t;
}
function updatesStrip(runs) {
  const recent = runs.filter(x => x.r.date && x.r.summary).sort((a, b) => b.r.date.localeCompare(a.r.date) || a.f.plural.localeCompare(b.f.plural)).slice(0, 3);
  if (!recent.length) return statusHTML(runs);
  return `<section class="upd" aria-labelledby="upd-h">
    <div class="upd-head"><h2 class="h2" id="upd-h">Latest catalog updates</h2><a href="#updates" data-go="updates">View all updates →</a></div>
    <ul>${recent.map(({ f, r }) => `<li><time datetime="${esc(r.date)}">${fmtDate(r.date)}</time><b>${esc(f.plural)}</b><span>${esc(updLine(r.summary))}</span></li>`).join("")}</ul>
  </section>`;
}
// history_log lines start "Dec 14: ..."; place each in the year that keeps it on or before the latest check
function updatesView() {
  const fs = D.fruits.filter(f => D.meta[f.id]);
  const latest = fs.map(f => D.meta[f.id].fd.last_run?.date).filter(Boolean).sort().pop() || new Date().toISOString().slice(0, 10);
  const [ly, lm, ld] = latest.split("-").map(Number), items = [];
  for (const f of fs) for (const line of D.meta[f.id].fd.history_log || []) {
    const m = /^([A-Z][a-z]{2}) (\d{1,2}):\s*(.*)$/s.exec(line); if (!m) continue;
    const mi = MON.indexOf(m[1]); if (mi < 0) continue;
    const y = (mi + 1) * 100 + +m[2] > lm * 100 + ld ? ly - 1 : ly;
    items.push({ f, iso: `${y}-${String(mi + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`, txt: m[3] });
  }
  items.sort((a, b) => b.iso.localeCompare(a.iso) || a.f.plural.localeCompare(b.f.plural));
  const byDay = []; for (const it of items) { const g = byDay[byDay.length - 1]; if (g && g.iso === it.iso) g.list.push(it); else byDay.push({ iso: it.iso, list: [it] }); }
  const runs = fs.map(f => ({ f, r: D.meta[f.id].fd.last_run || {} }));
  return `<div class="wg-head"><div><h1>Catalog updates</h1><p>Every change to the catalog, newest first: new varieties, new sellers and corrections. Each seller's price check date shows on its variety page.</p></div><a href="#" data-go="home">← All plants</a></div>
  ${statusHTML(runs)}
  ${byDay.length ? byDay.map(g => `<section class="updday" aria-labelledby="d-${g.iso}"><h2 class="h2" id="d-${g.iso}">${fmtDate(g.iso)}${g.iso.slice(0, 4) !== String(ly) ? `, ${g.iso.slice(0, 4)}` : ""}</h2>
    ${g.list.map(it => `<p class="updrow"><b>${esc(it.f.plural)}</b> ${esc(it.txt)}</p>`).join("")}</section>`).join("") : `<div class="empty">No catalog changes recorded yet.</div>`}`;
}

function frontpage(live, n) {
  const sorted = [...live].filter(v => v.best.mid != null && !v.best.suspect).sort(SORTS.deal);
  if (S.fruit !== "all") return sorted.slice(0, n);
  const byF = {}; for (const v of sorted) (byF[v.fruit] ||= []).push(v);
  const out = []; while (out.length < n && Object.values(byF).some(a => a.length)) for (const a of Object.values(byF)) if (a.length && out.length < n) out.push(a.shift());
  return out.sort(SORTS.deal);
}

// ---------------------------------------------------------------- help tips (tap, hover or focus a "?")
const TIPS = {
  delivered: "Delivered price = the nursery's price for one plant plus shipping to your ZIP code, before sales tax. A “~” means the shipping part is an estimate; a “†” means the last check couldn't confirm the price.",
  est: "This nursery doesn't publish its shipping rates, so shipping is estimated from distance and the total is shown as a range.",
  unconf: "The last check couldn't confirm this price or that it's still in stock. Treat it as a ceiling and check the nursery's page.",
  from: "This is the price of the smallest size the nursery sells. Bigger sizes cost more.",
  best: "The lowest delivered prices compared with what other sellers charge and the usual price for that fruit. Exact prices rank above estimates.",
  watch: "Watching keeps a variety on your list. When it comes back in stock it's called out at the top of the page.",
  sold: "No nursery we check has these in stock right now. They move back up automatically when one restocks.",
  wagon: "Your shopping list. Add plants from any nursery and the wagon works out the cheapest set of orders. You pay on each nursery's own site.",
  sale: "Marked on sale = the nursery itself shows a marked-down price. Price dropped = the plant costs less than at any point in the last 30 days.",
  history: "Plant price only, without shipping. The bold line is the lowest in-stock price at any seller; thin lines are individual sellers. The % compares today with 30 days ago.",
  sort: "Best deal ranks by delivered price against other sellers and the usual price for that fruit.",
};
const tip = (k, label) => `<button type="button" class="q" data-tip="${esc(TIPS[k] || k)}" aria-label="${esc(label || "What does this mean?")}">?</button>`;
const tipPop = document.createElement("div"); tipPop.className = "tipPop"; tipPop.id = "tipPop"; tipPop.setAttribute("role", "tooltip"); tipPop.hidden = true; document.body.appendChild(tipPop);
let tipFor = null, tipPinned = false;
function tipShow(el, pin) {
  if (tipFor && tipFor !== el) tipFor.removeAttribute("aria-expanded");
  tipFor = el; tipPinned = !!pin; tipPop.textContent = el.dataset.tip; tipPop.hidden = false;
  if (el.classList.contains("q")) el.setAttribute("aria-expanded", "true");
  const r = el.getBoundingClientRect(), w = Math.min(300, innerWidth - 24);
  tipPop.style.width = w + "px";
  const h = tipPop.offsetHeight;
  let y = r.bottom + 8; if (y + h > innerHeight - 8 && r.top - h - 8 > 0) y = r.top - h - 8;
  tipPop.style.left = clamp(r.left + r.width / 2 - w / 2, 12, innerWidth - w - 12) + "px"; tipPop.style.top = y + "px";
}
function tipHide() { if (tipFor) tipFor.removeAttribute("aria-expanded"); tipFor = null; tipPinned = false; tipPop.hidden = true; }
document.addEventListener("click", e => {
  const q = e.target.closest?.(".q[data-tip]");
  if (q) { e.preventDefault(); e.stopPropagation(); if (tipFor === q && tipPinned) tipHide(); else tipShow(q, true); return; }
  if (tipFor) tipHide();
}, true);
document.addEventListener("mouseover", e => {
  if (!matchMedia("(hover:hover)").matches || tipPinned) return;
  const t = e.target.closest?.("[data-tip]");
  if (t) { if (t !== tipFor) tipShow(t, false); } else if (tipFor) tipHide();
});
document.addEventListener("focusin", e => { const q = e.target.closest?.(".q[data-tip]"); if (q && !tipPinned) tipShow(q, false); });
document.addEventListener("focusout", e => { if (tipFor && !tipPinned && e.target === tipFor) tipHide(); });
document.addEventListener("scroll", () => { if (tipFor) tipHide(); }, { passive: true, capture: true });
document.addEventListener("keydown", e => { if (e.key === "Escape") { if (tipFor) tipHide(); closeMore(); } });

// ---------------------------------------------------------------- navigation, paging, filters
S.crop = ""; S.vsold = "all"; S.vnamed = "all";
S.lims = {}; S.limSig = ""; S.filtersOpen = false; S.soldOpen = false; S.soldKey = null; S.allOffers = null; S.intro = store.get("rfd.intro", true);
const NAV_OF = { variety: "dealsBtn", compare: "dealsBtn", board: "dealsBtn", sales: "salesBtn", seeds: "seedsBtn", wagon: "wagonBtn", prices: "moreBtn", about: "moreBtn", updates: "moreBtn" };
const SUB_OF = {};
function navState() {
  for (const id of ["dealsBtn", "salesBtn", "seedsBtn", "wagonBtn", "moreBtn", "histBtn", "aboutBtn"]) {
    const b = $("#" + id); if (!b) continue;
    if ((NAV_OF[S.view] === id || SUB_OF[S.view] === id) && !(id === "dealsBtn" && vegOn())) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  const vb = $("#vegBtn"); if (vb) { if (NAV_OF[S.view] === "dealsBtn" && vegOn()) vb.setAttribute("aria-current", "page"); else vb.removeAttribute("aria-current"); }
  const wt = $("#wagonTop"); if (wt) { if (S.view === "wagon") wt.setAttribute("aria-current", "page"); else wt.removeAttribute("aria-current"); }
  const fb = $("#fruitbar"); if (fb) fb.hidden = !(S.view === "sales" || S.view === "prices" || (S.view === "board" && S.fruit !== "all"));
}
function closeMore() { const m = $("#moreMenu"); if (m && !m.hidden) { m.hidden = true; $("#moreBtn").setAttribute("aria-expanded", "false"); } }
document.addEventListener("click", e => {
  const mb = e.target.closest?.("#moreBtn");
  if (mb) { const m = $("#moreMenu"); m.hidden = !m.hidden; mb.setAttribute("aria-expanded", String(!m.hidden)); return; }
  closeMore();
});
// long lists show a first page and a "show more" button
function paged(list, id, size, keepKey) {
  let lim = S.lims[id] || size;
  if (keepKey) { const i = list.findIndex(v => v.key === keepKey); if (i >= lim) lim = S.lims[id] = i + 3; }
  const left = list.length - lim;
  return { page: list.slice(0, lim), more: left > 0 ? `<button class="morebtn" data-more="${id}" data-size="${size}">Show ${Math.min(size, left)} more <span>(${left} left)</span></button>` : "" };
}
const FILTER_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4h12M4.5 8h7M7 12h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
function filterGroups(budgetNote) {
  const home = D.shipTo === HOME_ZIP;
  const mine = [];
  if (S.starred.size || S.f.has("watched")) mine.push(["watched", "★ Watching", "Only varieties on your watch list."]);
  return [
    ["Price", [["sale", "On sale", "The nursery shows a marked-down price."], ["drops", "Price dropped", "The lowest plant price is below where it was 30 days ago, or is the lowest we've seen."],
               ["budget", "Budget picks", "Low delivered price for its fruit: " + budgetNote + "."], ["confirmed", "Exact prices only", "Hide estimates. Only plants where both the price and the shipping cost are published."]]],
    ["Variety", [["award", "Award winners", "Won a documented contest or festival, or a trial award such as the RHS Award of Garden Merit."], ["pedigree", "Known breeder", "Released by a university program or a named breeder."],
                 ["new", "New this week", "A seller started listing it in the last few days."]]],
    ["Shipping", [["shipsnow", home ? "Safe to ship this season" : "Ships to " + D.shipTo, home ? "The nursery ships dormant plants or times shipping to our zone, so nothing arrives leafed-out into a freeze." : "Leave out pickup-only sellers."]]],
    ...(mine.length ? [["Yours", mine]] : []),
  ];
}
const SORT_LABEL = { deal: "Best deal", price: "Lowest price", sellers: "Most sellers", name: "A–Z" };

// short organic-growing note on fruit pages
function growNote() {
  return `<section class="grownote" aria-labelledby="gn-h"><h2 class="h2" id="gn-h">Grow it yourself, grow it clean</h2>
    <p>When you grow your own fruit, you decide what goes on it. Most of the plants on FruitHound, like pawpaws, persimmons, honeyberries and hardy kiwis, have few pests in home gardens and rarely need spraying, so growing them organically is easy. A backyard tree also skips the packing, cold storage and long trucking that store fruit goes through, and a single planting can feed you for decades. Good soil, compost and mulch do most of the work.</p></section>`;
}

// home section for perennial vegetables: their own block, one tile per crop
function vegHome(live) {
  return D.fruits.filter(f => D.meta[f.id] && isVegF(f)).map(f => {
    const vs = D.all.filter(v => v.fruit === f.id), crops = {};
    for (const v of vs) { const c = crops[v.crop] ||= { name: v.crop_name, vs: [], lows: [] }; c.vs.push(v); if (v.inStock) { const b = v.best; if (b && b.lo != null && !b.suspect && !b.pickup) c.lows.push(b.lo); } }
    const nLive = vs.filter(v => v.inStock).length;
    const top = Object.entries(crops).map(([id, c]) => [id, c, c.vs.filter(v => v.inStock).length]).sort((a, b) => b[1].vs.length - a[1].vs.length || b[2] - a[2] || a[1].name.localeCompare(b[1].name)).slice(0, 8);
    return `<div class="secthead"><h2 class="h2">${esc(f.plural)}</h2><a href="${PATH(f.id)}" data-fruit="${f.id}">All ${Object.keys(crops).length} crops →</a></div>
  <p class="vegintro">Plant once, harvest for years: asparagus, rhubarb, sunchokes, sea kale and more. ${nLive} in stock now.</p>
  <div class="ctiles">${top.map(([id, c, n]) => {
      const rep = [...c.vs.filter(v => v.inStock)].sort(SORTS.deal)[0] || c.vs[0], lo = c.lows.sort((a, b) => a - b)[0];
      return `<a class="ctile" href="${PATH(f.id)}" data-vegcrop="${f.id}:${esc(id)}"><span class="art">${fruitArt(rep)}</span><b>${esc(c.name)}</b><small><span>${n ? `${n} in stock` : "sold out for now"}</span>${lo != null ? `<em>from ${money(Math.round(lo))}</em>` : ""}</small></a>`;
    }).join("")}</div>`;
  }).join("");
}
function fruitTiles() {
  return D.fruits.filter(f => D.meta[f.id] && !isVegF(f)).map(f => {
    const live = D.all.filter(v => v.fruit === f.id && v.inStock);
    const lows = live.map(v => v.best).filter(b => b && b.lo != null && !b.suspect && !b.pickup).map(b => b.lo).sort((a, b) => a - b);
    const rep = [...live].sort(SORTS.deal)[0] || D.all.find(v => v.fruit === f.id);
    return `<button class="ftile" data-fruit="${f.id}"><span class="art">${rep ? fruitArt(rep) : ""}</span><span class="fn">${esc(f.plural)}</span><span class="fs">${live.length ? `${live.length} in stock${lows.length ? `<br>from ${money(Math.round(lows[0]))}` : ""}` : "sold out for now"}</span></button>`;
  }).join("");
}

function boardView() {
  const inView = v => S.fruit === "all" || v.fruit === S.fruit;
  const vs = D.all.filter(inView);
  const fruitsInView = S.fruit === "all" ? D.fruits.filter(f => D.meta[f.id]) : D.fruits.filter(f => f.id === S.fruit && D.meta[f.id]);
  const listings = fruitsInView.flatMap(f => D.meta[f.id].fd.listings);
  const live = vs.filter(v => v.inStock), watch = vs.filter(v => !v.inStock);
  const shownLive = live.filter(matches).sort(SORTS[S.sort] || SORTS.deal);
  const shownWatch = watch.filter(matches).sort((a, b) => !!S.starred.has(b.key) - !!S.starred.has(a.key) || (b.awards?.length || 0) - (a.awards?.length || 0) || !!b.breeder - !!a.breeder || b.out.length - a.out.length);
  const one = S.fruit !== "all" ? fruitsInView[0] : null;
  const nF = S.f.size + S.forms.size, searching = !!S.q.trim(), filtering = searching || nF > 0 || vegFiltering();
  const home = !one && !filtering;
  const top = filtering ? [] : frontpage(live.filter(v => !owns(v.key)), one ? 3 : 6);
  const nNurs = nurseryCount(D.fruits.filter(f => D.meta[f.id]).map(f => D.meta[f.id].fd));
  const watchedBack = live.filter(v => S.starred.has(v.key));
  const runs = fruitsInView.map(f => ({ f, r: D.meta[f.id].fd.last_run || {} }));
  const budgetNote = fruitsInView.map(f => `${f.plural.toLowerCase()} under $${f.budget_under}`).join(", ");
  const groups = filterGroups(budgetNote), flabel = Object.fromEntries(groups.flatMap(g => g[1]).map(([k, t]) => [k, t]));
  const L = paged(shownLive, "live", home ? 10 : 20, S.open), Wd = paged(shownWatch, "sold", 12, S.soldKey);
  const soldOpen = S.soldOpen || (filtering && !shownLive.length && shownWatch.length > 0);
  const listTitle = searching ? `Results for “${esc(S.q.trim())}”` : one ? `${esc(one.plural)} in stock` : "All varieties in stock";
  const hasVeg = D.fruits.some(f => f.group_by === "crop" && D.meta[f.id]);

  const head = home ? `
  <section class="hero" aria-labelledby="hero-h">
    <h1 id="hero-h">Rare fruit plants, priced to your door</h1>
    <p>We keep checking ${nNurs} nurseries for hard-to-find named varieties and show what each one really costs with shipping to ${esc(D.shipTo)}. You order straight from the nursery.</p>
    ${S.intro ? `<div class="steps" aria-label="How it works">
      <div class="st"><i>1</i><b>Pick a fruit${hasVeg ? " or vegetable" : ""}</b><span>or search for a variety by name.</span></div>
      <div class="st"><i>2</i><b>Compare sellers</b><span>Prices already include shipping.</span></div>
      <div class="st"><i>3</i><b>Add to your wagon</b><span>It finds the cheapest way to order everything.</span></div>
      <button class="linkbtn x" data-introx>Got it, hide this</button></div>` : ""}
  </section>
  <section aria-labelledby="pick-h"><div class="h2row"><h2 id="pick-h">Pick a fruit${hasVeg ? " or vegetable" : ""}</h2></div><div class="ftiles">${fruitTiles()}</div></section>`
  : one && !searching ? `
  <div class="fhead"><h1>${esc(one.plural)}</h1>${one.latin ? `<p class="latin">${esc(one.latin)}</p>` : ""}
    ${one.group_by === "crop" ? `<p class="vegnote">Named cultivars are listed separately from the plain species, and seed packets separately from live plants, so a crop can have several rows. Use the filters below to narrow by crop, to named cultivars only, or to plants or seeds.</p>` : ""}
    ${D.meta[one.id].fd.scope ? `<details><summary>What's included</summary><p>${esc(pubScope(D.meta[one.id].fd.scope))}</p></details>` : ""}</div>` : "";

  return `${head}
  ${top.length ? `<section aria-labelledby="fp-h"><div class="h2row"><h2 id="fp-h">${one ? "Best deals today" : "Today's best deals"}${tip("best")}</h2></div>
    <div class="fp">${top.map(dealCard).join("")}</div></section>` : ""}
  ${D.shipTo !== HOME_ZIP ? `<p class="run muted zipnote">Priced for ZIP ${esc(D.shipTo)} (${esc(D.shipState)}): exact where a nursery publishes its rates, otherwise estimated from distance.${D.blocked ? ` ${D.blocked} nurser${D.blocked > 1 ? "ies don't" : "y doesn't"} ship some of these plants to ${esc(D.shipState)}, so those listings are left out.` : ""}</p>` : ""}

  <section aria-labelledby="all-h">
    <div class="h2row"><h2 id="all-h">${listTitle}</h2><span class="ct">${shownLive.length}${shownLive.length !== live.length ? ` of ${live.length}` : ""} variet${shownLive.length === 1 ? "y" : "ies"} · prices are delivered to ${esc(D.shipTo)}${tip("delivered")}</span></div>
    ${watchedBack.length ? `<p class="watchback"><b>★ In stock from your watch list:</b> ${watchedBack.map(v => `<a href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a>`).join(", ")}</p>` : ""}
    ${one?.group_by === "crop" ? vegBar(vs) : ""}
    <div class="toolbar">
      <button class="btn ghost" data-ftoggle aria-expanded="${S.filtersOpen}" aria-controls="fpanel">${FILTER_ICON}Filters${nF ? ` (${nF})` : ""}</button>
      ${!S.filtersOpen && nF ? `<span class="on">${[...S.f].map(k => `<button class="chip x" data-f="${k}" aria-label="Remove filter ${esc(flabel[k] || k)}">${esc(flabel[k] || k)}</button>`).join("")}${[...S.forms].map(k => `<button class="chip x" data-form="${k}" aria-label="Remove filter ${esc(FORM_LABEL[k])}">${esc(FORM_LABEL[k])}</button>`).join("")}<button class="linkbtn" data-clearf>Clear all</button></span>` : ""}
      <select id="sort" aria-label="Sort by">${Object.entries(SORT_LABEL).map(([k, t]) => `<option value="${k}">Sort: ${t}</option>`).join("")}</select>
    </div>
    ${S.filtersOpen ? `<div class="fpanel" id="fpanel">
      ${groups.map(([g, items]) => `<div class="fgroup"><span>${g}</span><div>${items.map(([k, t, why]) => `<button class="chip" data-f="${k}" aria-pressed="${S.f.has(k)}" data-tip="${esc(why)}">${esc(t)}</button>`).join("")}</div></div>`).join("")}
      <div class="fgroup"><span>Plant form</span><div>${FORMS.map(([k, t]) => `<button class="chip" data-form="${k}" aria-pressed="${S.forms.has(k)}">${t}</button>`).join("")}</div></div>
      ${safeMode() ? `<p class="note"><b>Safe to ship this season:</b> open a variety to see every seller's timing; safe sellers are listed first.</p>` : ""}
      ${nF ? `<div><button class="linkbtn" data-clearf>Clear all filters</button></div>` : ""}
    </div>` : ""}
    <div class="list">${L.page.length ? L.page.map(rowHTML).join("") : `<div class="empty">${watch.filter(matches).length ? "Nothing in stock matches, but there are sold-out matches below." : "Nothing matches."} ${filtering ? `<button class="linkbtn" data-clearf>Clear search and filters</button>` : ""}</div>`}</div>
    ${L.more}
  </section>

  ${shownWatch.length ? `<details class="soldout" id="soldout"${soldOpen ? " open" : ""}>
    <summary>Sold out everywhere right now <span class="ct">${shownWatch.length} variet${shownWatch.length === 1 ? "y" : "ies"}</span>${ICON.chev}</summary>
    <p>No nursery we check has these right now. They move back up as soon as a check finds one in stock. Tap <b>Watch</b> to have a variety called out when it returns.</p>
    <div class="wl">${Wd.page.map(watchCard).join("")}</div>${Wd.more}
  </details>` : ""}

  ${statusHTML(runs)}
  <div class="foot"><p>Prices don't include sales tax, and stock can change during the day, so check the nursery's page before you order.</p>
    ${affDisclose()}<p><a href="#about" data-go="about">How prices and checks work</a> · <a href="about/">About FruitHound</a> · <a href="privacy/">Privacy policy</a></p></div>`;
}

function aboutView() {
  const fs = D.fruits.filter(f => D.meta[f.id]);
  const listings = fs.flatMap(f => D.meta[f.id].fd.listings);
  const nIn = listings.filter(l => l.status === "in_stock").length, nNurs = nurseryCount(D.fruits.filter(f => D.meta[f.id]).map(f => D.meta[f.id].fd));
  const live = D.all.filter(v => v.inStock).length;
  const runs = fs.map(f => ({ f, r: D.meta[f.id].fd.last_run || {} }));
  return `<div class="wg-head"><div><h1>How it works</h1>
    <p>FruitHound finds who has a specific named variety in stock and what it costs delivered. Nothing is sold here: you buy from the nursery. <a href="about/">Who runs FruitHound →</a></p></div></div>
  <div class="about">
    <div class="box"><h3>Three steps</h3><ol>
      <li><b>Pick a fruit or vegetable</b> or search for a variety. Each row shows the lowest delivered price we found.</li>
      <li><b>Open a variety</b> to compare every seller: plant price, shipping, and whether it's a safe time of year for them to ship.</li>
      <li><b>Add plants to your wagon.</b> A pawpaw needs a partner and a kiwi needs a mate, so most plantings are several plants. The wagon works out which nurseries to order from so the whole list costs the least, shipping included.</li></ol></div>
    <div class="box"><h3>Reading a price</h3><div class="legend">
      <span><span class="total t-ok">$59.15</span> exact: the nursery publishes both the price and its shipping rate</span>
      <span><span class="total t-est">~$56–66</span> estimate: shipping isn't published, so the total is a range</span>
      <span><span class="total t-est">$89†</span> unconfirmed: the last check couldn't confirm the price or stock</span>
    </div><p style="margin-top:10px">A delivered price is one plant plus shipping to ZIP ${esc(D.shipTo)}, before sales tax. “From” prices are the smallest size offered. Pickup-only sellers show the price with no shipping. Change the ZIP at the top of the page to reprice everything for another address.</p></div>
    <div class="box"><h3>How prices are checked</h3>
      <p>Each nursery's website is visited on a regular schedule and all of its fruit is updated together. Sold-out plants drop to the sold-out section, restocks move back up, and price changes are saved to the price history. Each fruit also gets a fresh search for new sellers about every 9 days.</p>
      <div class="stats"><div class="stat"><div class="v">${D.all.length}</div><div class="l">varieties tracked</div></div><div class="stat"><div class="v">${live}</div><div class="l">in stock now</div></div><div class="stat"><div class="v">${nNurs}</div><div class="l">nurseries</div></div>
        <div class="stat"><div class="v">${listings.length}</div><div class="l">seller listings</div></div><div class="stat"><div class="v">${nIn}</div><div class="l">buyable listings</div></div><div class="stat"><div class="v">${fs.length}</div><div class="l">fruits</div></div></div>
      ${statusHTML(runs)}</div>
    <div class="box"><h3>Badges</h3><div class="legend">
      <span><span class="b award">${ICON.award}Award winner</span> documented contest or festival win, or a trial award such as the RHS AGM</span>
      <span><span class="b school">${ICON.school}University</span> released by a university program</span>
      <span><span class="b grower">${ICON.grower}Breeder</span> from a named breeder or grower</span>
      <span><span class="b sale">${ICON.tag}On sale</span> the nursery shows a marked-down price</span>
      <span><span class="flag tm-safe">Safe timing</span> the nursery ships dormant plants or times shipping to the hardiness zone</span>
    </div></div>
    <div class="box"><h3>What's tracked</h3>${fs.map(f => `<details class="fold"><summary>${esc(f.plural)}</summary><p>${esc(pubScope(D.meta[f.id].fd.scope))}${f.log?.url ? ` <a href="${esc(f.log.url)}" target="_blank" rel="noopener">Full log</a>` : ""}</p></details>`).join("")}
      ${D.fruits.filter(f => !D.meta[f.id]).length ? `<p style="margin-top:8px">Coming later: ${esc(D.fruits.filter(f => !D.meta[f.id]).map(f => f.plural).join(", "))}.</p>` : ""}</div>
    <div class="box"><h3>Your wagon and watch list</h3><p>${SYNC.on ? "You're signed in as the owner, so these are saved to your account and follow you between devices." : "These are saved in this browser on this device. They won't follow you to another device or browser."}</p></div>
  </div>`;
}

// ---------------------------------------------------------------- seeds page (loaded the first time it's opened)
const SEEDS_PAGE = { state: "idle" };
function seedsView() {
  const host = $("#seedsHost");
  if (SEEDS_PAGE.state === "ready" || SEEDS_PAGE.state === "loading") return;
  SEEDS_PAGE.state = "loading";
  host.innerHTML = `<div class="loading">Loading the seed list…</div>`;
  const fail = () => { SEEDS_PAGE.state = "idle"; host.innerHTML = `<div class="loading">The seed list didn't load. <button class="linkbtn" data-go="seeds">Try again</button></div>`; };
  const s = document.createElement("script");
  s.src = (document.querySelector('meta[name="rfd-seeds-src"]')?.content || "seeds/seeds.js");
  s.onload = () => { try { host.innerHTML = ""; window.RFDSeeds.mount(host); SEEDS_PAGE.state = "ready"; } catch (e) { console.warn("seed page failed", e); fail(); } };
  s.onerror = fail;
  document.head.appendChild(s);
}


// ================================================================ redesign (Nov 2026)
// One-liners, growing traits, the home page, fruit pages, variety profiles and compare.
const LINES = {"pawpaw.allegheny":"The early one that crops so heavily you'll want to thin it","pawpaw.bennys-favorite":"The festival favorite for classic pawpaw flavor","pawpaw.cricket-hill-garden-select":"The budget house pick, with no known pedigree","pawpaw.dale":"The big-fruited contest winner (per its nursery)","pawpaw.davis":"The Corwin Davis orchard selection, lightly documented","pawpaw.green-river-belle":"The one with a cinnamon finish that sets fruit through rough springs","pawpaw.ixl":"The very-late heirloom that stretches your season","pawpaw.jerrys-big-girl":"The one that grows the biggest pawpaws — some top a pound","pawpaw.kentucky-champion":"The early one with yellow-orange flesh","pawpaw.ksu-atwood":"The productive, disease-resistant all-rounder","pawpaw.ksu-benson":"The low-seed one that shrugs off leaf spot","pawpaw.ksu-chappell":"The fastest-growing KSU tree, with fruit that pulls free of its seeds","pawpaw.ksu-dunnigan":"The newest KSU release, still proving itself","pawpaw.ksu-pompers-choice":"The one that tastes the most tropical","pawpaw.ky-legend-titan":"The giant with pineapple flavor and very few seeds","pawpaw.lehmans-chiffon":"The creamy-textured heavy cropper","pawpaw.lehmans-delight-275-48":"The two-time Biggest Pawpaw champ","pawpaw.mango":"The vigorous one — named mango, but doesn't taste like it","pawpaw.marias-joy-166-13":"The big-fruited one growers can't agree on","pawpaw.mitchell":"The large, round one with an airy texture and excellent flavor","pawpaw.nc-1":"The Canadian-bred one with bold, strong flavor","pawpaw.nyomis-delicious":"The super-sweet, citrusy one with no musky aftertaste","pawpaw.overleese":"The classic that keeps longer after picking than most","pawpaw.pa-golden-3":"The heavy-yielding wild type — eat it fast, it doesn't keep","pawpaw.potomac":"The fast-growing tree that fruits young, with big sweet fruit","pawpaw.prolific":"The mild workhorse parent of many better varieties","pawpaw.rebeccas-gold":"The very late, hardy one for stretching the harvest","pawpaw.saa-zimmerman":"The hardy one that spreads into a patch","pawpaw.shenandoah":"The mildest, most fragrant one — custardy with very few seeds","pawpaw.sunflower":"The self-fertile one, if you only have room for one tree","pawpaw.susquehanna":"The top-flavor, low-seed one that needs a watchful eye for disease","pawpaw.tallahatchie":"Peterson's 7th release, with big clusters and mellow flavor","pawpaw.taytwo":"The named selection we're still researching","pawpaw.tollgate":"The rare find — first time we've seen it in stock","pawpaw.tropical-treat":"The large-fruited Kentucky introduction","pawpaw.valley-east-ve-21":"The very early one that can partly pollinate itself","pawpaw.wabash":"The cannonball-shaped one with rich, creamy flesh","pawpaw.wells":"The rarely grown, steady small-fruited one","pawpaw.halvin":"The big Iowa wild selection that ripens a few weeks after Shenandoah","pawpaw.honeydew":"The freestone one whose seeds pop right out","pawpaw.marshmallow":"The sweetest of England's three freestone siblings","pawpaw.pennsylvania-golden":"The Pennsylvania Golden family under a shortened name","pawpaw.pennsylvania-golden-4":"The small-fruited one that can yield 25–50 lb a tree","pawpaw.prima":"The self-fertile Italian one with mango-apricot flavor","pawpaw.quaker-delight":"The festival winner that ripens earlier than most","pawpaw.regulus":"The extremely heavy bearer with big fruit and few seeds","pawpaw.x-42":"The mystery numbered selection with almost no paper trail","pawpaw.rappahannock":"The mild Peterson release that stores well","pawpaw.cantaloupe":"The late freestone sibling that follows Honeydew and Marshmallow","pawpaw.lehmans-choice":"The two-time Biggest Pawpaw winner","pawpaw.october-moon":"The big, late, festival-winning Lehman selection","pawpaw.ve-19":"The rare Valley East selection no one has tasted notes on yet","pawpaw.mammoth-x":"The disease-resistant giant — fruit over a pound","pawpaw.sri-gold":"The Susquehanna × Sunflower 'Ultra Select'","pawpaw.free-byrd":"The big, custardy Shenandoah seedling with few seeds","pawpaw.horns-white":"The white-skinned one with coconut-cherimoya flavor","pawpaw.al-horn":"The coconut-sweet one that's slow to get going","pawpaw.atria":"The big, tropical-tasting custard-textured cross","pawpaw.caspian":"The very early one with bubblegum notes","pawpaw.mango-x-wabash":"The deliberate Mango × Wabash cross","pawpaw.avatar":"The early yellow-fleshed one with a hazy pedigree","pawpaw.ralphs-whopper":"The big yellow-fleshed Kentucky find","pawpaw.lehmans-legacy-3":"The presumed Lehman line we're still researching","pawpaw.canopus":"The named selection we're still researching","pawpaw.summer-delight":"The named selection we're still researching","pawpaw.windstar":"The named selection we're still researching","pawpaw.taylor":"The named selection we're still researching","pawpaw.saa-overleese":"The Overleese-line selection we're still researching","pawpaw.asterion":"The rare name we're still researching","pawpaw.florence-white":"The rare name we're still researching","pawpaw.sunsprout":"The newly surfaced name we're still researching","pawpaw.ford-amend":"The Raintree listing we're still researching","pawpaw.yuri":"The newly surfaced name we're still researching","pawpaw.275-50":"The numbered Lehman-style selection we're still researching","pawpaw.275-56":"The numbered selection we're still researching","pawpaw.variegata":"The ornamental one grown for white-splashed leaves, not fruit","pawpaw.spilt-milk":"The variegated one, likely more ornamental than fruiting","pawpaw.lynns-favorite":"The special-order rarity we're still researching","pawpaw.sweet-alice":"The special-order rarity we're still researching","pawpaw.sue":"The special-order rarity we're still researching","pawpaw.sunglo":"The special-order rarity we're still researching","pawpaw.pa-golden-1":"The first of John Gordon's Pennsylvania Golden group","pawpaw.pa-golden-2":"The second of John Gordon's Pennsylvania Golden group","pawpaw.halvins-side-winder":"The England's Orchard rarity, separate from Halvin","pawpaw.sweet-virginia":"The limited-quantity England's Orchard rarity","pawpaw.phn-seraphim-r8":"Peaceful Heritage's own grafted house selection","pawpaw.needmore":"The new golden-fleshed one with tropical flavor","raspberry.anne":"The golden one with sweet, apricot-like flavor","raspberry.double-gold":"The peachy-gold one that gives you two crops a year","raspberry.fall-gold":"The dependable old golden one for summer and fall","raspberry.cascade-gold":"The golden one from the Pacific Northwest Cascade series","raspberry.honey-queen":"The honey-colored one we're still learning about","raspberry.bristol":"The classic early blackcap with rich flavor","raspberry.jewel":"The most-planted blackcap — tough against anthracnose","raspberry.niwot":"The black raspberry that fruits twice a season","raspberry.ohios-treasure":"The everbearing blackcap, picking from August into October","raspberry.mac-black":"The late blackcap that stretches your harvest","raspberry.munger":"The old Pacific Northwest blackcap","raspberry.cumberland":"The sweet, reliable heirloom blackcap","raspberry.black-delicious":"The Hartmann's blackcap we're still learning about","raspberry.pequot-lakes":"The Hartmann's blackcap we're still learning about","raspberry.shekinah-tahi":"The black raspberry with no spines at all","raspberry.glencoe":"The thornless purple one that handles cold","raspberry.royalty":"The purple powerhouse with huge yields","raspberry.brandywine":"The tart purple one made for jam","raspberry.purple-dream":"The Hartmann's purple we're still learning about","raspberry.crimson-night":"The one with dark purple canes that looks as good as it tastes","raspberry.english-thornless":"The thornless red that's easy to pick","raspberry.canby-thornless":"The nearly thornless summer red","raspberry.polka":"The red that starts its fall crop extra early","raspberry.emerald-carpet":"The creeping ground cover with little edible berries","raspberry.black-hawk":"The blackcap that shrugs off heat and drought","raspberry.allen":"The big, glossy, aromatic blackcap","raspberry.born-free":"The thornless blackcap with self-fertile fruit","kiwi.anna":"The classic hardy kiwi — sweet, grape-sized and grown everywhere","kiwi.issai":"The self-fertile one — one vine fruits on its own","kiwi.kens-red":"The red-skinned one with some of the biggest hardy kiwis","kiwi.dumbarton-oaks":"The early one with ribbed fruit like mini pumpkins","kiwi.geneva":"The early, extra-sweet one from upstate New York","kiwi.geneva-3":"The Geneva selection with tropical-tasting green fruit","kiwi.michigan-state":"The large-fruited one often sold as MSU","kiwi.fortyniner":"The California-bred hardy kiwi","kiwi.cordifolia":"The early ripener from Ohio State's trials","kiwi.arbor-eat-um":"The numbered NA-7 selection from Edible Landscaping","kiwi.fifty-five":"The Edible Landscaping selection we're still learning about","kiwi.jumbo":"The Italian one with big, long fruit","kiwi.prolific":"The heavy bearer from Ohio State's trials","kiwi.chang-bai":"The big-fruited one from the China–North Korea border","kiwi.hardy-red":"The one whose flesh ripens from green to deep red","kiwi.natasha":"The Russian one with sweet, mango-tropical flavor","kiwi.tatyana":"The Russian one that's reliably cold-hardy","kiwi.rossana":"The Italian selection","kiwi.silver-lining":"The variegated one grown for leaves as much as fruit","kiwi.meader-female":"The female partner sold under the Meader name","kiwi.74-49":"The numbered female selection from Tripple Brook","kiwi.september-sun":"The small, very cold-hardy Arctic kiwi","kiwi.krupnoplodnaya":"The large-fruited Arctic kiwi proven in Minnesota","kiwi.red-beauty":"The Arctic kiwi we're still learning about","kiwi.emerald":"The female Arctic Beauty","kiwi.arctic-beauty":"The pink-white-green male grown as an ornamental pollinator","kiwi.pasha":"The male that pollinates Arctic kiwis","kiwi.veras-pride":"The female silver vine","kiwi.hot-pepper":"The female silver vine with a spicy name","kiwi.pavel":"The male that pollinates silver vines","kiwi.meader":"The go-to male pollinator for hardy kiwi","kiwi.clark":"The male pollinator (74-46) for hardy kiwi","kiwi.74-32":"The numbered male pollinator","kiwi.fairchild":"The male pollinator (74-52) for hardy kiwi","kiwi.opitz":"The male pollinator from Tripple Brook","kiwi.flowercloud":"The male pollinator from One Green World","kiwi.ogden-point":"The female sold as a set with its own male","kiwi.andrey":"The male partner for Natasha and Tatyana","kiwi.red-princess":"The one with red-and-green flesh","kiwi.cherry-bomb":"The red-fruited one that may have Arctic kiwi in it","kiwi.chico-state":"The prolific one that ripens a week before Anna","gooseberry.hinnonmaki-red":"The best-selling red that resists mildew","gooseberry.hinnonmaki-yellow":"The aromatic yellow-green one with apricot notes","gooseberry.invicta":"The heavy-cropping English green with an RHS award","gooseberry.pixwell":"The very hardy pie berry with few thorns","gooseberry.poorman":"The sweet red heirloom good for eating fresh","gooseberry.captivator":"The nearly thornless one with teardrop berries","gooseberry.tixia":"The nearly thornless upright bush that's easy to pick","gooseberry.black-velvet":"The dark purple one that tastes like grapes","gooseberry.jeanne":"The sweet late red that resists mildew and rust","gooseberry.jahns-prairie":"The very hardy one that tolerates shade","gooseberry.amish-red":"The productive, mildew-free heirloom red","gooseberry.glenndale":"The one bred to handle hot summers","gooseberry.welcome":"The few-thorned Minnesota one that resists mildew and rust","gooseberry.sabine":"The few-thorned Ottawa one with pink berries","gooseberry.whitesmith":"The pale green-white English dessert berry","gooseberry.leepared":"The heavy-bearing Finnish red","gooseberry.little-ben":"The compact one that still crops heavily","gooseberry.selby":"The One Green World selection we're still learning about","gooseberry.friend":"The nearly thornless burgundy one from Ukraine","gooseberry.jewel":"The dwarf Polish one with burgundy fruit","gooseberry.oregon-champion":"The 1876 Oregon heirloom","gooseberry.red-jacket":"The vigorous one with red-blushed green berries","gooseberry.whinhams-industry":"The award-winning dark red English dessert berry","gooseberry.leveller":"The classic English yellow dessert berry","gooseberry.orus-8":"The near-black gooseberry–currant cross that resists rust","gooseberry.josta":"The thornless jostaberry that grows like crazy","gooseberry.red-josta":"The red-fruited jostaberry","gooseberry.jostine":"The thornless jostaberry selection","gooseberry.giant-josta":"The big-fruited, rust-resistant jostaberry","gooseberry.shefford":"The thornless one with big, sweet golden berries","gooseberry.red-george":"The compact bush with very dark, sweet berries","gooseberry.siewka-k1":"The compact, disease-resistant Polish red","honeyberry.aurora":"The big, sweet fresh-eating favorite","honeyberry.honey-bee":"The productive one that holds fruit until it's fully ripe","honeyberry.boreal-blizzard":"The biggest of the Saskatchewan line, with real tang","honeyberry.boreal-beast":"The aromatic one that hangs on the bush for weeks","honeyberry.boreal-beauty":"The heavy cropper with heart-shaped berries, last to bloom","honeyberry.borealis":"The compact one with big, sweet berries","honeyberry.indigo-gem":"The sweet, chewy one that ripens among the first","honeyberry.tundra":"The firm one that keeps longest after picking","honeyberry.berry-blue":"The classic pollinator for early bloomers","honeyberry.blue-banana":"The one with long, banana-shaped sweet berries","honeyberry.strawberry-sensation":"The heavy cropper with a strawberry aftertaste","honeyberry.giants-heart":"The extra-sweet heart-shaped one with a smoky plum finish","honeyberry.solo":"The only verified self-fertile honeyberry","honeyberry.maxie":"The late bloomer bred to partner with Solo","honeyberry.keiko":"One of the sweetest — great for wine","honeyberry.tana":"The firm, tart-sweet one that holds on the bush","honeyberry.willa":"The mild, sweet late type that ripens first","honeyberry.blue-moose":"The sweet Russian heavy bearer","honeyberry.blue-diamond":"The big, dark, tart-sweet Russian type","honeyberry.blue-palm":"The tart-sweet one that blooms a week after the earliest","honeyberry.happy-giant":"The big, long, extra-sweet one","honeyberry.blue-moon":"The low, mounding one with soft velvety leaves","honeyberry.blue-velvet":"The one with grey-green velvety leaves","honeyberry.blue-mist":"The hardy Japanese import with bigger berries","honeyberry.blue-pacific":"The compact, spreading Far East one","honeyberry.blue-sea":"The low, spreading bush with big, sweet berries","honeyberry.blue-hokkaido":"The one for places where spring weather swings","honeyberry.blue-pagoda":"The hardy one with teardrop-shaped fruit","honeyberry.blue-belle":"The early bloomer with big oval berries on a 5–6' bush","honeyberry.blue-bird":"The reliably productive early bloomer","honeyberry.blue-horn":"The tart-sweet early bloomer","honeyberry.blue-treasure":"The late Japanese type from Berries Unlimited","honeyberry.honey-glen":"The early-mid season Berries Unlimited newcomer","honeyberry.blue-delight":"The Berries Unlimited variety we're still learning about","honeyberry.blue-typhoon":"The late one with sweet, fluffy berries","honeyberry.blue-stuart":"The very sweet, almost round Russian type","honeyberry.honey-bunch":"The half-sized plant with big, sweet berries","honeyberry.boreal-bliss":"The newest Saskatchewan late bloomer","honeyberry.indigo-treat":"The compact one with long dark berries","honeyberry.chito":"Maxine Thompson's patented Japanese type","honeyberry.taka":"Maxine Thompson's patented Japanese type","honeyberry.kawai":"Maxine Thompson's patented Japanese type — a go-to partner","honeyberry.pirika":"Maxine Thompson's patented Japanese type","honeyberry.blue-forest":"The late bloomer with big, sweet-tart berries","honeyberry.cinderella":"The early bloomer with round, sweet purple-blue berries","honeyberry.blue-sky":"The very early ripener from a Siberian line","honeyberry.sunrise":"The early ripener sold only by Gurney's","honeyberry.early-blue":"The other early ripener sold only by Gurney's","honeyberry.maxines-opus":"The big, sweet-tart mid-season one that pairs with Kawai","honeyberry.smokey-blue":"The compact early bloomer with powder-blue berries","honeyberry.indigo-yum":"The sweet early one hardy to zone 3","honeyberry.blue-lightning":"The dark, sweet-tart Far East early bloomer","honeyberry.honey-beast":"The very big, very sweet American-Russian hybrid","honeyberry.honey-joy":"The very sweet one for eating fresh and freezing","honeyberry.honey-wild":"The easy-to-grow one for eating and cooking","honeyberry.honey-gold":"The very late one with big, round, sweet berries","honeyberry.wild-beast":"The Berries Unlimited pick for eating and freezing","honeyberry.blue-cloud":"The late Japanese-origin Berries Unlimited listing","honeyberry.wildtreasure":"The early-mid Berries Unlimited one in gallon pots","cornelian.elegant":"The heavy cropper sweet enough to eat fresh","cornelian.pioneer":"The big, aromatic one that ripens two weeks before Elegant","cornelian.red-star":"A top producer with glossy dark fruit","cornelian.sunrise":"The orange-streaked one that tastes like the yellow types","cornelian.red-dawn":"The red from Kyiv's breeding program","cornelian.coral-blaze":"The coral one that's among the sweetest","cornelian.exotica":"The Ukrainian one with big, sweet fruit","cornelian.svitlana":"The Kyiv selection named for its breeder","cornelian.yellow":"The amber one with a hint of tropical flavor","cornelian.juliusz":"The Polish arboretum selection","cornelian.ugolek":"The almost-black one — 'little ember'","cornelian.pervenets":"The 'firstborn' Eastern European selection","cornelian.vavilovets":"The Eastern European selection, sold out for now","cornelian.black-plum":"The very dark one, sold out for now","cornelian.redstone":"The red selection, sold out for now","cornelian.yugo-sweet":"The sweet-fruited one, sold out for now","cornelian.aliosha":"The yellow Eastern European one, sold out for now","cornelian.svitliachok":"The yellow 'firefly', sold out for now","cornelian.flava":"The yellow-fruited one, sold out for now","cornelian.starokyivskyi":"The 'Old Kyiv' selection, sold out for now","cornelian.fruchtal":"The named selection, sold out for now","cornelian.dripping-cherries":"The one with a name that says it all, sold out for now","cornelian.vladimirsky":"The Eastern European selection, sold out for now","persimmon.nikitas-gift":"The cold-hardy hybrid with sweet red-orange fruit","persimmon.rosseyanka":"The nearly seedless golden hybrid hardy to zone 5","persimmon.jt-02":"The hybrid whose fruit hangs on into late November","persimmon.kasandra":"The super-sweet hybrid hardy to −11°F","persimmon.sosnovskaya":"The Eastern European hybrid","persimmon.chuchupaka":"The Eastern European hybrid with the fun name","persimmon.journey":"The Future Forest hybrid","persimmon.zhima-khurma":"The hybrid selection we're still learning about","persimmon.saijo":"The small, very sweet Asian one that handles zone 6","persimmon.great-wall":"The Chinese one that's come through −5°F winters","persimmon.prok":"The very large, few-seeded early American","persimmon.yates":"The big, early American — also sold as Juhl","persimmon.meader":"The American one sold for northern gardens","persimmon.early-golden":"The classic early-ripening American","persimmon.john-rick":"The large-fruited American","persimmon.garretson":"The One Green World American we're still learning about","persimmon.mohler":"The One Green World American we're still learning about","persimmon.szukis":"The self-fruitful one that also pollinates its neighbors","persimmon.prairie-dawn":"The Prairie series selection","persimmon.prairie-star":"The Prairie series selection","persimmon.prairie-gem":"The Prairie series selection","persimmon.prairie-sun":"The Prairie series selection","persimmon.ruby":"The named American we're still learning about","persimmon.weber":"The named American we're still learning about","persimmon.100-46":"The Lehman selection with very big, smooth fruit and heavy crops","persimmon.wonderful":"The biggest fruit England's Orchard offers","persimmon.deer-magnet":"The late-dropping one planted for wildlife","persimmon.full-draw":"The self-fruitful wildlife tree with a long drop season","persimmon.deer-luscious":"The wildlife tree that drops from September to December","persimmon.deer-candy":"The wildlife tree that drops in October and November","persimmon.elmo":"The wildlife tree that drops October through December","persimmon.millers":"The wildlife tree that drops October and November","persimmon.morris-burton":"The very late one that drops fruit into February","persimmon.claypool":"The named American we're still learning about","persimmon.barbaras-blush":"The named American we're still learning about","persimmon.h-63a":"The numbered American selection","persimmon.lena":"The named American we're still learning about","persimmon.dollywood":"The named American we're still learning about","persimmon.early-jewel":"The early American","persimmon.catawba-treasure":"The named American we're still learning about","persimmon.dec-goliath":"The Brambleberry Farm American","persimmon.geneva-long":"The Brambleberry Farm American","persimmon.autumn-2":"The Brambleberry Farm American","persimmon.mount-roman-kosh":"The Brambleberry Farm hybrid","persimmon.valeene-beauty":"The Cricket Hill American","persimmon.mp-3":"The numbered hybrid from Interwoven Permaculture","persimmon.morse-persimmon":"The late-dropping Morse Nursery selection","persimmon.september-persimmon":"The early-dropping Morse selection","persimmon.august-persimmon":"The earliest-dropping Morse selection","persimmon.100-45":"The numbered England's Orchard selection","persimmon.steiermark":"The Asian one that needs winter protection in zone 6","persimmon.downingtown-center":"The late-summer Pennsylvania American","persimmon.josephine":"The old Missouri one that drops its fruit all at once","persimmon.korp":"The Future Forest American","persimmon.mckenzie-middle":"The big, late Pennsylvania American","persimmon.nc-10":"The big egg-shaped one from Ontario","persimmon.rich-tooie":"The Tennessee American known for flavor","persimmon.ty-gateway":"The wild Mississippi selection","persimmon.celebrity":"The Beautiful Beginnings American","persimmon.tin-cup":"The self-fruitful one from northwestern New York","asianpear.korean-giant":"The huge, sweet one that stores for months","asianpear.shinko":"The one that best resists fire blight","asianpear.hosui":"The one often called the best-tasting","asianpear.shinseiki":"The self-fertile one — mild and juicy","asianpear.nijisseiki":"The classic smooth yellow '20th Century' pear","asianpear.chojuro":"The butterscotch russet that keeps up to 5 months","asianpear.kosui":"The very juicy, sweet early one","asianpear.shinsui":"The very early one — eat it soon, it doesn't keep","asianpear.kikusui":"The sweet-tart yellow-green mid-season one","asianpear.niitaka":"The big late russet that needs a different pollinator","asianpear.atago":"The very large, crisp late keeper","asianpear.yoinashi":"The aromatic butterscotch russet","asianpear.tsu-li":"The old Chinese one that sweetens in storage","asianpear.ya-li":"The classic Chinese pear that blooms very early","asianpear.daisui-li":"The very large green UC Davis cross","asianpear.shin-li":"The Chinese × Japanese UC Davis cross","asianpear.juicy-jewel":"The cold-hardy one for zone 4","asianpear.peggy":"The Stark exclusive from Korea","asianpear.guam-chum":"The Korean pear from Edible Landscaping","asianpear.tennosui":"The low-chill one sold as self-fertile","asianpear.raja":"The vigorous tree with golden-brown sweet fruit","asianpear.ichiban-nashi":"The early, mild one with butterscotch notes","asianpear.hamese":"The first Asian pear of the season","asianpear.mishirasu":"The huge oval orange-brown one","asianpear.seuri":"The round, bright orange Korean pear","asianpear.ooharabeni":"The Raintree pear we're still learning about","asianpear.mount-vernon":"The WSU Mount Vernon selection","asianpear.reddy-robin":"The red-blushed one","asianpear.shinglo":"The Restoring Eden pear we're still learning about","asianpear.pai-li":"The ancient Chinese pear that keeps into winter","grape.concord":"The classic grape-juice grape","grape.concord-seedless":"Concord flavor with no seeds","grape.niagara":"The standard green grape for juice and sweet wine","grape.catawba":"The spicy pink heritage grape for juice and bubbly","grape.bluebell":"The very cold-hardy Concord-alike that ripens weeks earlier","grape.himrod":"The early, honey-sweet seedless green grape","grape.reliance":"The hardy seedless pink one that tastes like strawberry","grape.canadice":"The early seedless red with a hint of spice","grape.mars":"The very early, disease-resistant seedless blue","grape.jupiter":"The big seedless blue with muscat flavor","grape.venus":"The early seedless blue-black with a muscat touch","grape.einset":"The seedless red with strawberry flavor","grape.vanessa":"The crisp, deep red seedless grape","grape.somerset-seedless":"The cold-hardy seedless red with strawberry crunch","grape.marquis":"The big, sweet pale-yellow seedless that resists disease","grape.neptune":"The seedless green with big clusters and clean flavor","grape.interlaken":"The very early crunchy seedless green-gold","grape.glenora":"The mild seedless blue-black","grape.lakemont":"Himrod's milder seedless sibling","grape.valiant":"The extremely hardy blue grape for jelly and juice — zones 3–8","grape.compassion":"The seedless green from Arkansas","grape.fredonia":"The early Concord-type, two weeks ahead","grape.marquette":"The cold-hardy red wine grape with Pinot Noir style","grape.frontenac":"The very cold-hardy red wine grape with cherry aromas","grape.la-crescent":"The cold-hardy white wine grape with apricot and citrus","grape.brianna":"The golden grape with pineapple-grapefruit flavor","grape.itasca":"The low-acid, high-sugar white wine grape","grape.sabrevois":"The very hardy, disease-resistant red for blending","grape.marechal-foch":"The early French-American red wine grape","grape.st-pepin":"The hardy white wine grape that needs a pollinator","grape.l-acadie-blanc":"The crisp Nova Scotia white wine grape","grape.adalmiina":"The light, floral Swenson white","grape.louise-swenson":"The very hardy white with honey and tangerine notes","grape.prairie-star":"The very hardy, neutral Swenson white","grape.swenson-red":"The big red for eating or white-style wine","grape.st-croix":"The cold-hardy red for light, burgundy-style wine","grape.edelweiss":"The white table grape that also makes sweet wine","grape.delaware":"The early red with small, fruity berries","grape.steuben":"The spicy blue grape for aromatic wines","grape.beta":"Among the hardiest juice-and-jelly grapes","grape.traminette":"The Gewürztraminer-style white that handles winter better","grape.vidal-blanc":"The productive white for late-harvest and ice wine","grape.petite-pearl":"The cold-hardy blue-black red from Tom Plocher","grape.verona":"The late-budding red that dodges spring frost","grape.veritage":"The frost-resistant red from Tom Plocher","grape.thomcord":"The seedless grape that tastes like Concord","grape.saint-theresa":"The mostly seedless purple that survives −30°F","grape.king-of-the-north":"The seeded blue rated hardy to zone 3","grape.corot-noir":"The Cornell red with cherry and berry notes","grape.noiret":"The peppery, Syrah-like Cornell red","grape.cayuga-white":"The productive, disease-resistant Cornell white","fig.hardy-chicago":"The standard cold-climate fig — dies back and still fruits","fig.celeste":"The small, super-sweet 'sugar fig' that keeps bugs out","fig.brown-turkey":"The dependable brown fig with two crops","fig.olympian":"The big purple fig picked for cold tolerance","fig.marseilles":"The pale green one with honey-sweet white flesh","fig.petite-negri":"The compact early fig for pots and short seasons","fig.lsu-purple":"The productive purple from LSU","fig.violette-de-bordeaux":"The compact French one with intense, near-black fruit","fig.green-ischia":"The green one with strawberry-red flesh","fig.conadria":"The California-bred light green fig","fig.orourke":"The amber-fleshed LSU fig","fig.panache":"The green-and-yellow striped 'Tiger' fig","fig.brunswick":"The big bronze heirloom that handles cold","fig.desert-king":"The one that sets a big early crop with no pollinator","fig.lattarula":"The cold-tolerant Italian 'honey fig'","fig.little-ruby":"The dwarf container fig with ruby flesh","fig.dauphine":"The French one with a big early crop","fig.madeleine-des-deux-saisons":"The French white that bears twice a year","fig.sultane":"The dark purple French fig with deep red flesh","fig.peters-honey":"The bright yellow-green one with very sweet flesh","fig.pastilliere":"The small, early, compact French fig","fig.nordland":"The cold-tolerant one said to survive about 10°F","fig.fignomenal":"The patio fig that stays under 3 feet","fig.brooklyn-dark":"The East Coast fig with melon-honey flesh","fig.black-bethlehem":"The Pennsylvania fig with intense strawberry flavor","fig.genes-vashon":"The Puget Sound fig with sweet amber-red flesh","fig.hunt":"The old Georgia fig with violet-brown skin","fig.gabes-gold":"The berry-sweet yellow fig found wild in California","fig.blanche-dargenteuil":"The French one with floral yellow-green fruit, two crops","fig.atreano":"The late-summer green fig with dark amber flesh","fig.jack-lily":"The one that resists splitting in wet autumns","fig.black-spanish":"The naturally dwarf mahogany fig for containers","fig.domenico-tauro":"The Italian one with a big early crop for short seasons","fig.ge-neri":"The rare Italian fig with jammy red flesh","fig.lsu-gold":"The honey-sweet yellow-gold LSU fig","fig.black-mission":"The classic jammy black fig","chestnut.colossal":"The giant easy-peeling nut — but it needs a pollen partner","chestnut.nevada":"The go-to pollinator for Colossal","chestnut.bouche-de-betizac":"The very large early nut that needs a pollen partner","chestnut.marigoule":"The sweet, easy-peeling one with good disease resistance","chestnut.precoce-migoule":"The early one that also makes pollen for its neighbors","chestnut.belle-epine":"The late, large-nutted pollen producer","chestnut.maraval":"The vigorous upright one with big late nuts","chestnut.marsol":"The large-nutted French hybrid","chestnut.marrisard":"The French hybrid we're still learning about","chestnut.bergantz":"The Euro-Japanese hybrid we're still learning about","chestnut.bisalta-2":"The Italian-named Euro-Japanese hybrid","chestnut.primato":"The Italian Euro-Japanese hybrid","chestnut.marron-comballe":"The traditional French marron","chestnut.marron-di-chiusa-pesio":"The Piedmont marrone","chestnut.marron-di-val-di-susa":"The marrone from Italy's Susa Valley","chestnut.marron-di-goujounac":"The French European marron","chestnut.judia":"The Portuguese European chestnut","chestnut.tanzawa":"The Japanese one with big early nuts","chestnut.tsukuba":"Japan's leading chestnut, with big nuts","chestnut.okei":"The Japanese cultivar we're still learning about","chestnut.torakuri":"The large-nutted Japanese type","chestnut.silverleaf":"The Japanese selection also sold as Eurobella","chestnut.gillet":"The Japanese-type hybrid we're still learning about","chestnut.skioka":"The Chinese × European hybrid","chestnut.layeroka":"The Chinese × European hybrid","chestnut.szego":"The complex Japanese × Chinese × chinquapin hybrid","chestnut.sleeping-giant":"The tall timber tree with big sweet nuts, hardy to zone 4","chestnut.gideon":"The easy-peeling Chinese chestnut for zones 4–8","chestnut.mossbarger":"The Kentucky hybrid known for big, steady crops","chestnut.dunstan":"The best-known blight-resistant American hybrid","perennial.asparagus":"The one you plant once and pick for 15+ years","perennial.asparagus-seed":"The cheapest way to start an asparagus bed","perennial.atlas-asparagus":"The green-speared hybrid","perennial.jersey-knight-asparagus":"The all-male New Jersey hybrid","perennial.mary-washington-asparagus":"The open-pollinated American standard","perennial.millennium-asparagus":"The cold-hardy, heavy-yielding all-male hybrid","perennial.purple-passion-asparagus":"The purple one that's sweeter and more tender","perennial.sweet-purple-asparagus":"The purple one sold for extra sweetness","perennial.tallems-asparagus":"The green-speared variety","perennial.walker-deluxe-asparagus":"The green-speared hybrid","perennial.conovers-colossal-asparagus-seed":"The thick-speared 19th-century heirloom","perennial.mary-washington-asparagus-seed":"The American standard, from seed","perennial.millennium-asparagus-seed":"The cold-hardy all-male hybrid, from seed","perennial.precoce-dargenteuil-asparagus-seed":"The early French heirloom grown white","perennial.uc-157-asparagus-seed":"The California hybrid, from saved seed","perennial.crimson-red-rhubarb":"The red-stalked tart-sweet rhubarb","perennial.victoria-rhubarb":"The vigorous old English rhubarb","perennial.horseradish":"The pungent root that spreads — give it its own corner","perennial.variegated-horseradish":"The horseradish with cream-splashed leaves","perennial.sunchoke":"The tall native sunflower with nutty tubers","perennial.red-fuseau-sunchoke":"The smooth red sunchoke that's easy to clean","perennial.stampede-sunchoke":"The early white sunchoke with big tubers","perennial.white-fuseau-sunchoke":"The smooth, long white sunchoke","perennial.white-jewel-sunchoke":"The white-skinned named sunchoke","perennial.walking-onion":"The onion that plants itself — scallions, then top bulbs","perennial.mccullars-white-walking-onion":"The white-bulbed walking onion","perennial.welsh-onion":"The bunching onion that keeps dividing","perennial.welsh-onion-seed":"The bunching onion, from seed","perennial.red-welsh-onion":"The red-based bunching onion","perennial.perennial-leek":"The leek that multiplies and comes back","perennial.babingtons-leek":"The top-setting coastal leek from Britain","perennial.potato-onion":"The multiplier — plant one bulb, harvest a cluster","perennial.bears-garlic":"The woodland wild garlic for shady spots","perennial.bears-garlic-seed":"The woodland wild garlic, from seed","perennial.garlic-chives":"The cut-and-come-again garlic clump","perennial.garlic-chives-seed":"The cut-and-come-again garlic clump, from seed","perennial.han-chung-garlic-chives":"The broad-leaved giant garlic chive","perennial.nodding-onion-seed":"The native wild onion with pink flowers","perennial.skirret":"The old European root with sweet, pencil-thin clusters","perennial.skirret-seed":"The old European root crop, from seed","perennial.groundnut":"The native vine that fixes nitrogen and makes tubers","perennial.crosnes":"The crisp little spiral tubers from a spreading mint relative","perennial.sea-kale":"The coastal one that gives shoots, leaves and broccoli-like buds","perennial.sea-kale-seed":"The coastal sea kale, from seed","perennial.billington-sea-kale":"The named sea kale clone","perennial.colewort":"The giant sea kale relative with clouds of white flowers","perennial.colewort-seed":"The giant sea kale relative, from seed","perennial.good-king-henry":"The old-world perennial spinach","perennial.good-king-henry-seed":"The old-world perennial spinach, from seed","perennial.garden-sorrel":"The lemony green from early spring to frost","perennial.garden-sorrel-seed":"The lemony green, from seed","perennial.belleville-sorrel-seed":"The big-leaved French market sorrel","perennial.french-sorrel":"The milder little shield-leaf sorrel","perennial.french-sorrel-seed":"The milder shield-leaf sorrel, from seed","perennial.red-veined-sorrel-seed":"The red-veined sorrel for salads","perennial.patience-dock-seed":"The very first spring greens of the year","perennial.turkish-rocket":"The mustardy green whose buds cook like broccoli raab","perennial.turkish-rocket-seed":"The mustardy perennial green, from seed","perennial.kosmic-kale":"The cream-edged perennial kale","perennial.taunton-deane-kale":"The tall old English perennial kale","perennial.kaleidoscopic-kale-seed":"The seed mix for breeding your own perennial kale","perennial.next-kaleidoscopic-kale-seed":"The next generation of the Kaleidoscopic mix","perennial.sochan":"The native green long eaten by the Cherokee","perennial.sochan-seed":"The native Cherokee green, from seed","perennial.lovage":"The tall celery-flavored one — leaves, stalks and seeds","perennial.lovage-seed":"The celery-flavored perennial, from seed","perennial.caucasian-spinach":"The climbing spinach that grows in shade","perennial.caucasian-spinach-seed":"The shade-tolerant climbing spinach, from seed","perennial.nettle":"The spring green for cooking and tea (it stings till cooked)","perennial.nettle-seed":"Stinging nettle, from seed","perennial.fuki":"The big-leaved shade plant grown for spring stalks","perennial.ostrich-fern":"The native fern that gives you fiddleheads","perennial.earth-chestnut":"The little tubers that taste like chestnuts","perennial.wapato":"The native arrowhead for pond edges"};
const lineOf = v => v.one_liner || LINES[v.key] || v.summary || "";
const neverSold = v => !v.inStock && !v.out.length && !v.lastSeen;

// --- traits read from each variety's tags, fields and description
function hit(t, re) {
  const g = new RegExp(re.source, "g"); let m;
  while ((m = g.exec(t))) { const pre = t.slice(Math.max(0, m.index - 12), m.index); if (!/\b(not|non-?|n't|less|no|isn't|without)\s*-?$/.test(pre)) return true; if (g.lastIndex === m.index) g.lastIndex++; }
  return false;
}
function traitsOf(v) {
  const tags = (v.tags || []).map(s => s.toLowerCase());
  let t = [...tags, v.summary || "", v.description || ""].join(" . ").toLowerCase().replace(/resists? splitting/g, "holdsup");
  const k = new Set(), w = new Set(), fr = v.fruit, veg = fr === "perennial";
  if (v.sex === "male") k.add("male");
  if (v.sex === "self" || tags.includes("self-fertile") || hit(t, /self[- ](fertile|fruitful|pollinat)/) || hit(t, /without pollination|no pollinat/)) k.add("self");
  else if (hit(t, /self[- ]compatible|can partly pollinate/)) k.add("selfpart");
  if (tags.some(x => /resistant/.test(x)) || hit(t, /(disease|blight|mildew|rust|leaf[- ]spot|anthracnose|aphid|phyllosticta)[- ]?(resist|free)|resists? (mildew|rust|disease|blight|leaf)|resistant to|good disease resistance|disease-resistant|resistance to|more resistan/)) k.add("resist");
  if (v.seedless === true || (fr === "grape" && hit(t, /\bseedless\b/))) k.add("seedless");
  if (hit(t, /few seeds|low seed|very few seeds|few-seeded|nearly seedless|seed weight|low seed ratio/)) k.add("seeds");
  if (tags.includes("few thorns") || hit(t, /thornless|spineless|few thorns|nearly thornless/)) k.add("thornless");
  if (tags.some(x => /cold hardy|zone 4/.test(x)) || (fr === "grape" && v.hardy_to && v.hardy_to <= 4) || hit(t, /very (cold[- ])?hardy|extremely hardy|zone [23]\b|hardy to zone [234]|hardy to (about )?[-−]|survives? (about )?[-−]?\d|cold[- ]hardy|cold[- ]toleran|reliably hardy|handles cold/)) k.add("hardy");
  if (!veg) {
    if (tags.includes("early") || hit(t, /(very )?early(?![- ]?(bloom|spring|breba|crop of|producer|20th|season of growth))\b/)) k.add("early");
    if (hit(t, /\b(very )?late(?![- ]?(bloom|budding|summer|november|jerry|1800|19th))\b|late-dropping|drops (fruit )?into/)) k.add("late");
  }
  if (hit(t, /very large|huge|largest|giant|jumbo|\blarge\b|\bbig\b/)) k.add("big");
  if (tags.includes("compact") || hit(t, /dwarf|compact|containers?|(suited to|made for|for|grown in) pots|patio|half-sized|low,? (mounding|spreading)/)) k.add("compact");
  if (hit(t, /everbearing|two crops|two harvests|twice a|primocane|fall-bearing|breba|two seasons|bears in two|a breba and/)) k.add("twocrop");
  if (hit(t, /stores? (well|for months|into|better|up to)|keeps? (up to|for|well|longer)|long shelf|shelf life|late keeper|sweetens in storage/) && !/stores poorly|short storage/.test(t)) k.add("keeps");
  if (hit(t, /very sweet|sweetest|super[- ]sweet|extra sweet|exceptionally sweet|high sugar|brix|sweeter than most|honey[- ]sweet|sugar fig/)) k.add("sweet");
  if (hit(t, /heavy (crop|bear|yield|cropper|production)|very productive|highly productive|high yields?|prolific|abundant|high-yielding|heavy-bearing|huge yields|consistently large crops|top producer|most productive/)) k.add("productive");
  if (hit(t, /\bshade/)) k.add("shade");
  if (hit(t, /wildlife|\bdeer\b/)) k.add("wildlife");
  if (hit(t, /\bnative\b/)) k.add("native");
  if (v.awards?.length || /rhs agm|award/.test(t)) k.add("award");
  if (hit(t, /\bspreads\b|spreading(?! (form|bush|shrub))|suckers|aggressive|invasive|runners|takes over/)) w.add("spreads");
  if (hit(t, /crack|\bsplit/)) w.add("cracks");
  if (/disease[- ]prone|susceptib|less disease|relatively disease/.test(t)) w.add("prone");
  if (/stores poorly|short storage|doesn't keep/.test(t)) w.add("poorkeep");
  if (/winter protection|borderline hardy/.test(t)) w.add("protect");
  if (/ornamental|not fruit|grown for (its )?(white|foliage)/.test(t)) w.add("ornamental");
  if (/pollen sterile|makes no pollen|female-flowered|needs a pollinat|needs a male|poor pollinizer/.test(t) || tags.includes("pollen sterile")) w.add("needspollen");
  if (/\bstings?\b|stinging/.test(t)) w.add("stings");
  return { k, w };
}
const CHIP = { self: "Self-fertile", selfpart: "Partly self-fertile", male: "Male pollinator", resist: "Disease resistant", seedless: "Seedless", seeds: "Few seeds",
  thornless: "Few or no thorns", hardy: "Extra cold-hardy", early: "Early", late: "Late", big: "Big fruit", compact: "Compact", twocrop: "Two crops", keeps: "Keeps well",
  sweet: "Extra sweet", productive: "Heavy cropper", shade: "Shade tolerant", wildlife: "For wildlife", native: "Native", award: "Award winner" };
const CHIP_FR = { chestnut: { big: "Big nuts" }, perennial: { big: "Big plants" } };
const WARN = { spreads: "Spreads", cracks: "Can crack", prone: "Disease prone", poorkeep: "Doesn't keep", protect: "Needs winter protection", ornamental: "Ornamental", needspollen: "Needs a pollinator", stings: "Stings" };
const CHIP_ORDER = ["self", "selfpart", "male", "seedless", "resist", "thornless", "hardy", "twocrop", "compact", "seeds", "early", "late", "sweet", "big", "keeps", "productive", "shade", "wildlife", "native", "award"];
const chipLabel = (v, k) => CHIP_FR[v.fruit]?.[k] || CHIP[k];
function identity(v) {
  const out = [];
  if (v.fruit === "grape" && v.type) out.push({ wine: "Wine grape", table: "Table grape", juice: "Juice & jelly", multi: "Multi-use" }[v.type] || "");
  if (v.fruit === "kiwi" && v.species) out.push({ arguta: "Hardy kiwi", kolomikta: "Arctic kiwi", polygama: "Silver vine", hybrid: "Hybrid kiwi" }[v.species] || "");
  if (v.fruit === "honeyberry" && v.bloom) out.push(v.bloom);
  if (v.fruit === "asianpear" && v.type) out.push(capS(v.type) + " pear");
  if (v.fruit === "chestnut" && v.type) out.push({ eurojapanese: "Euro-Japanese", european: "European", japanese: "Japanese", chinese: "Chinese", hybrid: "Hybrid" }[v.type] || "");
  if (v.fruit === "persimmon" && v.type) out.push({ american: "American", asian: "Asian", hybrid: "Hybrid" }[v.type] || "");
  if (v.fruit === "raspberry" && v.color) out.push({ black: "Black", gold: "Golden", purple: "Purple", red: "Red" }[v.color] || "");
  if (v.crop) { out.push(v.crop_name); if (v.sold === "seed") out.push("Seeds"); }
  return out.filter(Boolean);
}
const capS = s => s ? cap(s) : "";
function chipsHTML(v, n, ident) {
  const out = [];
  if (ident) for (const s of identity(v)) out.push(`<span class="tc id">${esc(s)}</span>`);
  for (const k of CHIP_ORDER) if (v.tr.k.has(k)) out.push(`<span class="tc${["self", "selfpart", "resist", "seedless", "thornless", "hardy"].includes(k) ? " g" : ""}">${esc(chipLabel(v, k))}</span>`);
  for (const k of Object.keys(WARN)) if (v.tr.w.has(k)) out.push(`<span class="tc w">${esc(WARN[k])}</span>`);
  return out.length ? `<span class="tchips">${out.slice(0, n).join("")}</span>` : "";
}

// --- "I want the one that…"
const NEEDS = [["self", "can pollinate itself"], ["resist", "resists disease"], ["hardy", "handles hard winters"], ["seedless", "is seedless"], ["thornless", "won't scratch you"],
  ["compact", "fits a small space or pot"], ["twocrop", "gives two crops a year"], ["early", "ripens early"], ["late", "stretches the season late"], ["seeds", "has fewer seeds"],
  ["big", "grows big fruit"], ["sweet", "is extra sweet"], ["keeps", "keeps after picking"], ["productive", "crops heavily"], ["shade", "grows in shade"], ["wildlife", "feeds wildlife"],
  ["native", "is native"], ["award", "won awards"]];
const NEED_LABEL = Object.fromEntries(NEEDS);

// --- quick facts per fruit (general growing guidance, not per variety)
const PRIMER = {
  pawpaw: { intro: "North America's largest native fruit: custardy and tropical-tasting, and almost never in stores. Named varieties are grafted for bigger fruit, better flavor and fewer seeds than wild trees.", f: [["Hardiness", "Zones 5–8"], ["Pollination", "Plant 2 varieties"], ["First fruit", "About 3–5 years"], ["Size", "15–25 ft tree"]] },
  raspberry: { intro: "The colors you can't buy in the store: black caps, purples and golds. Summer-bearers crop once; everbearers give a second crop in fall.", f: [["Hardiness", "Zones 3–8"], ["Pollination", "Self-fertile"], ["First fruit", "Year 1–2"], ["Size", "4–6 ft canes"]] },
  kiwi: { intro: "Grape-sized, fuzz-free kiwis you eat skin and all. Hardy kiwi vines are vigorous and long-lived once established.", f: [["Hardiness", "Zones 4–8 (Arctic kiwi colder)"], ["Pollination", "Female + male vine (Issai is self-fertile)"], ["First fruit", "About 3–5 years"], ["Size", "Vigorous vine, needs a trellis"]] },
  persimmon: { intro: "American persimmons, hardy Asian types and the hybrids between them: honey-sweet fruit that ripens in fall, often after frost.", f: [["Hardiness", "Varies: see each variety"], ["Pollination", "Varies: see each variety"], ["First fruit", "About 3–6 years"], ["Size", "Small to medium tree"]] },
  gooseberry: { intro: "Sweet-tart dessert and pie berries, plus jostaberry hybrids. Easy, hardy bushes that fruit fast.", f: [["Hardiness", "Zones 3–7"], ["Pollination", "Self-fertile"], ["First fruit", "About 2–3 years"], ["Size", "3–5 ft bush"]] },
  honeyberry: { intro: "Also called haskap: one of the first fruits of spring, like a blueberry crossed with a raspberry. Extremely cold-hardy.", f: [["Hardiness", "Zones 2–7"], ["Pollination", "Plant 2 with matching bloom times"], ["First fruit", "About 2–3 years"], ["Size", "4–6 ft bush"]] },
  cornelian: { intro: "Cornus mas: a tough, early-blooming small tree with tart, cherry-like fruit for preserves, syrups and eating fully ripe.", f: [["Hardiness", "Zones 4–8"], ["Pollination", "Better crops with 2 varieties"], ["First fruit", "About 3–5 years"], ["Size", "15–20 ft small tree"]] },
  apple: { intro: "Old American, English and European apples you won't find at the store: russets, keepers, pie apples and cider apples.", f: [["Hardiness", "Zones 4–8 for most"], ["Pollination", "Plant 2 varieties; triploids need 2 others"], ["First fruit", "About 2–5 years"], ["Size", "Depends on rootstock"]] },
  asianpear: { intro: "Crisp, juicy, apple-shaped pears that are ready to eat right off the tree. Many keep for months.", f: [["Hardiness", "Zones 5–9 (some to 4)"], ["Pollination", "Plant 2 varieties"], ["First fruit", "About 3–5 years"], ["Size", "Depends on rootstock"]] },
  grape: { intro: "Cold-hardy table, juice and wine grapes, including seedless types and the University of Minnesota wine grapes.", f: [["Hardiness", "Varies: see each variety"], ["Pollination", "Most are self-fertile"], ["First fruit", "About 3 years"], ["Size", "Vine, needs a trellis"]] },
  fig: { intro: "Figs that can handle northern winters, plus compact types for pots you can bring inside.", f: [["Hardiness", "Zones 7–10; hardy types to 6 with protection"], ["Pollination", "No pollinator needed"], ["First fruit", "About 1–2 years"], ["Size", "6–15 ft, or a pot"]] },
  chestnut: { intro: "Big, sweet, easy-peeling nuts from European, Japanese, Chinese and hybrid trees, including blight-resistant types.", f: [["Hardiness", "Zones 4–8 (varies)"], ["Pollination", "Plant 2 that make pollen"], ["First nuts", "About 3–5 years (grafted)"], ["Size", "Large tree"]] },
  perennial: { intro: "Vegetables you plant once and harvest for years: asparagus, sea kale, skirret, sochan, Turkish rocket and more.", f: [["Hardiness", "Varies by crop"], ["Comes back", "Every year"], ["First harvest", "Often year 2"], ["Sold as", "Plants, roots and seeds"]] },
};
const NEEDS_PARTNER = { pawpaw: 1, asianpear: 1, apple: 1, chestnut: 1, honeyberry: 1, cornelian: 1 };

const researching = v => /still researching|still learning|we're still/.test(lineOf(v));
function fit(v) {
  const k = v.tr.k, w = v.tr.w, d = (v.description || "").toLowerCase(), good = [], bad = [];
  if (k.has("self")) good.push("only have room for one plant");
  if (k.has("seedless")) good.push("want seedless fruit");
  if (k.has("thornless")) good.push("hate getting scratched at picking time");
  if (k.has("resist")) good.push("would rather not fuss with disease");
  if (k.has("hardy")) good.push("garden somewhere with hard winters");
  if (k.has("compact")) good.push("are short on space or growing in a pot");
  if (k.has("twocrop")) good.push("want more than one harvest a year");
  if (k.has("early")) good.push("have a short season or want the first harvest");
  if (k.has("late")) good.push("want to stretch the harvest later into fall");
  if (k.has("seeds")) good.push("want more fruit and fewer seeds per bite");
  if (k.has("big")) good.push(v.fruit === "chestnut" ? "want big nuts" : "want big, impressive fruit");
  if (k.has("sweet")) good.push("have a sweet tooth");
  if (k.has("keeps")) good.push("want fruit that keeps after picking");
  if (k.has("productive")) good.push("want a heavy crop");
  if (k.has("shade")) good.push("have a shady spot to fill");
  if (k.has("wildlife")) good.push("are planting for deer and wildlife");
  if (k.has("native")) good.push("want a native plant");
  if (k.has("award")) good.push("want proven, award-winning quality");
  if (k.has("male")) good.push("need a pollinator for female vines");
  if (v.offers.length >= 5) good.push("want one that's easy to find in stock");
  if (!good.length) good.push("collect named varieties and want something unusual");
  if (k.has("male")) bad.push("you want fruit: male vines don't fruit, they pollinate");
  if (w.has("spreads")) bad.push("you want it to stay put: it spreads");
  if (w.has("cracks")) bad.push("you get heavy late-summer rain: the fruit can split");
  if (w.has("prone")) bad.push("you won't keep an eye out for disease");
  if (w.has("poorkeep")) bad.push("you need fruit that keeps: eat or process it fast");
  if (w.has("protect")) bad.push("you can't give it winter protection");
  if (w.has("ornamental")) bad.push("you're after fruit: it's grown more for looks");
  if (w.has("stings")) bad.push("you don't want to wear gloves to harvest");
  if (w.has("needspollen")) bad.push("you can only plant one: it needs a pollinating partner");
  else if (NEEDS_PARTNER[v.fruit] && !k.has("self") && !k.has("selfpart")) bad.push("you can only plant one: it needs a second variety nearby");
  else if (v.fruit === "kiwi" && v.sex === "female") bad.push("you can only plant one: it needs a male vine nearby");
  if (/bitter/.test(d)) bad.push("you're sensitive to bitter aftertastes");
  if (/long, hot season/.test(d)) bad.push("your summers are short or cool");
  if (/thinning/.test(d)) bad.push("you don't want to thin fruit in a heavy year");
  if (/inferior|below-average flavor|mixed reviews/.test(d)) bad.push("eating quality is your top priority");
  if (researching(v) || /limited (public )?(detail|documentation)|no reliable|undocumented|no independent/.test(d)) bad.push("you want a well-documented variety");
  if (v.offers.length === 1) bad.push("you want a backup seller: only one has it now");
  return { good: good.slice(0, 6), bad: bad.slice(0, 5) };
}
function factsOf(v) {
  const f = [], k = v.tr.k;
  for (const s of identity(v)) if (!v.crop) f.push(["Type", s]);
  if (v.crop) { f.push(["Crop", v.crop_name]); if (v.latin) f.push(["Latin name", v.latin]); f.push(["Sold as", v.sold === "seed" ? "Seed packet" : "Live plant or root"]); f.push(["Named cultivar", v.named ? "Yes" : "No, the plain species"]); }
  if (v.color && !v.crop) f.push(["Color", capS(v.color)]);
  if (v.fruit === "grape") { f.push(["Seeds", v.seedless ? "Seedless" : "Seeded"]); if (v.hardy_to) f.push(["Hardy to", `Zone ${v.hardy_to}`]); }
  if (v.fruit === "kiwi") f.push(["Flowers", v.sex === "male" ? "Male (pollinator, no fruit)" : v.sex === "self" ? "Self-fertile" : "Female (needs a male)"]);
  if (v.skin) f.push(["Skin", capS(v.skin)]);
  const ripe = k.has("early") && k.has("late") ? "Early to late" : k.has("early") ? "Early" : k.has("late") ? "Late" : null;
  if (ripe) f.push([v.fruit === "chestnut" ? "Nuts drop" : "Ripens", ripe]);
  if (v.fruit !== "kiwi") {
    const pol = k.has("self") ? "Self-fertile" : k.has("selfpart") ? "Partly self-fertile" : v.tr.w.has("needspollen") ? "Needs a pollinating partner" : NEEDS_PARTNER[v.fruit] ? "Needs a second variety" : null;
    if (pol) f.push(["Pollination", pol]);
  }
  if (v.incompatible?.length) f.push(["Don't pair with", v.incompatible.map(id => D.byKey[`${v.fruit}.${id}`]?.name || id).join(", ")]);
  if (k.has("resist") || v.tr.w.has("prone")) f.push(["Disease", k.has("resist") ? "Resistant" : "Prone"]);
  if (k.has("thornless")) f.push(["Thorns", "Few or none"]);
  if (k.has("hardy")) f.push(["Cold", "Extra cold-hardy"]);
  if (k.has("seeds")) f.push(["Seeds", "Few"]);
  if (k.has("keeps") || v.tr.w.has("poorkeep")) f.push(["Storage", k.has("keeps") ? "Keeps well" : "Doesn't keep"]);
  if (v.tr.w.has("spreads")) f.push(["Habit", "Spreads"]);
  return f;
}

// --- partners and look-alikes
function partnersOf(v) {
  const pool = D.all.filter(x => x.fruit === v.fruit && x.key !== v.key && x.inStock && !x.best?.suspect);
  const byFind = (a, b) => b.offers.length - a.offers.length || (a.best?.mid ?? 1e9) - (b.best?.mid ?? 1e9);
  if (v.fruit === "kiwi" && v.sex !== "self") {
    const want = v.sex === "male" ? x => x.sex === "female" : x => x.sex === "male";
    const list = pool.filter(x => want(x) && (x.species === v.species || !v.species)).sort(byFind).slice(0, 4);
    return { title: v.sex === "male" ? "Female vines it can pollinate" : "Male vines to pollinate it", sub: v.sex === "male" ? "Male vines don't fruit. Plant one with up to about 8 females of the same species." : "Female vines need a male of the same species nearby. One male can serve several females.", list };
  }
  if (v.fruit === "honeyberry") {
    const list = pool.filter(x => !v.bloom || x.bloom === v.bloom).sort(byFind).slice(0, 4);
    return { title: "Pairs well with", sub: (v.tr.k.has("self") ? "It can fruit on its own, but crops better with a partner that blooms at the same time." : "Honeyberries need a partner that blooms at the same time.") + (v.bloom ? ` These are ${v.bloom.toLowerCase()}s too.` : ""), list };
  }
  if (v.fruit === "chestnut") {
    const list = pool.filter(x => !x.tr.w.has("needspollen")).sort((a, b) => (b.tags || []).includes("Pollen producer") - (a.tags || []).includes("Pollen producer") || byFind(a, b)).slice(0, 4);
    return { title: "Pairs well with", sub: "Chestnuts need a second tree that makes pollen. These aren't pollen-sterile.", list };
  }
  if (v.fruit === "asianpear") {
    const bad = new Set([...(v.incompatible || []), ...D.all.filter(x => x.fruit === "asianpear" && (x.incompatible || []).includes(v.id)).map(x => x.id)]);
    const list = pool.filter(x => !bad.has(x.id) && !x.poor_pollinizer).sort(byFind).slice(0, 4);
    return { title: "Pairs well with", sub: "Asian pears need a second variety that blooms at the same time. These are good matches" + (bad.size ? ", and we left out ones known not to work with it." : "."), list };
  }
  if (NEEDS_PARTNER[v.fruit] && !v.tr.k.has("self")) {
    const same = x => ["early", "late"].filter(r => v.tr.k.has(r)).every(r => x.tr.k.has(r));
    const list = pool.sort((a, b) => same(b) - same(a) || byFind(a, b)).slice(0, 4);
    return { title: "Pairs well with", sub: `${v.F.plural} set more fruit with a second, different variety nearby. These are easy to find${["early", "late"].some(r => v.tr.k.has(r)) ? " and ripen in a similar window" : ""}.`, list };
  }
  const score = x => [...v.tr.k].filter(t => x.tr.k.has(t)).length + (x.color && x.color === v.color ? 1 : 0) + (x.type && x.type === v.type ? 1 : 0) + (x.crop && x.crop === v.crop ? 3 : 0);
  return { title: "You might also like", sub: `Other ${v.F.plural.toLowerCase()} with a lot in common.`, list: pool.sort((a, b) => score(b) - score(a) || byFind(a, b)).slice(0, 4) };
}
function firstPicks(fid) {
  const sc = v => v.offers.length * 2 + (v.tr.k.has("resist") ? 3 : 0) + (v.awards?.length ? 2 : 0) + (v.breeder ? 1 : 0) + (v.tr.k.has("self") ? 2 : 0) - v.tr.w.size * 2 - (v.sex === "male" ? 20 : 0) - (researching(v) ? 8 : 0) - (v.sold === "seed" ? 3 : 0);
  return D.all.filter(v => v.fruit === fid && v.inStock && !v.best.suspect && !v.best.pickup).sort((a, b) => sc(b) - sc(a)).slice(0, 3);
}

// --- small render helpers
const fPrice = v => v.inStock ? rowTotal(v.best) : `<span class="total t-out">${neverSold(v) ? "Not sold yet" : "Sold out"}</span>`;
function cardBadge(v) {
  if (!v.inStock) return neverSold(v) ? `<span class="vbadge out">Not sold yet</span>` : `<span class="vbadge out">Sold out</span>`;
  const so = v.best?.sale ? v.best : null;
  if (so) return `<span class="vbadge sale">${so.sale.pct ? `${so.sale.pct}% off` : "On sale"}</span>`;
  const h = v.ph?.badges || [];
  if (h.includes("lowest")) return `<span class="vbadge low">Lowest seen</span>`;
  if (h.includes("drop")) return `<span class="vbadge low">Price drop</span>`;
  if (v.savings >= 10) return `<span class="vbadge hot">${money(Math.round(v.savings))} under next</span>`;
  if (h.includes("back")) return `<span class="vbadge new">Back in stock</span>`;
  if (v.awards?.length) return `<span class="vbadge aw">Award winner</span>`;
  if (v.fresh && !D.meta[v.fruit]?.allFresh) return `<span class="vbadge new">New seller</span>`;
  if (v.offers.length === 1) return `<span class="vbadge one">Only 1 seller</span>`;
  return "";
}
const cmpBtn = v => { const on = S.cmp.includes(v.key); return `<button class="cmpb" data-cmp="${v.key}" aria-pressed="${on}" aria-label="${on ? "Remove" : "Add"} ${esc(v.name)} ${on ? "from" : "to"} compare">${on ? "✓ Comparing" : "+ Compare"}</button>`; };
function vcard(v) {
  const n = v.offers.length, b = v.best;
  return `<article class="vc">
    <a class="vc-hit" href="${vhref(v)}" data-open="${v.key}">
      <span class="vc-art">${fruitArt(v, v.inStock)}${cardBadge(v)}${S.fruit === "all" || S.view !== "board" ? `<span class="vc-fr">${esc(v.F.name)}</span>` : ""}</span>
      <span class="vc-body"><h3 class="vc-nm">${esc(v.name)}${S.starred.has(v.key) ? ` <span class="starred" title="On your watch list">${ICON.star}</span>` : ""}</h3>
        <span class="vc-ln">${esc(lineOf(v))}</span>${chipsHTML(v, 3)}</span>
    </a>
    <div class="vc-foot">
      <span class="vc-pr">${fPrice(v)}${v.inStock ? `<small class="vc-how"><span class="pbadge ${b.pickup ? "pk" : "dl"}">${b.pickup ? "Pickup only" : "Delivered"}</span>${n} seller${n > 1 ? "s" : ""}</small>${v.savings >= 3 && !b.suspect ? `<small class="sv">${money(Math.round(v.savings))} less than the next seller</small>` : ""}${b.suspect ? `<small class="warn">check price</small>` : ""}` : `<small>${v.lastSeen ? `last seen ${money(v.lastSeen.price)}` : neverSold(v) ? "no nursery we check sells it yet" : "no price seen yet"}</small>`}</span>
      <span class="vc-act">${v.inStock ? wagonBtn(v, "icon") : starBtn(v)}${cmpBtn(v)}</span>
    </div>
  </article>`;
}
const fpick = v => `<a class="fpick" href="${vhref(v)}" data-open="${v.key}"><b>${esc(v.name)}</b><i>${esc(lineOf(v))}</i>${v.inStock ? `<span>from ${rowTotal(v.best)}</span>` : `<span class="total t-out">Sold out</span>`}</a>`;

// --- slot machine
function spinPool() { return D.all.filter(v => v.inStock && !v.best.suspect && v.sex !== "male" && !researching(v) && v.tr.k.size); }
function slotHTML() {
  const pool = spinPool(); if (!pool.length) return "";
  let v = D.byKey[S.spin]; if (!v || !v.inStock) { v = pool[Math.floor(Math.random() * pool.length)]; S.spin = v.key; }
  const top = CHIP_ORDER.find(k => v.tr.k.has(k));
  return `<div class="slot${S.spun ? " spun" : ""}" id="slot" aria-live="polite">
    <div class="slot-h"><b>Variety slot machine</b><span>${pool.length} TO WIN</span></div>
    <div class="reels">
      <div class="reel"><small>VARIETY</small><span>${esc(v.name)}<br><em>${esc(v.F.name)}</em></span></div>
      <div class="reel"><small>BEST TRAIT</small><span>${esc(top ? chipLabel(v, top) : "Rare find")}</span></div>
      <div class="reel"><small>DELIVERED</small><span class="mono">${money(Math.round(v.best.mid ?? v.best.lo ?? v.best.price))}</span></div>
    </div>
    <p class="slot-line">“${esc(lineOf(v))}”</p>
    <div class="slot-acts"><button class="spin" data-spin>SPIN</button><a class="slot-go" href="${vhref(v)}" data-open="${v.key}">See its profile →</a></div>
  </div>`;
}

// --- ticker of price moves
function buildTicker() {
  const el = $("#ticker"); if (!el) return;
  const items = [];
  for (const v of D.all) {
    if (!v.inStock || v.best?.suspect) continue;
    const h = v.ph?.badges || [], so = v.offers.find(o => o.sale);
    let tag = null;
    if (so) tag = ["sale", so.sale.pct ? `${so.sale.pct}% OFF` : "SALE"];
    else if (h.includes("lowest")) tag = ["lo", "LOWEST"];
    else if (h.includes("drop")) tag = ["dn", `▼${-v.ph.pct}%`];
    else if (h.includes("back")) tag = ["back", "BACK"];
    if (tag) items.push(`<a href="${vhref(v)}" data-open="${v.key}"><span class="tk-tag ${tag[0]}">${tag[1]}</span>${esc(v.name)} ${esc(v.F.name.toLowerCase())} <b>${money(Math.round(v.best.mid ?? v.best.price))}</b></a>`);
  }
  if (items.length < 4) { el.hidden = true; return; }
  const run = items.slice(0, 24).join("");
  // the copy after the first run keeps the loop seamless; screen readers and keyboards only get the first
  const copy = run.replace(/<a /g, '<a tabindex="-1" ');
  el.innerHTML = `<div class="tk-run">${run}<span aria-hidden="true" style="display:contents">${copy}</span></div>`;
  el.hidden = false;
  const setSpeed = () => { const r = $("#ticker")?.firstElementChild; if (!r) return; const pxPerSec = innerWidth < 640 ? 24 : 34; r.style.animationDuration = `${Math.max(30, Math.round(r.scrollWidth / 2 / pxPerSec))}s`; };
  requestAnimationFrame(setSpeed);
  if (!buildTicker.bound) { buildTicker.bound = true; let t; addEventListener("resize", () => { clearTimeout(t); t = setTimeout(setSpeed, 300); }); }
}

// --- views
// saved filter chips only narrow a fruit list or a search; they never replace the homepage
const isHome = () => S.view === "board" && S.fruit === "all" && !S.q.trim() && !S.need.size;
function needCounts(vs) { const c = {}; for (const [k] of NEEDS) c[k] = vs.filter(v => v.inStock && v.tr.k.has(k)).length; return c; }
function homeView() {
  const live = D.all.filter(v => v.inStock);
  const nNurs = nurseryCount(D.fruits.filter(f => D.meta[f.id]).map(f => D.meta[f.id].fd));
  const back = live.filter(v => v.ph?.badges.includes("back")).length, sales = saleDeals().length;
  const cnt = needCounts(D.all), needs = NEEDS.filter(([k]) => cnt[k] >= 3).sort((a, b) => cnt[b[0]] - cnt[a[0]]).slice(0, 10);
  const top = frontpage(live, 8), watchedBack = live.filter(v => S.starred.has(v.key));
  const runs = D.fruits.filter(f => D.meta[f.id]).map(f => ({ f, r: D.meta[f.id].fd.last_run || {} }));
  return `<section class="hx dark bleed" aria-labelledby="hero-h">
    <div class="hx-main">
      <p class="kicker"><span class="livedot"></span>${pricesCheckedLabel()} · ${nNurs} nurseries</p>
      <h1 id="hero-h">Rare fruit plants, priced to your door.</h1>
      <p class="lead">Every named variety, every nursery that has it, and what it really costs with shipping to <span class="hzip"><label class="sr" for="heroZip">Your ZIP code</label><input id="heroZip" type="text" inputmode="numeric" autocomplete="postal-code" maxlength="5" value="${esc(D.shipTo)}" aria-describedby="heroZipMsg"><button type="button" class="hzip-go" data-herozip>Update prices</button></span>. <span class="lead-more">Find the one that fits your yard, then grab the best deal.</span></p>
      <p class="hzip-msg" id="heroZipMsg" role="status"></p>
      <div class="counters">
        <span><b>${live.length}</b><span>varieties in stock</span></span>
        ${sales ? `<a href="#sales" data-go="sales"><b>${sales}</b><span>on sale now</span></a>` : ""}
        ${back ? `<span><b>${back}</b><span>back in stock lately</span></span>` : ""}
        <span><b>${nNurs}</b><span>nurseries tracked</span></span>
      </div>
    </div>
    <div class="hx-needs" role="group" aria-labelledby="need-h">
      <h2 class="h2" id="need-h">I want the one that…</h2>
      <div class="needs">${needs.map(([k, l]) => `<button class="need" data-needgo="${k}" aria-label="${esc(cap(l))}: ${cnt[k]} in stock"><span>${esc(l)}</span><i aria-hidden="true">${cnt[k]}</i></button>`).join("")}</div>
    </div>
  </section>
  <div class="ticker bleed" id="ticker" role="region" aria-label="Latest price moves (scrolling, pauses on hover)" hidden></div>
  ${watchedBack.length ? `<p class="watchback" style="margin-top:18px"><b>★ Back in stock from your watch list:</b> ${watchedBack.map(v => `<a href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a>`).join(", ")}</p>` : ""}
  <div class="secthead"><h2 class="h2">Pick a fruit</h2><span class="ct">Prices include shipping to ${esc(D.shipTo)}</span></div>
  <div class="ctiles">${D.fruits.filter(f => D.meta[f.id] && !isVegF(f)).map(f => {
    const l = live.filter(v => v.fruit === f.id), lows = l.map(v => v.best).filter(b => b && b.lo != null && !b.suspect && !b.pickup).map(b => b.lo).sort((a, b) => a - b);
    const rep = [...l].sort(SORTS.deal)[0] || D.all.find(v => v.fruit === f.id);
    return `<a class="ctile" href="${PATH(f.id)}" data-fruit="${f.id}"><span class="art">${rep ? fruitArt(rep) : ""}</span><b>${esc(f.plural)}</b><small><span>${l.length ? `${l.length} in stock` : "sold out for now"}</span>${lows.length ? `<em>from ${money(Math.round(lows[0]))}</em>` : ""}</small></a>`;
  }).join("")}</div>
  ${vegHome(live)}
  ${top.length ? `<div class="secthead"><h2 class="h2">Hot right now${tip("best")}</h2><a href="#sales" data-go="sales">All ${sales} sales →</a></div><div class="vgrid">${top.map(vcard).join("")}</div>` : ""}
  <div class="how" aria-label="How it works">
    <div><i>1</i><b>Find your variety</b><span>Browse a fruit, search, or pick what you need it to do.</span></div>
    <div><i>2</i><b>Compare every seller</b><span>Prices already include shipping to your door.</span></div>
    <div><i>3</i><b>Add to your wagon</b><span>It works out the cheapest way to order everything.</span></div>
  </div>
  ${updatesStrip(runs)}
  <div class="foot"><p>Prices don't include sales tax, and stock can change during the day, so check the nursery's page before you order.</p>${affDisclose()}<p><a href="#about" data-go="about">How prices and checks work</a> · <a href="about/">About FruitHound</a> · <a href="privacy/">Privacy policy</a></p></div>`;
}

function fruitView() {
  const one = S.fruit !== "all" ? D.fruits.find(f => f.id === S.fruit && D.meta[f.id]) : null;
  const vs = D.all.filter(v => !one || v.fruit === one.id);
  const live = vs.filter(v => v.inStock), watch = vs.filter(v => !v.inStock);
  const needOk = v => [...S.need].every(k => v.tr.k.has(k));
  const shownLive = live.filter(v => matches(v) && needOk(v)).sort(SORTS[S.sort] || SORTS.deal);
  const shownWatch = watch.filter(v => matches(v) && needOk(v)).sort((a, b) => !!S.starred.has(b.key) - !!S.starred.has(a.key) || (b.awards?.length || 0) - (a.awards?.length || 0) || b.out.length - a.out.length);
  const searching = !!S.q.trim(), nF = S.f.size + S.forms.size + S.need.size, filtering = searching || nF > 0 || vegFiltering();
  const fruitsInView = one ? [one] : D.fruits.filter(f => D.meta[f.id]);
  const budgetNote = fruitsInView.map(f => `${f.plural.toLowerCase()} under $${f.budget_under}`).join(", ");
  const groups = filterGroups(budgetNote), flabel = Object.fromEntries(groups.flatMap(g => g[1]).map(([k, t]) => [k, t]));
  const nbase = vs.filter(v => v.inStock && matches(v)), cnt = {};
  for (const [k] of NEEDS) cnt[k] = nbase.filter(v => v.tr.k.has(k) && [...S.need].every(n => v.tr.k.has(n))).length;
  const needs = NEEDS.filter(([k]) => cnt[k] > 0 || S.need.has(k));
  const L = paged(shownLive, "live", 24), Wd = paged(shownWatch, "sold", 12, S.soldKey);
  const soldOpen = S.soldOpen || (filtering && !shownLive.length && shownWatch.length > 0);
  const P = one ? PRIMER[one.id] : null;
  const title = searching ? `Results for “${esc(S.q.trim())}”` : one ? esc(one.plural) : S.need.size ? "Plants that " + [...S.need].map(k => esc(NEED_LABEL[k])).join(" and ") : "All plants";
  const runs = fruitsInView.map(f => ({ f, r: D.meta[f.id].fd.last_run || {} }));
  const firsts = one && !filtering ? firstPicks(one.id) : [];
  const openSide = typeof innerWidth === "number" ? innerWidth > 760 || S.filtersOpen : true;
  const onChips = [...[...S.need].map(k => `<button class="chip x" data-need="${k}" aria-label="Remove filter">${esc(cap(NEED_LABEL[k]))}</button>`),
    ...[...S.f].map(k => `<button class="chip x" data-f="${k}" aria-label="Remove filter ${esc(flabel[k] || k)}">${esc(flabel[k] || k)}</button>`),
    ...[...S.forms].map(k => `<button class="chip x" data-form="${k}" aria-label="Remove filter ${esc(FORM_LABEL[k])}">${esc(FORM_LABEL[k])}</button>`)];
  return `<section class="fx dark bleed">
    <div class="fx-main">
      <p class="crumb"><a href="#" data-go="home">All plants</a>${one || searching || S.need.size ? ` / ${one ? esc(one.plural) : searching ? "Search" : "Filtered"}` : ""}</p>
      <h1>${title}</h1>
      ${one?.latin && !searching ? `<p class="latin">${esc(one.latin)}</p>` : ""}
      ${P && !searching ? `<p class="intro">${esc(P.intro)}</p>` : `<p class="intro">${shownLive.length} in stock${shownWatch.length ? `, ${shownWatch.length} sold out` : ""}. Prices include shipping to ${esc(D.shipTo)}.</p>`}
    </div>
    ${P && !searching ? `<div class="primer">${P.f.map(([a, b]) => `<div><small>${esc(a)}</small><b>${esc(b)}</b></div>`).join("")}</div>` : ""}
    ${needs.length ? `<div class="fx-needs"><h2 class="h2">I want ${one ? `the ${esc(one.name.toLowerCase())}` : "the one"} that…</h2>
      <div class="needs">${[...needs].sort((a, b) => S.need.has(b[0]) - S.need.has(a[0]) || cnt[b[0]] - cnt[a[0]]).map(([k, l]) => `<button class="need" data-need="${k}" aria-pressed="${S.need.has(k)}"><i>${S.need.has(k) ? "✓" : cnt[k]}</i>${esc(l)}</button>`).join("")}</div></div>` : ""}
  </section>
  ${firsts.length ? `<section class="firsts" aria-labelledby="first-h"><h2 class="h2" id="first-h">New to ${esc(one.plural.toLowerCase())}? Start here</h2><p>Easy to find, well documented, and few drawbacks.</p><div class="firsts-g">${firsts.map(fpick).join("")}</div></section>` : ""}
  ${D.shipTo !== HOME_ZIP ? `<p class="run muted zipnote">Priced for ZIP ${esc(D.shipTo)} (${esc(D.shipState)}): exact where a nursery publishes its rates, otherwise estimated from distance.${D.blocked ? ` ${D.blocked} nurser${D.blocked > 1 ? "ies don't" : "y doesn't"} ship some of these plants to ${esc(D.shipState)}, so those listings are left out.` : ""}</p>` : ""}
  <div class="board">
    <details class="fside"${openSide ? " open" : ""} id="fside">
      <summary>Filters <small>${nF ? `${nF} on` : ""}</small></summary>
      <div class="fside-in">
        <div class="sheet-h"><b>Filters</b>${nF ? `<button data-clearf>Clear all</button>` : ""}</div>
        ${groups.map(([g, items]) => `<div class="fgrp"><span>${g}</span><div>${items.map(([k, t, why]) => `<button class="fchip" data-f="${k}" aria-pressed="${S.f.has(k)}" data-tip="${esc(why)}">${esc(t)}</button>`).join("")}</div></div>`).join("")}
        <div class="fgrp"><span>Plant form</span><div>${FORMS.map(([k, t]) => `<button class="fchip" data-form="${k}" aria-pressed="${S.forms.has(k)}">${t}</button>`).join("")}</div></div>
        ${nF ? `<button class="linkbtn" data-clearf>Clear all filters</button>` : ""}
        <button class="sheet-done" data-closef>Show ${shownLive.length} in stock</button>
      </div>
    </details>
    <section class="bmain" aria-labelledby="all-h">
      ${one?.group_by === "crop" ? vegBar(vs) : ""}
      <div class="btool"><h2 class="h2" id="all-h">${shownLive.length} in stock${tip("delivered")}</h2>
        <select id="sort" aria-label="Sort by">${Object.entries(SORT_LABEL).map(([k, t]) => `<option value="${k}">Sort: ${t}</option>`).join("")}</select></div>
      ${onChips.length ? `<div class="onchips">${onChips.join("")}<button class="linkbtn" data-clearf>Clear all</button></div>` : ""}
      ${L.page.length ? `<div class="vgrid">${L.page.map(vcard).join("")}</div>` : `<div class="empty">${shownWatch.length ? "Nothing in stock matches, but there are sold-out matches below." : "Nothing matches."} ${filtering ? `<button class="linkbtn" data-clearf>Clear search and filters</button>` : ""}</div>`}
      ${L.more}
      ${shownWatch.length ? `<details class="soldout" id="soldout"${soldOpen ? " open" : ""}>
        <summary>${shownWatch.some(neverSold) ? "Sold out or not sold yet" : "Sold out everywhere right now"} <span class="ct">${shownWatch.length} variet${shownWatch.length === 1 ? "y" : "ies"}</span>${ICON.chev}</summary>
        <p>No nursery we check has these right now. Tap one for its profile, or <b>Watch</b> it to have it called out when it's back.</p>
        <div class="vgrid">${Wd.page.map(vcard).join("")}</div>${Wd.more}
      </details>` : ""}
    </section>
  </div>
  ${one && !filtering && !isVegF(one) ? growNote() : ""}
  ${one && !filtering ? azHTML(one, vs) : ""}
  ${one && !filtering ? qaHTML(one) : ""}
  ${statusHTML(runs)}
  <div class="foot"><p>Prices don't include sales tax, and stock can change during the day, so check the nursery's page before you order.</p>${affDisclose()}<p><a href="#about" data-go="about">How prices and checks work</a> · <a href="about/">About FruitHound</a> · <a href="privacy/">Privacy policy</a></p></div>`;
}

function phChart(h) {
  const pts = h.low.map((x, i) => ({ i, p: x.p })), ps = pts.filter(x => x.p != null).map(x => x.p);
  if (ps.length < 2) return "";
  const lo = Math.min(...ps), hi = Math.max(...ps), pad = Math.max(3, (hi - lo) * .15), W = 600, H = 150, n = pts.length;
  const X = i => (i / Math.max(1, n - 1)) * W, Y = p => H - 8 - ((p - (lo - pad)) / ((hi + pad) - (lo - pad))) * (H - 20);
  let d = "", pen = false, first = null, last = null;
  for (const x of pts) { if (x.p == null) { pen = false; continue; } const y = Y(x.p).toFixed(1); d += pen ? ` H${X(x.i).toFixed(1)} V${y}` : ` M${X(x.i).toFixed(1)} ${y}`; pen = true; first ??= x; last = x; }
  const area = `M${X(first.i).toFixed(1)} ${H}` + d.replace(/^ M[\d.]+ [\d.]+/, ` L${X(first.i).toFixed(1)} ${Y(first.p).toFixed(1)}`) + ` L${X(last.i).toFixed(1)} ${H} Z`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Lowest plant price from ${money(lo)} to ${money(hi)} since ${fmtDate(h.start)}"><path d="${area}" fill="rgba(255,122,46,.16)"/><path d="${d.trim()}" fill="none" stroke="#ff7a2e" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>
    <div class="ph-x"><span>${fmtDate(h.start)}</span><span>${fmtDate(h.today)}</span></div>`;
}
function profileView() {
  const v = D.byKey[S.vkey];
  if (!v) return `<div class="empty">We couldn't find that variety. <a href="#" data-go="home">Back to all plants</a></div>`;
  const b = v.best, f = fit(v), facts = factsOf(v), pr = partnersOf(v), h = v.ph, unit = unitOf(v);
  const sibs = v.breeder ? D.all.filter(x => x.key !== v.key && x.breeder?.name === v.breeder.name).sort((a, c) => c.inStock - a.inStock || a.name.localeCompare(c.name)).slice(0, 12) : [];
  const offers = shownOffers(v);
  const notes = [...new Set([...(v.notes || []), ...v.offers.flatMap(o => [...(o.notes || []), o.n.caveat ? `${o.n.name}: ${o.n.caveat}` : "", o.n.note ? `${o.n.name}: ${o.n.note}` : ""])].filter(Boolean))];
  const outs = v.out.map(o => `<a ${outA(o)}>${esc(o.n.name)} · ${esc(STATUS[o.status] || o.status)}${o.price != null ? " · " + money(o.price) : ""}${isPaid(o) ? " · Paid link" : ""}</a>`).join("");
  const verdict = !h || h.allHi == null ? "" : h.allHi === h.allLo ? "Steady price" : h.lastLow != null && h.lastLow <= h.allLo ? "At its lowest" : h.lastLow != null && h.lastLow >= h.allHi ? "At its highest" : "Mid-range";
  return `<section class="px dark bleed">
    <div class="px-art" aria-hidden="true">${fruitArt(v, v.inStock)}<small>Fruit photo goes here</small></div>
    <div class="px-main">
      <p class="crumb"><a href="#" data-go="home">All plants</a> / <a href="${PATH(v.fruit)}" data-fruit="${v.fruit}">${esc(v.F.plural)}</a></p>
      <p class="kicker">${esc(v.F.name)}${v.breeder ? ` · ${v.breeder.kind === "university" ? "" : "bred by "}${esc(v.breeder.name)}` : ""}</p>
      <h1>${esc(v.name)}</h1>
      <p class="oneliner">“${esc(lineOf(v))}”</p>
      ${chipsHTML(v, 8, true)}
      <div class="px-buy">
        ${v.inStock ? `<span><small>Lowest delivered · ${esc(b.n.name)}</small><span class="big">${b.lo == null ? "Ask" : `${b.ok ? "" : "~"}${moneyR(b.lo, b.hi)}`}</span>${v.savings >= 3 ? `<span class="sv">${money(Math.round(v.savings))} less than the next seller</span>` : ""}</span>`
          : neverSold(v) ? `<span><small>Not sold by any nursery we track</small><span class="big" style="font-size:26px">Watch for it</span><span class="sv">We keep looking for sellers</span></span>` : `<span><small>Sold out everywhere right now</small><span class="big">${v.lastSeen ? money(v.lastSeen.price) : "—"}</span><span class="sv">${v.lastSeen ? `last seen at ${esc(v.lastSeen.n.name)}` : "no price seen yet"}</span></span>`}
        <span class="px-acts">${goURL(b) ? `<a class="px-go" ${outA(b, v.key)}>Buy at ${esc(b.n.name)} ↗</a>` : ""}${wagonBtn(v, "big")}${starBtn(v)}${cmpBtn(v)}</span>
      </div>
      ${goURL(b) && isPaid(b) ? `<p class="px-paid">Paid link: FruitHound may earn a commission, at no extra cost to you.</p>` : ""}${offers.length > 1 ? `<a class="px-all" href="#p-buy" data-jump="p-buy">Compare all ${offers.length} sellers ↓</a>` : ""}
    </div>
  </section>
  <nav class="jump bleed" aria-label="On this page"><div class="jump-in">
    <a href="#p-buy" data-jump="p-buy">Where to buy</a><a href="#p-fit" data-jump="p-fit">Right for you?</a><a href="#p-grow" data-jump="p-grow">Growing profile</a>${h && h.changed !== undefined ? `<a href="#p-price" data-jump="p-price">Price history</a>` : ""}${pr.list.length ? `<a href="#p-pair" data-jump="p-pair">${esc(pr.title)}</a>` : ""}
  </div></nav>
  <section class="psec" id="p-buy"><h2 class="h2">Where to buy</h2>
    <p class="lead2">${offers.length ? `${offers.length} nurser${offers.length > 1 ? "ies have" : "y has"} ${esc(v.name)} in stock${b && b.mid != null ? `, from about ${money(Math.round(b.mid))} delivered` : ""}${offers.some(o => o.last_checked) ? ` (checked ${fmtDate(offers.map(o => o.last_checked).filter(Boolean).sort().pop())})` : ""}. Cheapest first. Prices include the plant and shipping to ${esc(D.shipTo)}.${tip("delivered")}` : neverSold(v) ? "No nursery we track sells it right now. We keep looking for new sellers, and it will show up here when one turns up." : "No nursery we check has it in stock right now."}</p>
    ${offers.length ? `<div class="pf-sellers">${offers.slice(0, 3).map((o, i) => offerHTML(o, i === 0, unit)).join("")}</div>` : ""}
    ${offers.length > 3 ? `<details class="fold moresell"><summary>Show all ${offers.length} sellers</summary><div class="pf-sellers">${offers.slice(3).map(o => offerHTML(o, false, unit)).join("")}</div></details>` : ""}
    ${notes.length ? `<details class="fold"><summary>Notes on sizes and sellers (${notes.length})</summary><ul>${notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></details>` : ""}
    ${v.out.length ? `<details class="fold"${v.inStock ? "" : " open"}><summary>${v.inStock ? "Sold out at" : "Listed (sold out) at"} ${v.out.length} other seller${v.out.length > 1 ? "s" : ""}</summary><div class="oos oosbox">${outs}</div></details>` : ""}
  </section>
  <section class="psec" id="p-fit"><h2 class="h2">Is ${esc(v.name)} right for you?</h2>
    <div class="fit"><div class="yes"><b>Great if you…</b><ul>${f.good.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
    ${f.bad.length ? `<div class="no"><b>Think twice if…</b><ul>${f.bad.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : `<div class="none"><b>Downsides?</b><ul><li>None reported yet. We'll add any as we learn more.</li></ul></div>`}</div>
  </section>
  <section class="psec" id="p-grow"><div class="two">
    <div class="card"><h2 class="h2">Growing profile</h2>
      ${facts.length ? `<dl class="facts2" style="margin-top:12px">${facts.map(([a, c]) => `<dt>${esc(a)}</dt><dd>${esc(c)}</dd>`).join("")}</dl>` : `<p class="lead2">We haven't gathered growing details for this one yet.</p>`}
      ${PRIMER[v.fruit] ? `<p class="lead2" style="margin-top:12px">${esc(v.F.plural)} in general: ${PRIMER[v.fruit].f.map(([a, c]) => `${esc(a.toLowerCase())} ${esc(c.charAt(0).toLowerCase() + c.slice(1))}`).join("; ")}.</p>` : ""}
    </div>
    <div class="card story"><h2 class="h2">The story</h2>
      <p style="margin-top:12px">${esc(v.description || v.summary || "")}</p>
      <div class="meta">
        ${v.breeder ? `<span><span>${v.breeder.kind === "university" ? "University release" : "Bred by"}:</span> <b>${esc(v.breeder.name)}</b></span>` : ""}
        ${v.aliases?.length ? `<span><span>Also sold as:</span> <b>${esc(v.aliases.join(", "))}</b></span>` : ""}
        ${v.refs?.length ? `<span><span>Sources:</span> ${v.refs.slice(0, 4).map(u => { let h = u; try { h = new URL(u).hostname.replace(/^www\./, ""); } catch {} return `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(h)}</a>`; }).join(", ")}</span>` : ""}
        ${(v.awards || []).map(a => `<span class="b award" style="align-self:flex-start;font-size:12.5px;padding:4px 8px">${ICON.award}${esc(a)}</span>`).join("")}
      </div>
      ${sibs.length ? `<p class="lead2" style="margin-top:16px"><b>More from ${esc(v.breeder.name)}</b></p><div class="sibs">${sibs.map(x => `<a class="sib" href="${vhref(x)}" data-open="${x.key}">${esc(x.name)}</a>`).join("")}</div>` : ""}
    </div>
  </div></section>
  ${h ? `<section class="psec" id="p-price"><div class="ph dark">
    <div class="secthead" style="margin:0 0 6px"><h2 class="h2">Price history</h2><span class="soft" style="font-size:13px">Lowest in-stock plant price at any seller, before shipping</span></div>
    <div class="ph-stats">
      <span><small>NOW</small><b style="color:var(--yel)">${h.lastLow != null ? money(h.lastLow) : "Sold out"}</b></span>
      ${h.allLo != null ? `<span><small>LOWEST SEEN</small><b style="color:var(--mint)">${money(h.allLo)}</b></span><span><small>HIGHEST SEEN</small><b style="color:#ff8a80">${money(h.allHi)}</b></span>` : ""}
      ${verdict ? `<span class="ph-verdict">${verdict}</span>` : ""}
    </div>
    ${phChart(h)}
    ${alertHTML(v)}
    <div class="ph-foot"><span>${S.starred.has(v.key) ? "★ You're watching this one. It's called out at the top of the home page when it's back or cheaper." : "Tap Watch to keep an eye on this one."}</span><button data-hist="${v.key}">Full price tracker →</button></div>
  </div></section>` : ""}
  ${pr.list.length ? `<section class="psec" id="p-pair"><h2 class="h2">${esc(pr.title)}</h2><p class="lead2">${esc(pr.sub)}</p><div class="pairs">${pr.list.map(fpick).join("")}</div></section>` : ""}
  <div class="foot"><p>Prices don't include sales tax, and stock can change during the day, so check the nursery's page before you order.</p>${affDisclose()}<p><a href="about/">About FruitHound</a> · <a href="privacy/">Privacy policy</a></p></div>`;
}

function compareView() {
  const cv = S.cmp.map(k => D.byKey[k]).filter(Boolean);
  if (!cv.length) return `<section class="cmpx dark bleed"><h1>Head to head</h1></section><div class="empty">Nothing to compare yet. Tap <b>+ Compare</b> on up to 3 varieties, then come back here.</div>`;
  const lows = cv.filter(v => v.inStock && v.best.lo != null).map(v => v.best.lo), low = lows.length ? Math.min(...lows) : null;
  const factMaps = cv.map(v => new Map(factsOf(v)));
  const factKeys = [...new Set(factMaps.flatMap(m => [...m.keys()]))];
  const rows = [
    ["Fruit", v => esc(v.F.name)],
    ["What it's good for", v => `<i>${esc(lineOf(v))}</i>`],
    ["Lowest delivered", v => v.inStock ? rowTotal(v.best) : `<span class="total t-out">Sold out</span>`, v => v.inStock && low != null && v.best.lo === low && cv.length > 1],
    ["Sellers in stock", v => String(v.offers.length)],
    ["Strengths", v => [...CHIP_ORDER].filter(k => v.tr.k.has(k)).map(k => esc(chipLabel(v, k))).join(", ")],
    ["Watch-outs", v => Object.keys(WARN).filter(k => v.tr.w.has(k)).map(k => esc(WARN[k])).join(", ")],
    ...factKeys.map(fk => [fk, (v, i) => esc(factMaps[i].get(fk) || "")]),
    ["Bred by", v => esc(v.breeder?.name || "")],
    ["Awards", v => esc((v.awards || []).join("; "))],
  ];
  return `<section class="cmpx dark bleed"><p class="crumb"><a href="#" data-go="home">All plants</a> / Compare</p><h1>Head to head</h1></section>
  <div class="ctable"><table>
    <thead><tr><th scope="col"><span class="sr">Variety</span></th>${cv.map(v => `<th scope="col"><a href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a><i>${esc(v.F.name)}</i><button data-cmp="${v.key}">Remove</button></th>`).join("")}</tr></thead>
    <tbody>${rows.map(([lab, fn, win]) => `<tr><th scope="row">${esc(lab)}</th>${cv.map((v, i) => { const val = fn(v, i); return `<td class="${win && win(v) ? "win" : ""}${val ? "" : " na"}">${val || "—"}</td>`; }).join("")}</tr>`).join("")}
      <tr><th scope="row"></th>${cv.map(v => `<td>${wagonBtn(v, "icon")}</td>`).join("")}</tr></tbody>
  </table></div>
  <p class="lead2" style="margin-top:12px">Compare up to 3 at a time, across any fruits. <a href="#" data-cmpclear>Clear all</a></p>`;
}
function updateTray() {
  let t = $("#tray"); if (!t) { t = document.createElement("div"); t.id = "tray"; document.body.appendChild(t); }
  const cv = S.cmp.map(k => D.byKey[k]).filter(Boolean), show = cv.length && S.view !== "compare" && S.view !== "seeds";
  document.body.classList.toggle("has-tray", !!show);
  const pv = S.view === "variety" && !show ? D.byKey[S.vkey] : null;
  document.body.classList.toggle("has-buy", !!(pv && pv.inStock));
  if (pv && pv.inStock) {
    const b = pv.best;
    t.className = "buybar"; t.hidden = false;
    t.innerHTML = `<div class="buybar-in"><span><small>${esc(pv.name)} · ${esc(b.n.name)}</small><b>${b.lo == null ? "Ask" : `${b.ok ? "" : "~"}${moneyR(b.lo, b.hi)}`}</b></span><span class="bb-acts">${goURL(b) ? `<a class="bb-go" ${outA(b, pv.key)} aria-label="Buy at ${esc(b.n.name)}${isPaid(b) ? " (paid link)" : ""}">Buy ↗</a>` : ""}${wagonBtn(pv, "big")}</span></div>`;
    return;
  }
  t.className = show ? "tray" : ""; t.hidden = !show;
  t.innerHTML = show ? `<div class="tray-in"><span>Comparing <b>${cv.map(v => esc(v.name)).join(", ")}</b>${cv.length < 3 ? ` <span style="color:var(--hdr-dim)">· add up to ${3 - cv.length} more</span>` : ""}</span><span style="display:flex;gap:8px"><button class="clr" data-cmpclear>Clear</button><a class="go" href="#compare" data-go="compare">Compare ${cv.length > 1 ? cv.length + " " : ""}head to head →</a></span></div>` : "";
}
function openProfile(key) {
  const v = D.byKey[key]; if (!v) return;
  acClose?.(); S.view = "variety"; S.vkey = key; S.fruit = v.fruit;
  if (S.q) { S.q = ""; $("#q").value = ""; }
  try { if (routeKey() !== key) history.pushState(null, "", vhref(v)); } catch {}
  renderTabs(); render(); updateWagonBtn(); window.scrollTo({ top: 0 });
}
function routeFromHash() {
  if (!D.all.length) return;
  const h = routeKey();
  if (!h) { S.view = "board"; S.fruit = "all"; S.vkey = null; }
  else if (["wagon", "prices", "sales", "about", "compare", "seeds", "updates"].includes(h)) S.view = h;
  else if (D.meta[h]) { S.view = "board"; S.fruit = h; }
  else { const key = D.byKey[h] ? h : D.all.find(v => v.id === h)?.key; if (key) { S.view = "variety"; S.vkey = key; S.fruit = D.byKey[key].fruit; } else return; }
  renderTabs(); render(); updateWagonBtn();
}
document.addEventListener("click", e => {
  const c = e.target.closest?.("[data-cmp]");
  if (c) { e.preventDefault(); e.stopPropagation(); const k = c.dataset.cmp; if (S.cmp.includes(k)) S.cmp = S.cmp.filter(x => x !== k); else if (S.cmp.length >= 3) { S.cmp = [...S.cmp.slice(1), k]; } else S.cmp = [...S.cmp, k]; store.set("rfd.cmp", S.cmp); render(); return; }
  if (e.target.closest?.("[data-cmpclear]")) { e.preventDefault(); S.cmp = []; store.set("rfd.cmp", S.cmp); render(); return; }
  if (e.target.closest?.("[data-spin]")) {
    const pool = spinPool(); if (!pool.length) return;
    let v; do { v = pool[Math.floor(Math.random() * pool.length)]; } while (pool.length > 1 && v.key === S.spin);
    S.spin = v.key; S.spun = true; const el = $("#slot"); if (el) { el.outerHTML = slotHTML(); } return;
  }
  const ng = e.target.closest?.("[data-needgo]");
  if (ng) { S.need = new Set([ng.dataset.needgo]); S.fruit = "all"; S.q = ""; $("#q").value = ""; setView("board"); return; }
  const nd = e.target.closest?.("[data-need]");
  if (nd) { const k = nd.dataset.need; S.need.has(k) ? S.need.delete(k) : S.need.add(k); render(); return; }
  if (e.target.closest?.("[data-closef]") || (e.target.id === "fside" && e.target.open)) { e.preventDefault(); const d = $("#fside"); if (d) { d.open = false; S.filtersOpen = false; d.scrollIntoView({ block: "start" }); } return; }
  const j = e.target.closest?.("[data-jump]");
  if (j) { e.preventDefault(); document.getElementById(j.dataset.jump)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); return; }
}, true);
document.addEventListener("toggle", e => { if (e.target.id === "fside") S.filtersOpen = e.target.open; }, true);
addEventListener("popstate", routeFromHash);

// ---------------------------------------------------------------- search and AI answers: quick answers, titles, structured data
const listAnd = a => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
function qaList(f) {
  const vs = D.all.filter(v => v.fruit === f.id), live = vs.filter(v => v.inStock), P = PRIMER[f.id];
  const pl = f.plural.toLowerCase(), nm = f.name.toLowerCase(), u = f.unit || "plant", out = [];
  const day = fmtDate(D.meta[f.id].checked || D.meta[f.id].today);
  const priced = live.filter(v => v.best && v.best.mid != null && !v.best.suspect && !v.best.pickup).sort((a, b) => a.best.mid - b.best.mid);
  if (priced.length) { const v = priced[0], b = v.best; out.push([`What's the cheapest ${nm} ${u} you can get delivered right now?`, `${v.name}, at about ${money(Math.round(b.mid))} from ${b.n.name}, including shipping to ZIP ${D.shipTo}. Prices were last checked ${day}.`, v]); }
  const most = [...live].sort((a, b) => b.offers.length - a.offers.length).filter(v => v.offers.length > 1).slice(0, 3);
  if (most.length) out.push([`Which ${pl} are easiest to find?`, `${listAnd(most.map(v => `${v.name} (${v.offers.length} sellers)`))} ${most.length > 1 ? "have" : "has"} the most nurseries with stock right now.`]);
  const fact = k => P?.f.find(([a]) => a === k)?.[1];
  const selfs = live.filter(v => v.tr.k.has("self")).map(v => v.name), hardy = live.filter(v => v.tr.k.has("hardy")).map(v => v.name);
  if (fact("Pollination")) out.push([`Do ${pl} need a pollinator?`, `${fact("Pollination")}.${selfs.length ? ` Self-fertile ones in stock now: ${listAnd(selfs.slice(0, 5))}${selfs.length > 5 ? `, plus ${selfs.length - 5} more` : ""}.` : ""}`]);
  if (fact("Hardiness")) out.push([`What growing zones do ${pl} handle?`, `${fact("Hardiness")}.${hardy.length ? ` For hard winters, look at ${listAnd(hardy.slice(0, 4))}.` : ""}`]);
  if (fact("First fruit")) out.push([`How soon do ${pl} start fruiting?`, `${fact("First fruit")} after planting.`]);
  const nN = new Set(vs.flatMap(v => [...v.offers, ...v.out].map(o => o.n?.id)).filter(Boolean)).size;
  out.push([`How many ${pl} does FruitHound track?`, `${vs.length} named varieties from ${nN} nurseries. ${live.length} are in stock right now, and prices were last checked ${day}.`]);
  return out;
}
// every variety of a fruit as a plain link, so each variety page is one click from its guide (and crawlable)
function azHTML(f, vs) {
  const all = [...vs].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }));
  const nIn = all.filter(v => v.inStock).length;
  return `<section class="az" aria-labelledby="az-h"><h2 class="h2" id="az-h">All ${all.length} ${esc(f.plural.toLowerCase())}, A to Z</h2>
    <p>${nIn} in stock right now. Each one has its own page with its story, growing notes and every seller we track.</p>
    <ul class="az-l">${all.map(v => `<li><a href="${vhref(v)}" data-open="${v.key}">${esc(v.name)}</a>${v.inStock ? ` <small>in stock</small>` : ""}</li>`).join("")}</ul></section>`;
}
function qaHTML(f) {
  const qs = qaList(f); if (!qs.length) return "";
  return `<section class="qa" aria-labelledby="qa-h"><h2 class="h2" id="qa-h">Quick answers about ${esc(f.plural.toLowerCase())}</h2>
    <div class="qa-g">${qs.map(([q, a, v]) => `<div class="qa-i"><h3>${esc(q)}</h3><p>${esc(a)}${v ? ` <a href="${vhref(v)}" data-open="${v.key}">Compare its sellers</a>` : ""}</p></div>`).join("")}</div></section>`;
}
const HOME_DESC = document.querySelector('meta[name="description"]')?.content || "";
const setAttr = (sel, attr, val) => { const el = document.querySelector(sel); if (el) el.setAttribute(attr, val); };
const crumbLD = items => ({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map(([name, item], i) => ({ "@type": "ListItem", position: i + 1, name, item })) });
const endDot = t => /[.!?…]$/.test(t) ? t : t + ".";
// a page title search engines show in full (about 60 characters): add the site name only when it fits
const withBrand = t => (t + " | FruitHound").length <= 60 ? t + " | FruitHound" : t;
function setSEO() {
  let url = SITE, desc = HOME_DESC; const ld = [];
  const v = S.view === "variety" ? D.byKey[S.vkey] : null;
  const f = !v && S.view === "board" && S.fruit !== "all" && !S.q.trim() ? D.fruits.find(x => x.id === S.fruit && D.meta[x.id]) : null;
  if (v) {
    url = SITE + vhref(v);
    const n = v.offers.length, b = v.best, fn = v.F.name.toLowerCase(), u = v.F.unit || "plant";
    document.title = withBrand(n > 1 ? `${v.name} ${fn} ${u} for sale: ${n} nurseries compared` : n === 1 ? `${v.name} ${fn} ${u} for sale: where to buy`
      : neverSold(v) ? `${v.name} ${fn}: history and where to find it` : `${v.name} ${fn} ${u}: sold out, restock watch`);
    desc = `${v.name} ${fn}${v.breeder ? ` from ${v.breeder.name}` : ""}: ${n ? `in stock at ${n} nurser${n > 1 ? "ies" : "y"}${b?.mid != null ? `, from about ${money(Math.round(b.mid))} delivered` : ""}.`
      : neverSold(v) ? "not sold by any nursery we track right now. Watch it to be told if one turns up." : "sold out at every nursery we track right now. Watch it to see when it's back."} ${endDot(lineOf(v))}`;
    desc = desc.length > 160 ? desc.slice(0, 157).replace(/\s+\S*$/, "") + "…" : desc;
    ld.push(crumbLD([["Home", SITE], [v.F.plural, SITE + PATH(v.fruit)], [v.name, url]]));
    const ps = v.offers.filter(o => o.price != null).map(o => o.price);
    if (ps.length) ld.push({ "@context": "https://schema.org", "@type": "Product", name: `${v.name} ${fn} ${u}`, description: v.summary || v.description || lineOf(v), url, category: v.F.plural,
      ...(v.breeder ? { brand: { "@type": "Brand", name: v.breeder.name } } : {}),
      offers: { "@type": "AggregateOffer", priceCurrency: "USD", lowPrice: Math.min(...ps).toFixed(2), highPrice: Math.max(...ps).toFixed(2), offerCount: v.offers.length, availability: "https://schema.org/InStock" } });
  } else if (f) {
    url = SITE + PATH(f.id);
    const live = D.all.filter(x => x.fruit === f.id && x.inStock).sort(SORTS.deal);
    const nN = new Set(live.flatMap(x => x.offers.map(o => o.n?.id))).size;
    document.title = withBrand(`${cap(f.name.toLowerCase())} ${f.units || "plants"} for sale: compare ${live.length} varieties`);
    desc = `Compare delivered prices for ${live.length} ${f.noun || f.plural.toLowerCase()} in stock at ${nN} nurseries. ${PRIMER[f.id]?.intro || ""}`;
    desc = desc.length > 160 ? desc.slice(0, 157).replace(/\s+\S*$/, "") + "…" : desc;
    ld.push(crumbLD([["Home", SITE], [f.plural, url]]));
    ld.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: qaList(f).map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
    ld.push({ "@context": "https://schema.org", "@type": "ItemList", name: `${f.plural} in stock`, itemListElement: live.slice(0, 30).map((x, i) => ({ "@type": "ListItem", position: i + 1, url: SITE + vhref(x), name: x.name })) });
  } else if (isHome()) {
    ld.push({ "@context": "https://schema.org", "@type": "WebSite", name: "FruitHound", url: SITE, description: HOME_DESC });
  }
  setAttr('link[rel="canonical"]', "href", url); setAttr('meta[name="description"]', "content", desc);
  setAttr('meta[property="og:url"]', "content", url); setAttr('meta[property="og:title"]', "content", document.title); setAttr('meta[property="og:description"]', "content", desc);
  let el = document.getElementById("ld");
  if (!ld.length) { el?.remove(); return; }
  if (!el) { el = document.createElement("script"); el.type = "application/ld+json"; el.id = "ld"; document.head.appendChild(el); }
  el.textContent = JSON.stringify(ld.length === 1 ? ld[0] : ld).replace(/</g, "\\u003c");
}
// outbound clicks to nurseries, counted in Google Analytics as outbound_click
const trackOut = e => {
  const a = e.target.closest?.("a[data-out]"); if (!a) return;
  try { gtag("event", "outbound_click", { nursery: a.dataset.out || "", variety: a.dataset.ov || S.vkey || "", price: a.dataset.op ? +a.dataset.op : undefined, paid_link: a.rel.includes("sponsored") ? "yes" : "no", link_url: a.href, page_type: S.view, transport_type: "beacon" }); } catch {}
};
document.addEventListener("click", trackOut, true);
document.addEventListener("auxclick", trackOut, true);

function render() { renderView(); try { setSEO(); } catch {} }
function renderView() {
  tipHide();
  const sig = [S.view, S.fruit, S.q, [...S.need], [...S.f], [...S.forms], S.sort, S.phf, S.phs, S.sf, S.ss, S.crop, S.vsold, S.vnamed].join("|");
  if (sig !== S.limSig) { S.lims = {}; S.limSig = sig; if (!S.keepSold) S.soldKey = null; }
  S.keepSold = false;
  navState(); updateTray();
  const app = $("#app"), host = $("#seedsHost");
  host.hidden = S.view !== "seeds"; app.hidden = S.view === "seeds";
  document.title = ({ wagon: "Wagon · ", prices: "Price tracker · ", sales: "Sales · ", seeds: "Seeds · ", about: "How it works · " }[S.view] || "") + "FruitHound";
  if (S.view === "seeds") { seedsView(); return; }
  if (S.view === "variety") { const v = D.byKey[S.vkey]; document.title = (v ? `${v.name} ${v.F.name.toLowerCase()} · ` : "") + "FruitHound"; app.innerHTML = profileView(); return; }
  if (S.view === "compare") { document.title = "Compare · FruitHound"; app.innerHTML = compareView(); return; }
  if (S.view === "wagon") { app.innerHTML = wagonView(); return; }
  if (S.view === "prices") { app.innerHTML = pricesView(); drawCharts(); return; }
  if (S.view === "sales") { app.innerHTML = salesView(); return; }
  if (S.view === "about") { app.innerHTML = aboutView(); return; }
  if (S.view === "updates") { document.title = "Catalog updates · FruitHound"; app.innerHTML = updatesView(); return; }
  if (isHome()) { document.title = HOME_TITLE; app.innerHTML = homeView(); buildTicker(); }
  else app.innerHTML = fruitView();
  const s = $("#sort"); if (s) s.value = SORT_LABEL[S.sort] ? S.sort : "deal";
}
// a sold-out variety picked from search or a link: open the sold-out section and scroll to it
function revealSold(v) {
  S.crop = ""; S.vsold = "all"; S.vnamed = "all";
  S.q = ""; $("#q").value = ""; S.f.clear(); S.forms.clear(); store.set("rfd.filters", []); store.set("rfd.forms", []);
  S.view = "board"; S.fruit = v.fruit; S.open = null; S.soldOpen = true; S.soldKey = v.key; S.keepSold = true;
  try { history.replaceState(null, "", PATH(S.fruit)); } catch {}
  renderTabs(); render();
  const el = document.getElementById(v.key);
  el?.scrollIntoView({ block: "center" });
  el?.animate?.([{ outline: "3px solid var(--deal)" }, { outline: "3px solid transparent" }], { duration: 1600 });
}
document.addEventListener("click", e => {
  const m = e.target.closest?.("[data-more]");
  if (m) { const id = m.dataset.more, size = +m.dataset.size || 20; S.lims[id] = (S.lims[id] || size) + size; const y = scrollY; render(); scrollTo({ top: y }); return; }
  if (e.target.closest?.("[data-ftoggle]")) { S.filtersOpen = !S.filtersOpen; render(); return; }
  const vegb = e.target.closest?.("[data-veg]");
  if (vegb) { if (vegb.dataset.veg === "sold") S.vsold = vegb.dataset.v; else S.vnamed = vegb.dataset.v; render(); return; }
  if (e.target.closest?.("[data-clearf]")) { S.crop = ""; S.vsold = "all"; S.vnamed = "all"; S.f.clear(); S.forms.clear(); S.q = ""; $("#q").value = ""; store.set("rfd.filters", []); store.set("rfd.forms", []); render(); return; }
  if (e.target.closest?.("[data-introx]")) { S.intro = false; store.set("rfd.intro", false); render(); return; }
  const ao = e.target.closest?.("[data-alloffers]");
  if (ao) { S.allOffers = ao.dataset.alloffers; render(); return; }
});
document.addEventListener("click", e => { const sm = e.target.closest?.("#soldout > summary"); if (sm) S.soldOpen = !sm.parentElement.open; });
window.addEventListener("hashchange", routeFromHash);


function renderTabs() {
  const ti = $("#tabs"); if (!ti) return;
  const cs = $("#catsel"), cl = $(".catpick > span");
  if (S.view === "board" && vegOn()) {
    const vs = D.all.filter(v => v.fruit === S.fruit), crops = {};
    for (const v of vs) { const c = crops[v.crop] ||= { name: v.crop_name, n: 0 }; if (v.inStock) c.n++; }
    const ct = [["", "All perennial veg", vs.filter(v => v.inStock).length], ...Object.entries(crops).sort((a, b) => b[1].n - a[1].n || a[1].name.localeCompare(b[1].name)).map(([id, c]) => [id, c.name, c.n])];
    if (cl) cl.textContent = "Crop";
    if (cs) cs.innerHTML = ct.map(([id, l, n]) => `<option value="crop:${esc(id)}" ${id === S.crop ? "selected" : ""}>${esc(l)} (${n} in stock)</option>`).join("");
    ti.setAttribute("aria-label", "Crops");
    ti.innerHTML = ct.map(([id, l, n]) => `<button class="tab" role="tab" aria-selected="${id === S.crop}" data-crop="${esc(id)}">${esc(l)}<small>${n}</small></button>`).join("");
    navState();
    const sel = ti.querySelector('[aria-selected="true"]');
    if (sel && ti.scrollWidth > ti.clientWidth) ti.scrollLeft = Math.max(0, sel.offsetLeft - 40);
    return;
  }
  if (cl) cl.textContent = "Category"; ti.setAttribute("aria-label", "Categories");
  const tabs = [{ id: "all", plural: S.view === "board" ? "All fruit" : "All plants" }, ...D.fruits.filter(f => D.meta[f.id] && (S.view !== "board" || !isVegF(f)))];
  if (cs) cs.innerHTML = tabs.map(f => `<option value="${f.id}" ${f.id === S.fruit ? "selected" : ""}>${esc(f.plural)} (${D.all.filter(v => (f.id === "all" || v.fruit === f.id) && v.inStock).length} in stock)</option>`).join("");
  ti.innerHTML = tabs.map(f => `<button class="tab" role="tab" aria-selected="${f.id === S.fruit}" data-fruit="${f.id}">${esc(f.plural)}<small>${D.all.filter(v => (f.id === "all" || v.fruit === f.id) && v.inStock).length}</small></button>`).join("");
  navState();
  const sel = ti.querySelector('[aria-selected="true"]');
  if (sel && ti.scrollWidth > ti.clientWidth) ti.scrollLeft = Math.max(0, sel.offsetLeft - 40);
  const edge = () => ti.classList.toggle("at-end", ti.scrollLeft + ti.clientWidth >= ti.scrollWidth - 4);
  edge(); if (!ti.dataset.edge) { ti.dataset.edge = 1; ti.addEventListener("scroll", edge, { passive: true }); }
}

function setFruit(id, push = true) {
  S.fruit = id; S.open = null; S.view = S.view === "prices" || S.view === "sales" ? S.view : "board";
  renderTabs(); render(); updateWagonBtn();
  if (push) window.scrollTo({ top: 0 });
  if (push && S.view === "board") try { history.replaceState(null, "", BOARD_URL(id)); } catch {}
}

function toggle(key, force) {
  const v = D.byKey[key];
  if (force && v && S.fruit !== v.fruit) { S.fruit = v.fruit; try { history.replaceState(null, "", PATH(S.fruit)); } catch {} renderTabs(); }
  S.open = force ? key : (S.open === key ? null : key);
  render();
  if (S.open && !force) requestAnimationFrame(() => document.getElementById(S.open)?.scrollIntoView({ block: "nearest" }));
  if (S.open && force) requestAnimationFrame(() => document.getElementById(S.open)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
}

document.addEventListener("click", e => {
  if (e.target.closest("[data-zipreset]")) { store.set("rfd.zip", null); location.reload(); return; }
  const hs = e.target.closest("[data-hist]");
  if (hs) { e.preventDefault(); e.stopPropagation(); const v = D.byKey[hs.dataset.hist]; S.phOpen = hs.dataset.hist; S.phf = "all"; S.q = ""; $("#q").value = ""; if (v && S.fruit !== "all") S.fruit = v.fruit; setView("prices"); requestAnimationFrame(() => document.getElementById("ph-" + hs.dataset.hist)?.scrollIntoView({ block: "start" })); return; }
  const pf = e.target.closest("[data-phf]");
  if (pf) { S.phf = S.phf === pf.dataset.phf && pf.classList.contains("tile") ? "all" : pf.dataset.phf; store.set("rfd.phf", S.phf); render(); return; }
  const pt = e.target.closest("[data-phtoggle]");
  if (pt && !e.target.closest("a")) { const k = pt.dataset.phtoggle; S.phOpen = S.phOpen === k ? null : k; render(); if (S.phOpen) requestAnimationFrame(() => document.getElementById("ph-" + k)?.scrollIntoView({ block: "nearest" })); return; }
  const sfb = e.target.closest("[data-sf]");
  if (sfb) { S.sf = S.sf === sfb.dataset.sf && sfb.classList.contains("tile") ? "all" : sfb.dataset.sf; store.set("rfd.sf", S.sf); render(); return; }
  const go = e.target.closest("[data-go]");
  if (go) { e.preventDefault(); closeMore(); if (S.q) { S.q = ""; $("#q").value = ""; } if (go.dataset.go === "home") { S.need.clear(); S.fruit = "all"; S.q = ""; $("#q").value = ""; S.open = null; setView("board"); } else setView(go.dataset.go); return; }
  const wg = e.target.closest("[data-wagon]");
  if (wg) { e.stopPropagation(); e.preventDefault(); wagonToggle(wg.dataset.wagon); render(); return; }
  const pl = e.target.closest("[data-plan]");
  if (pl && !pl.disabled) { S.plan = pl.dataset.plan; store.set("rfd.wagon.plan", S.plan); render(); return; }
  const qb = e.target.closest("[data-qty]");
  if (qb) { const it = W.items.find(i => i.key === qb.dataset.qty); if (it) { it.qty = clamp((it.qty || 1) + Number(qb.dataset.d), 1, 99); saveWagon(); render(); } return; }
  const rm = e.target.closest("[data-rm]");
  if (rm) { W.items = W.items.filter(i => i.key !== rm.dataset.rm); saveWagon(); render(); return; }
  const cp = e.target.closest("[data-copy]");
  if (cp) { copyText(cp.dataset.copy, cp, cp.parentElement.querySelector("b")); return; }
  const cl = e.target.closest("[data-copylist]");
  if (cl) { const ta = $("#wlist"); copyText(ta.value, cl, ta); return; }
  const ctab = e.target.closest("[data-crop]");
  if (ctab) { S.crop = ctab.dataset.crop; renderTabs(); render(); return; }
  const vc = e.target.closest("[data-vegcrop]");
  if (vc) { if (vc.tagName === "A") { if (newTabClick(e)) return; e.preventDefault(); } const [fid, crop] = vc.dataset.vegcrop.split(":"); setFruit(fid); S.crop = crop; renderTabs(); render(); return; }
  const tab = e.target.closest("[data-fruit]");
  if (tab && !tab.disabled) { if (tab.tagName === "A") { if (newTabClick(e)) return; e.preventDefault(); } setFruit(tab.dataset.fruit); return; }
  const star = e.target.closest("[data-star]");
  if (star) { e.stopPropagation(); const k = star.dataset.star; S.starred.has(k) ? S.starred.delete(k) : S.starred.add(k); store.set("rfd.starred2", [...S.starred]); render(); return; }
  const op = e.target.closest("[data-open]");
  if (op) { if (op.tagName === "A" && newTabClick(e)) return; e.preventDefault(); openProfile(op.dataset.open); return; }
  const tg = e.target.closest("[data-toggle]");
  if (tg) { toggle(tg.dataset.toggle); return; }
  const fchip = e.target.closest("[data-form]");
  if (fchip) { const k = fchip.dataset.form; S.forms.has(k) ? S.forms.delete(k) : S.forms.add(k); store.set("rfd.forms", [...S.forms]); render(); return; }
  const chip = e.target.closest("[data-f]");
  if (chip) { const k = chip.dataset.f; S.f.has(k) ? S.f.delete(k) : S.f.add(k); store.set("rfd.filters", [...S.f]); render(); return; }
});
document.addEventListener("keydown", e => {
  if (e.target.closest?.("button,select,input,a")) return;
  const dc = e.target.closest?.('.deal[data-open]');
  if (dc && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); dc.click(); return; }
  if (e.target.closest?.(".brand") && e.key === "Enter") { e.target.closest(".brand").click(); return; }
  const pt = e.target.closest?.("[data-phtoggle]"); if (pt && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pt.click(); return; }
  const tg = e.target.closest?.("[data-toggle]"); if (tg && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(tg.dataset.toggle); } });
document.addEventListener("change", e => {
  if (e.target.dataset?.lock) { const it = W.items.find(i => i.key === e.target.dataset.lock); if (it) { it.lock = e.target.value || null; saveWagon(); render(); } return; }
  if (e.target.id === "wpickup") { S.pickup = e.target.checked; store.set("rfd.wagon.pickup", S.pickup); render(); return; }
  if (e.target.id === "sssort") { S.ss = e.target.value; store.set("rfd.ss", S.ss); render(); return; }
  if (e.target.id === "phsort") { S.phs = e.target.value; store.set("rfd.phs", S.phs); render(); return; }
  if (e.target.id === "catsel") { if (e.target.value.startsWith("crop:")) { S.crop = e.target.value.slice(5); renderTabs(); render(); return; } setFruit(e.target.value); return; }
  if (e.target.id === "cropsel") { S.crop = e.target.value; renderTabs(); render(); return; }
  if (e.target.id === "sort") { S.sort = e.target.value; store.set("rfd.sort", S.sort); render(); } });
let qt; $("#q").addEventListener("input", e => { clearTimeout(qt); qt = setTimeout(() => { S.q = e.target.value; if (S.q.trim()) S.need.clear(); if (S.q.trim() && S.fruit !== "all") { S.fruit = "all"; S.open = null; renderTabs(); } if (S.view !== "board" && S.view !== "prices" && (S.view !== "sales" || S.q.trim())) { S.view = "board"; try { history.replaceState(null, "", BOARD_URL(S.fruit)); } catch {} renderTabs(); updateWagonBtn(); updateGardenBtn(); } render(); }, 120); });

// deep links: #raspberry  ·  #raspberry.jewel  ·  #ksu-benson (older links, any fruit)
function readHash() {
  const h = routeKey();
  if (!h) return;
  if (["wagon", "prices", "sales", "about", "compare"].includes(h)) { S.view = h; return; }
  if (D.meta[h]) { S.fruit = h; return; }
  const key = D.byKey[h] ? h : D.all.find(v => v.id === h)?.key;
  if (key) { S.view = "variety"; S.vkey = key; S.fruit = D.byKey[key].fruit; }
}

async function load() {
  try {
    const get = p => fetch(DATA_BASE + p.replace(/^data\//, ""), { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error(p + " " + r.status); return r.json(); });
    const reg = await get("fruits.json");
    D.fruits = reg.fruits;
    for (const [id, x] of Object.entries(INLINE_FRUITS)) if (!D.fruits.some(f => f.id === id)) D.fruits.push(x.registry); const want = ZIP_MEM || store.get("rfd.zip", null) || HOME_ZIP;
    if (!validZip(want || "")) { D.shipTo = ""; zipGate(); return; }
    D.shipTo = want; D.shipRegion = regionOfZip(D.shipTo); D.shipState = stateOf(D.shipRegion);
    $("#zip").textContent = D.shipTo; $("#zipBtn").title = `Prices include shipping to ${D.shipTo} (${D.shipState}). Click to change.`;
    STATUS.no_ship = `Doesn't ship to ${D.shipState}`;
    if (D.shipTo !== HOME_ZIP) { try { const sj = await get("shipping.json"); for (const rec of Object.values(sj.nurseries || {})) for (const id of rec.board_ids || []) D.ship[id] = rec; } catch {} }
    try { D.timing = (await get("ship_timing.json")).nurseries || {}; } catch { D.timing = {}; }
    try { const af = await get("affiliates.json"); for (const [id, a] of Object.entries(af.nurseries || {})) if (a && (a.template || a.params) && a.active !== false) { AFF.n[id] = a; for (const d of a.domains || []) AFF.host[String(d).replace(/^www\./, "").toLowerCase()] = a; } } catch {}
    const live = D.fruits.filter(f => f.status === "live" && f.data);
    // one fruit's file failing to load hides only that fruit
    const files = await Promise.all(live.map(f => (f.inline ? Promise.resolve(INLINE_FRUITS[f.id].data) : get(f.data)).then(fd => [f, fd]).catch(() => [f, null])));
    for (const [f, fd] of files) if (fd) { localize(f, fd); D.all.push(...prepare(f, fd)); }
    D.byKey = Object.fromEntries(D.all.map(v => [v.key, v]));
    for (const v of D.all) { try { v.tr = traitsOf(v); } catch { v.tr = { k: new Set(), w: new Set() }; } }
    for (const v of D.all) { try { v.ph = priceHist(v); } catch { v.ph = null; } }
    buildGroups();
    OWNED = ownedSet();
    buildSearchIndex(); if (!$("#qghost")) initSearchUI();
    if (!D.all.length) throw new Error("no fruit data");
    const loaded = live.filter(f => D.meta[f.id]);
    if (loaded.length === 1) S.fruit = loaded[0].id;
    readHash();
    renderTabs(); render(); updateWagonBtn(); updateGardenBtn(); salesCount(); if (!initZipUI.done) { initZipUI(); initZipUI.done = true; }
    if (S.open) document.getElementById(S.open)?.scrollIntoView({ block: "start" });
    else if (S.soldKey) document.getElementById(S.soldKey)?.scrollIntoView({ block: "center" });
  } catch (err) {
    $("#app").innerHTML = `<div class="loading">The price data didn't load (${esc(err.message)}). Reload the page to try again.</div>`;
  }
}
document.addEventListener("toggle", e => {
  if (e.target.id !== "nightly") return;
  S.statusOpen = e.target.open; store.set("rfd.statusOpen", S.statusOpen);
  const l = e.target.querySelector(".more-lbl"); if (l) l.textContent = S.statusOpen ? "Hide" : "Details";
}, true);
document.addEventListener("submit", e => {
  const f = e.target.closest?.("[data-alertform]"); if (!f) return;
  e.preventDefault();
  const k = f.dataset.alertform, val = parseFloat(f.elements.t.value);
  if (val > 0) { S.targets = { ...S.targets, [k]: Math.round(val * 100) / 100 }; if (!S.starred.has(k)) { S.starred.add(k); store.set("rfd.starred2", [...S.starred]); } }
  else { const t = { ...S.targets }; delete t[k]; S.targets = t; }
  store.set("rfd.targets", S.targets); render();
});
document.addEventListener("click", e => {
  const c = e.target.closest?.("[data-alertclear]"); if (!c) return;
  const t = { ...S.targets }; delete t[c.dataset.alertclear]; S.targets = t; store.set("rfd.targets", S.targets); render();
});
Promise.resolve(load()).finally(() => syncInit());
})();

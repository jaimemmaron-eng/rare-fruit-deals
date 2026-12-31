// Builds static copies of the app's pages so search engines and AI answer tools can read them without running JavaScript:
//   index.html                      homepage content filled in between <!--fh:pre--> markers, plus the fruit guide links
//   plants/<fruit>/index.html       one page per fruit (category)
//   plants/<fruit>/<variety>/index.html   one page per named variety
//   assets/app.css, assets/app.js   the app's styles and script, shared by the /plants/ pages
//   sitemap.xml, robots.txt, llms.txt
// It runs the real app (index.html) in jsdom with the files in data/, so the pages match what visitors see.
// Run after any change to index.html or data/:  npm --prefix tools ci && node tools/prerender.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://fruithound.com";
const rd = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const wr = (p, s) => { const f = path.join(ROOT, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const escA = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const escX = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---- template: index.html with the generated parts reset
const LOADING = '<div class="loading">Loading prices…</div>';
const reset = s => s
  .replace(/<!--fh:pre-->[\s\S]*?<!--\/fh:pre-->/, `<!--fh:pre-->${LOADING}<!--/fh:pre-->`)
  .replace(/<!--fh:guides-->[\s\S]*?<!--\/fh:guides-->/, "<!--fh:guides--><!--/fh:guides-->")
  .replace(/<script type="application\/ld\+json" id="ld">[\s\S]*?<\/script>/, "");
const src = rd("index.html");
if (!src.includes("<!--fh:pre-->") || !src.includes("<!--fh:guides-->")) throw new Error("index.html is missing the fh:pre or fh:guides markers");
const tpl = reset(src);

// ---- data: which fruits and varieties exist
const reg = JSON.parse(rd("data/fruits.json"));
const fruits = reg.fruits.filter(f => f.status === "live" && f.data);
const files = Object.fromEntries(fruits.map(f => [f.id, JSON.parse(rd(f.data))]));
const dayOf = id => (files[id].last_run?.date || files[id].updated || reg.updated || "").slice(0, 10);

// ---- run the app
const vc = new VirtualConsole();
vc.on("jsdomError", e => { if (!/Not implemented|Could not parse CSS/.test(e.message)) console.error("page error:", e.message); });
const dom = new JSDOM(tpl, {
  url: SITE + "/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.fetch = async (u) => {
      const p = new URL(u, SITE + "/").pathname.replace(/^\/+/, "");
      const f = path.join(ROOT, p);
      if (!p.startsWith("data/") || !fs.existsSync(f)) return { ok: false, status: 404, json: async () => { throw new Error("404"); }, text: async () => "" };
      const t = fs.readFileSync(f, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(t), text: async () => t };
    };
    w.matchMedia = q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
    w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    w.scrollTo = () => {};
    w.Element.prototype.scrollIntoView = () => {};
    w.Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve() });
    w.HTMLCanvasElement.prototype.getContext = () => null;
  },
});
const w = dom.window, doc = w.document;
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (let i = 0; i < 300 && doc.querySelector("#app .loading"); i++) await sleep(100);
if (doc.querySelector("#app .loading")) throw new Error("the app did not finish loading");

// ---- capture one route
const HASH_VIEWS = ["sales", "about", "prices", "wagon", "compare", "updates", "seeds"];
const fixLinks = h => h
  .replace(/href="plants\//g, 'href="/plants/')
  .replace(/href="privacy\//g, 'href="/privacy/')
  .replace(/href="about\//g, 'href="/about/')
  .replace(/href="#"/g, 'href="/"')
  .replace(new RegExp(`href="#(${HASH_VIEWS.join("|")})"`, "g"), 'href="/#$1"');
function capture(urlPath) {
  w.history.pushState(null, "", urlPath);
  w.dispatchEvent(new w.PopStateEvent("popstate"));
  return {
    title: doc.title,
    desc: doc.querySelector('meta[name="description"]')?.getAttribute("content") || "",
    canon: doc.querySelector('link[rel="canonical"]')?.getAttribute("href") || SITE + "/",
    ld: doc.getElementById("ld")?.textContent || "",
    main: fixLinks(doc.getElementById("app").innerHTML),
    h1: doc.querySelector("#app h1")?.textContent?.trim() || "",
  };
}

// ---- shared assets for the /plants/ pages (styles and the app script, taken from index.html)
const styleRe = /<style>\n([\s\S]*?)<\/style>/;          // the main stylesheet (the one that starts on its own line)
const scriptRe = /<script>\n(\(\(\) => \{[\s\S]*?)<\/script>/; // the app script
const css = tpl.match(styleRe)?.[1], js = tpl.match(scriptRe)?.[1];
if (!css || !js) throw new Error("could not find the main stylesheet or app script in index.html");
const hash = s => crypto.createHash("sha1").update(s).digest("hex").slice(0, 10);
wr("assets/app.css", css); wr("assets/app.js", js);
const shell = tpl
  .replace(styleRe, () => `<link rel="stylesheet" href="assets/app.css?v=${hash(css)}">`)
  .replace(scriptRe, () => `<script src="assets/app.js?v=${hash(js)}"></script>`);

// ---- guide links (plain links every crawler can follow)
const gl = fs => fs.map(f => `<a href="/plants/${f.id}/">${escX(f.plural)}</a>`).join("");
const vegF = fruits.filter(f => f.group_by === "crop"), fruitF = fruits.filter(f => f.group_by !== "crop");
const guides = `<nav class="guides" aria-label="Fruit guides"><b>Fruit guides</b>${gl(fruitF)}</nav>` + (vegF.length ? `<nav class="guides" aria-label="Vegetable guides"><b>Vegetable guides</b>${gl(vegF)}</nav>` : "");

function pageHTML(base, c) {
  let h = base
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escX(c.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escA(c.desc)}">`)
    .replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${escA(c.canon)}">`)
    .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escA(c.title)}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escA(c.desc)}">`)
    .replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${escA(c.canon)}">`)
    .replace(/<!--fh:pre-->[\s\S]*?<!--\/fh:pre-->/, () => `<!--fh:pre-->${c.main}<!--/fh:pre-->`)
    .replace("<!--fh:guides--><!--/fh:guides-->", () => `<!--fh:guides-->${guides}<!--/fh:guides-->`);
  if (c.ld) h = h.replace("</head>", () => `<script type="application/ld+json" id="ld">${c.ld}</script></head>`);
  return h;
}

// ---- build
const t0 = Date.now(), urls = [];
fs.rmSync(path.join(ROOT, "plants"), { recursive: true, force: true });
const home = capture("/");
wr("index.html", pageHTML(tpl, home));
urls.push([SITE + "/", fruits.map(f => dayOf(f.id)).sort().pop()]);
const summary = [];
let nPages = 0, bytes = 0;
for (const f of fruits) {
  const c = capture(`/plants/${f.id}/`);
  if (!c.canon.endsWith(`/plants/${f.id}/`)) throw new Error(`fruit page ${f.id} did not render (canonical ${c.canon})`);
  const html = pageHTML(shell, c); wr(`plants/${f.id}/index.html`, html); nPages++; bytes += html.length;
  urls.push([`${SITE}/plants/${f.id}/`, dayOf(f.id)]);
  const vs = files[f.id].varieties || [], inStock = new Set((files[f.id].listings || []).filter(l => l.status === "in_stock").map(l => l.variety));
  summary.push({ f, n: vs.length, live: vs.filter(v => inStock.has(v.id)).length, desc: c.desc });
  for (const v of vs) {
    const cv = capture(`/plants/${f.id}/${v.id}/`);
    if (!cv.canon.endsWith(`/plants/${f.id}/${v.id}/`)) { console.error(`skipped ${f.id}/${v.id}: did not render`); continue; }
    const vh = pageHTML(shell, cv); wr(`plants/${f.id}/${v.id}/index.html`, vh); nPages++; bytes += vh.length;
    urls.push([`${SITE}/plants/${f.id}/${v.id}/`, dayOf(f.id)]);
  }
}

wr("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(([u, d]) => `  <url><loc>${escX(u)}</loc>${d ? `<lastmod>${d}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`);
wr("robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
wr("llms.txt", `# FruitHound

> FruitHound compares prices for rare named fruit plants and perennial vegetables across ${new Set(Object.values(files).flatMap(d => (d.nurseries || []).map(n => n.id))).size}+ US nurseries. Every price includes estimated or published shipping (to ZIP ${reg.ship_to || "08801"} on these pages), prices and stock are re-checked every few days, and each variety page lists every seller cheapest first, with growing details and price history.

Some links to nurseries may be paid (affiliate) links; they never change prices or the order sellers are shown in.

## Fruit guides

${summary.filter(s => s.f.group_by !== "crop").map(s => `- [${s.f.plural}](${SITE}/plants/${s.f.id}/): ${s.n} named varieties tracked, ${s.live} in stock as of ${dayOf(s.f.id)}`).join("\n")}
${summary.some(s => s.f.group_by === "crop") ? "\n## Vegetable guides\n\n" + summary.filter(s => s.f.group_by === "crop").map(s => `- [${s.f.plural}](${SITE}/plants/${s.f.id}/): ${s.n} varieties tracked, ${s.live} in stock as of ${dayOf(s.f.id)}`).join("\n") : ""}

## More

- [Homepage](${SITE}/): deals, price drops and the latest catalog updates
- [Sitemap](${SITE}/sitemap.xml): every fruit and variety page
`);
console.log(`built ${nPages} pages (${(bytes / 1e6).toFixed(1)} MB) + home, sitemap (${urls.length} URLs), robots.txt, llms.txt in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
w.close();
process.exit(0);

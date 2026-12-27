# FruitHound

Price comparison for rare named fruit plants and perennial vegetables: every seller, with the delivered price.

- `index.html` is the whole site (styles and script inline).
- `data/` holds one JSON file per category plus shipping rules. `data/fruits.json` is the category list.
- `seeds/seeds.js` is the free seed request page, loaded on demand.
- `tools/` holds the scripts the scheduled price checks use to validate and apply changes. Never edit data files by hand.
- `tools/prerender.mjs` builds a static page for every fruit (`/plants/<fruit>/`) and variety (`/plants/<fruit>/<variety>/`), fills in the homepage content, and writes `sitemap.xml`, `robots.txt`, `llms.txt` and `assets/`, so search engines and AI answer tools can read the site without running JavaScript. A GitHub Action (`.github/workflows/prerender.yml`) runs it after every push to `main` that changes `index.html` or `data/`. To run it yourself: `npm --prefix tools ci && node tools/prerender.mjs`. Don't edit `plants/`, `assets/` or the content between the `fh:pre` and `fh:guides` markers in `index.html` by hand: the build overwrites them.
- `data/affiliates.json` holds referral link formats by nursery id. A nursery listed there gets its links rewritten, marked as paid links (`rel="sponsored"` plus a visible note), and a disclosure in the footer. Seller order and prices never use it.
- Outbound clicks to nurseries are sent to Google Analytics as the `outbound_click` event (nursery, variety, price, paid_link).

The site is static and is served by GitHub Pages from the `main` branch.

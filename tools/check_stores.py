#!/usr/bin/env python3
"""Store price check: reads stock and prices straight from nursery shops that publish them as data.

    python3 tools/check_stores.py DATA_DIR batch.json [--report report.json] [--only-host HOST]

Covers listings whose page is on a Shopify shop (".../products/<handle>": reads <handle>.js) or a WooCommerce shop
(".../product/<slug>/": reads the shop's public Store API). Every listing it reads gets a listing update, so its
"last_checked" date moves to today; only status, price and sale price ever change. It writes batch.json in the
apply-batch format, so tools/apply_changes.py still validates everything and holds big price moves and mass
sell-outs for review. Listings it can't read are left alone (never marked sold out because a page failed).
Other shops (category pages, custom carts) stay with the twice-weekly check.

Stdlib only. Runs on GitHub Actions (.github/workflows/price-check.yml).
"""
import json, os, re, sys, time, threading, datetime
import urllib.request, urllib.error
from urllib.parse import urlparse, quote
from concurrent.futures import ThreadPoolExecutor

UA = "FruitHoundPriceCheck/1.0 (+https://fruithound.com/about/)"
CHECKABLE = {"in_stock", "sold_out", "unconfirmed", "season_closed"}
DELAY = 0.6            # seconds between requests to the same shop
TIMEOUT = 25

def ny_today():
    try:
        from zoneinfo import ZoneInfo
        return datetime.datetime.now(ZoneInfo("America/New_York")).date().isoformat()
    except Exception:
        return (datetime.datetime.utcnow() - datetime.timedelta(hours=5)).date().isoformat()

def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        if r.status != 200: raise RuntimeError(f"HTTP {r.status}")
        ct = r.headers.get("Content-Type", "")
        body = r.read(3_000_000)
    if "json" not in ct and "javascript" not in ct and not body.lstrip().startswith((b"{", b"[")):
        raise RuntimeError("not JSON")
    return json.loads(body)

def kind_of(url):
    """('shopify', host, handle) | ('woo', host, slug) | None"""
    u = urlparse(url or ""); host = u.netloc.lower(); parts = [p for p in u.path.split("/") if p]
    if not host: return None
    if "products" in parts:
        i = parts.index("products")
        if i + 1 < len(parts): return ("shopify", host, re.sub(r"\.(js|json)$", "", parts[i + 1]))
    if "product" in parts:
        i = parts.index("product")
        if i + 1 < len(parts): return ("woo", host, parts[i + 1])
    return None

def read_shopify(host, handle):
    j = get_json(f"https://{host}/products/{quote(handle)}.js")
    vs = [v for v in j.get("variants") or [] if isinstance(v, dict)]
    if not vs: raise RuntimeError("no variants")
    out = [dict(price=(v.get("price") or 0) / 100, was=((v.get("compare_at_price") or 0) / 100) or None, ok=bool(v.get("available"))) for v in vs]
    return dict(available=any(v["ok"] for v in out) or (bool(j.get("available")) and not any("available" in v for v in vs)), variants=out)

def read_woo(host, slug):
    j = get_json(f"https://{host}/wp-json/wc/store/v1/products?slug={quote(slug)}")
    if not isinstance(j, list) or not j: raise RuntimeError("not found")
    p = j[0]; pr = p.get("prices") or {}; unit = 10 ** int(pr.get("currency_minor_unit", 2) or 0)
    f = lambda x: (int(x) / unit) if str(x or "").strip().isdigit() else None
    rng = pr.get("price_range") or {}
    lo, hi = f(rng.get("min_amount")), f(rng.get("max_amount"))
    price, reg = f(pr.get("price")), f(pr.get("regular_price"))
    vs = [dict(price=lo, was=None, ok=True), dict(price=hi, was=None, ok=True)] if lo is not None else [dict(price=price, was=reg if reg and price and reg > price else None, ok=True)]
    vs = [v for v in vs if v["price"]]
    if not vs: raise RuntimeError("no price")
    avail = bool(p.get("is_in_stock")) and p.get("is_purchasable", True) is not False
    return dict(available=avail, variants=vs, range=lo is not None)

def decide(l, info):
    """the listing update for one listing, given what its shop says"""
    u = {"id": l["id"]}
    cur, st = l.get("price"), l.get("status")
    avail = info["available"]
    new_st = "in_stock" if avail else ("season_closed" if st == "season_closed" else "sold_out")
    if new_st != st: u["status"] = new_st
    if avail:
        pool = [v for v in info["variants"] if v["ok"]] or info["variants"]
        prices = sorted(v["price"] for v in pool)
        if info.get("range"):
            keep = isinstance(cur, (int, float)) and prices[0] - 0.005 <= cur <= prices[-1] + 0.005
            chosen = dict(price=cur if keep else prices[0], was=None)
        else:
            match = [v for v in pool if isinstance(cur, (int, float)) and abs(v["price"] - cur) < 0.005]
            chosen = match[0] if match and not l.get("price_from") else min(pool, key=lambda v: v["price"])
        np_ = round(chosen["price"], 2)
        if np_ != cur: u["price"] = np_
        was = chosen.get("was") if chosen.get("was") and chosen["was"] > np_ else None
        if was is not None and was != l.get("was_price"): u["was_price"] = round(was, 2)
        if was is None and l.get("was_price") is not None: u["was_price"] = None
    return u

def main(dd, out, report_path=None, only_host=None):
    files = {}
    for f in sorted(os.listdir(dd)):
        if not f.endswith(".json"): continue
        d = json.load(open(os.path.join(dd, f)))
        if isinstance(d, dict) and d.get("fruit") and "listings" in d: files[d["fruit"]] = d
    jobs = {}   # (kind, host, key) -> [(fruit, listing)]
    for fruit, d in files.items():
        for l in d["listings"]:
            if l.get("status") not in CHECKABLE: continue
            k = kind_of(l.get("url"))
            if not k or (only_host and k[1] != only_host): continue
            jobs.setdefault(k, []).append((fruit, l))
    by_host = {}
    for k in jobs: by_host.setdefault(k[1], []).append(k)
    results, lock = {}, threading.Lock()
    def run_host(host):
        bad = 0
        for i, k in enumerate(by_host[host]):
            if i: time.sleep(DELAY)
            if bad >= 5 and bad > i // 2: res = ("skip", "too many errors at this shop")
            else:
                try: res = ("ok", read_shopify(host, k[2]) if k[0] == "shopify" else read_woo(host, k[2]))
                except urllib.error.HTTPError as e: res = ("err", f"HTTP {e.code}"); bad += 1
                except Exception as e: res = ("err", str(e)[:80]); bad += 1
            with lock: results[k] = res
    with ThreadPoolExecutor(max_workers=8) as ex: list(ex.map(run_host, sorted(by_host)))
    batch = {"date": ny_today(), "fruits": {}}
    rep = {"date": batch["date"], "hosts": {}, "read": 0, "failed": 0, "changes": []}
    for k, items in jobs.items():
        status, info = results.get(k, ("err", "not run"))
        h = rep["hosts"].setdefault(k[1], {"kind": k[0], "read": 0, "failed": 0, "errors": {}})
        for fruit, l in items:
            if status != "ok":
                h["failed"] += 1; rep["failed"] += 1; h["errors"][info] = h["errors"].get(info, 0) + 1; continue
            u = decide(l, info); h["read"] += 1; rep["read"] += 1
            fb = batch["fruits"].setdefault(fruit, {"listing_updates": [], "summary": "", "history_line": ""})
            fb["listing_updates"].append(u)
            if len(u) > 1: rep["changes"].append({"fruit": fruit, "before": {x: l.get(x) for x in u if x != "id"}, **u})
    for h in rep["hosts"].values():
        h["errors"] = dict(sorted(h["errors"].items(), key=lambda x: -x[1])[:3])
    json.dump(batch, open(out, "w"), indent=1)
    if report_path: json.dump(rep, open(report_path, "w"), indent=1)
    print(f"store check {batch['date']}: {len(by_host)} shops, {rep['read']} listings read, {rep['failed']} not readable, {len(rep['changes'])} with a change")
    for host, h in sorted(rep["hosts"].items(), key=lambda x: -x[1]["failed"]):
        if h["failed"]: print(f"  not readable: {host} ({h['kind']}) {h['failed']} listings: {h['errors']}")

if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) < 2: sys.exit(__doc__)
    rp = a[a.index("--report") + 1] if "--report" in a else None
    oh = a[a.index("--only-host") + 1] if "--only-host" in a else None
    main(a[0], a[1], rp, oh)

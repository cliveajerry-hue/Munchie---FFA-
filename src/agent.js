/*
 * The tool loop: snapshot -> extract -> report.
 * This is the shape the Steel CTO described in the workshop.
 */

import fs from 'fs';
import path from 'path';
import { settlePage } from './page-settle.js';
import { structureDeals } from './structure.js';

const SHOTS_DIR = 'screenshots';

// ------------------------------------------------------------------
// TOOL 1: snapshot
// Loads the page and captures what it looks like right now.
// ------------------------------------------------------------------
export async function snapshot(page, target) {
  console.log(`  [snapshot] ${target.brand} -> ${target.url}`);

  await page.goto(target.url, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  await settlePage(page);

  if (!fs.existsSync(SHOTS_DIR)) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  }

  const safeName = target.brand.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const shotPath = path.join(SHOTS_DIR, `${safeName}.png`);
  await page.screenshot({ path: shotPath, fullPage: true });

  return { shotPath, loadedAt: new Date().toISOString() };
}

// ------------------------------------------------------------------
// TOOL 2: extract
// Pulls structured deal data out of the page.
// Uses your selectors if you gave any, otherwise falls back to a
// generic pass that looks for deal-like text blocks.
// ------------------------------------------------------------------
export async function extract(page, target) {
  console.log(`  [extract] parsing ${target.brand}...`);

  const deals = await page.evaluate((selectors) => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const results = [];

    // Path A: you supplied selectors, use them.
    if (selectors && selectors.dealContainer) {
      document.querySelectorAll(selectors.dealContainer).forEach((card) => {
        const titleEl = selectors.title ? card.querySelector(selectors.title) : null;
        const descEl = selectors.description
          ? card.querySelector(selectors.description)
          : null;

        const title = clean(titleEl ? titleEl.textContent : '');
        const description = clean(descEl ? descEl.textContent : '');

        if (title || description) {
          results.push({ title, description });
        }
      });
      return results;
    }

    // Path B: generic fallback. Look for short text blocks that read
    // like offers. Good enough to demo, easy to tighten later.
    const offerWords = /(free|off|deal|save|bogo|combo|\$\d|\d+%)/i;

    // Fast food deals pages bury real offers in legal fine print and
    // footer/nav junk. Skip lines that are clearly one of those instead
    // of an actual offer.
    const noiseWords =
      /(privacy policy|terms and conditions|accessibility|excluding taxes|excluding delivery|prices exclude|participating restaurants|registered trademark|see offer|app download|registration required|(cannot|may not) be combined|no cash value|subject to discontinuation)/i;

    // Nav bars and menu lists get swept in because they contain words
    // like "Deals" or "Menu" next to a dollar amount elsewhere on the
    // page. Real deals read as one offer; these read as a list of
    // page-section names strung together.
    const navLikeWords =
      /^(locations?|menus?|pickup menu|delivery menu|gift cards?|franchising|order now|choose a)\b/i;

    // FAQ questions and generic filler sentences use offer words too
    // ("How often will I receive new offers?") but are not deals.
    // A line ending in "?" or opening with these phrases is FAQ text,
    // not an offer.
    const questionOrFillerWords =
      /(\?$|^what is|^where can|^how often|^how do|^can i|^getting deals|^meet your|coupons are (not )?available|offers are refreshed|offers in the app)/i;

    // Normalizes text for duplicate comparison: lowercase, strip
    // trademark symbols and punctuation, collapse repeated whitespace.
    // "Free* Frings®" and "Free Frings" both become "free frings" so
    // they're recognized as the same underlying deal.
    const normalize = (s) =>
      s
        .toLowerCase()
        .replace(/[®™*]/g, '')
        .replace(/[^a-z0-9$%.\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const candidates = [];

    document.querySelectorAll('h1, h2, h3, h4, li, p, div, a').forEach((el) => {
      // Skip elements that contain other candidates, we want leaf-ish nodes.
      if (el.children.length > 3) return;

      const text = clean(el.textContent);
      if (noiseWords.test(text)) return;
      if (navLikeWords.test(text)) return;
      if (questionOrFillerWords.test(text)) return;
      if (text.length < 8 || text.length > 160) return;
      if (!offerWords.test(text)) return;

      candidates.push({ title: text, norm: normalize(text) });
    });

    // Collapse near-duplicates. The same deal often shows up as a short
    // version (a heading) and a longer version (heading + repeated in a
    // link or paragraph) because the page repeats itself in nested tags.
    // Group anything where one normalized string contains the other,
    // and keep only the shortest clean version from each group.
    const groups = [];

    candidates
      .sort((a, b) => a.norm.length - b.norm.length)
      .forEach((candidate) => {
        const match = groups.find(
          (g) =>
            g.norm === candidate.norm ||
            g.norm.includes(candidate.norm) ||
            candidate.norm.includes(g.norm)
        );

        if (!match) {
          groups.push({ norm: candidate.norm, title: candidate.title });
        }
        // If a match exists, the shorter version was already kept
        // since we sorted shortest-first, so nothing to update.
      });

    groups.forEach((g) => results.push({ title: g.title, description: '' }));

    return results.slice(0, 25);
  }, target.selectors || null);

  console.log(`  [extract] found ${deals.length} candidate deals`);
  return deals;
}

// ------------------------------------------------------------------
// TOOL 3: report
// Turns raw extraction into one clean record, and scores each deal
// so the dashboard can rank them.
// ------------------------------------------------------------------
export function report(target, snapshotResult, deals) {
  const scored = deals.map((deal) => {
    const text = `${deal.title} ${deal.description}`.toLowerCase();

    // Simple, explainable scoring. Judges like being able to follow this.
    let score = 0;
    if (/free/.test(text)) score += 3;
    if (/bogo|buy one/.test(text)) score += 3;
    if (/\d+%/.test(text)) score += 2;
    if (/\$\d/.test(text)) score += 2;
    if (/today|tonight|ends|limited|last chance/.test(text)) score += 2;

    return { ...deal, score };
  });

  // Drop generic UI labels that pass the word filter but aren't real
  // offers on their own: button text, section headers, bare category
  // names. A real deal names a food item, a price, or a percentage.
  const genericLabels = new Set([
    'claim offer',
    'everyday deals',
    'exclusive deals',
    'partnership deals',
    'late night deals',
    'online coupons',
    "mcdonald's deals & promotions",
    'golden deals are here',
  ]);

  const meaningful = scored.filter(
    (d) =>
      !genericLabels.has(d.title.trim().toLowerCase()) &&
      // A 0-score item only matched the loose offerWords filter (word
      // "deal", "off", etc appearing somewhere) with no real signal of
      // an actual offer (no "free", no price, no percent). These read
      // as marketing copy, not deals, so they're not worth showing.
      d.score > 0
  );

  meaningful.sort((a, b) => b.score - a.score);

  return {
    brand: target.brand,
    url: target.url,
    screenshot: snapshotResult.shotPath,
    scrapedAt: snapshotResult.loadedAt,
    dealCount: meaningful.length,
    deals: meaningful,
  };
}

// ------------------------------------------------------------------
// Runs all three tools against one target.
// ------------------------------------------------------------------
export async function runTarget(page, target, options = {}) {
  try {
    const snap = await snapshot(page, target);
    const deals = await extract(page, target);
    const reported = report(target, snap, deals);

    // TOOL 4: structure. Regex gave us clean, scored lines. Claude turns
    // them into records that compare across brands that format nothing
    // the same way. Pass { structure: false } to skip it.
    if (options.structure === false) return reported;

    const structured = await structureDeals(target.brand, reported.deals, options);
    return { ...reported, deals: structured, dealCount: structured.length };
  } catch (err) {
    console.error(`  [error] ${target.brand} failed: ${err.message}`);
    // One bad site must never kill the whole run.
    return {
      brand: target.brand,
      url: target.url,
      error: err.message,
      dealCount: 0,
      deals: [],
    };
  }
}

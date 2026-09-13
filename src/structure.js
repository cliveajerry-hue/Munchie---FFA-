/*
 * Turns raw extracted deal text into structured, comparable records.
 *
 * agent.js already filters page noise and scores each line with plain
 * regex rules. That score is fast, free, and explainable. This module
 * adds the layer regex cannot do: reading "McValue Small Meals are now
 * $5 each plus tax" and knowing that is a $5 burger combo, pickup only,
 * tagged for search.
 *
 * Both scores survive into the output. rawScore is the regex one,
 * value_score is the model's. Being able to show a judge exactly why a
 * deal ranked where it did is worth keeping.
 */

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-sonnet-4-6';

const SYSTEM = `You turn messy fast food promo text into JSON.
Return ONLY a JSON array. No markdown, no backticks, no preamble.

One object per real offer, in the same order you received them:
{
  "title": short name, under 6 words,
  "price": number or null,
  "category": one of "burgers","chicken","pizza","coffee","breakfast","sides","drinks","other",
  "tags": 2-4 lowercase search keywords a hungry person would actually type,
  "availability": "pickup" | "delivery" | "both" | "unknown",
  "expiry": "YYYY-MM-DD" or null,
  "value_score": integer 1-10, how good this deal really is
}

Drop anything that is not an offer: legal text, navigation, section
headers, app download prompts. Returning fewer objects than you were
given is correct when some lines are not deals.`;

/*
 * Takes the deals agent.js extracted for one brand and returns them
 * enriched. On any failure the originals come back untouched, so a
 * model outage degrades the output instead of emptying it.
 */
export async function structureDeals(brand, deals, options = {}) {
  if (!deals.length) return [];

  const apiKey = options.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.log('  [structure] No ANTHROPIC_API_KEY, keeping raw deals.');
    return deals;
  }

  const claude = new Anthropic({ apiKey });
  const lines = deals
    .map((d, i) => `${i + 1}. ${d.title}${d.description ? ' — ' + d.description : ''}`)
    .join('\n');

  try {
    console.log(`  [structure] sending ${deals.length} lines to Claude...`);

    const res = await claude.messages.create({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM,
      messages: [{ role: 'user', content: `Brand: ${brand}\n\n${lines}` }],
    });

    const raw = res.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');

    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    if (!Array.isArray(parsed)) throw new Error('Model did not return an array');

    console.log(`  [structure] got ${parsed.length} structured deals`);

    return parsed.map((s, i) => ({
      title: s.title || deals[i]?.title || 'Untitled offer',
      description: deals[i]?.description || '',
      rawScore: deals[i]?.score ?? 0,
      price: typeof s.price === 'number' ? s.price : null,
      category: s.category || 'other',
      tags: Array.isArray(s.tags) ? s.tags : [],
      availability: s.availability || 'unknown',
      expiry: s.expiry || null,
      value_score: typeof s.value_score === 'number' ? s.value_score : 5,
      brand,
    }));
  } catch (err) {
    console.error(`  [structure] failed for ${brand}: ${err.message}`);
    console.error('  [structure] keeping raw deals so the run still produces output.');
    return deals.map((d) => ({
      title: d.title,
      description: d.description || '',
      rawScore: d.score ?? 0,
      price: null,
      category: 'other',
      tags: [],
      availability: 'unknown',
      expiry: null,
      value_score: Math.min(10, (d.score ?? 0) + 3),
      brand,
    }));
  }
}

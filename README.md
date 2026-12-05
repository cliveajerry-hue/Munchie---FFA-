Munchie pulls fast food deals and rewards into one app using cloud browser agents.

**Tech stack:** Node.js, Express, Playwright, Steel.dev, Claude API

**Team:** Co-built with one teammate at Battle of the Schools (UTMIST x WAT.ai).

# FFA

**Every fast food reward and coupon in one app, collected by cloud browser agents.**

Battle of the Schools 2026 (UTMIST x WAT.ai), Steel.dev Web Agents track.

---

## The problem

Every fast food chain runs its own loyalty program in its own app. People want the rewards but not eleven apps, so most of the value goes unused.

There is no public API for any of it. Not one major Canadian chain publishes deals or rewards data. That makes it a browser automation problem, which is what Steel is for.

---

## What makes this more than a scraper

Two pipelines, and the difference between them is the whole pitch.

**Public deals** are marketing pages anyone can load. Useful, but a scraper could do it.

**Member deals** only exist once you are signed in. The agent creates or signs into a real account, picks the nearest store when the site demands one, then reads the offers page. Those eight Burger King offers do not exist for a logged out visitor.

Both pipelines run through the same Claude structuring pass, so member offers and public offers land in the app in the same shape and can be searched and ranked side by side.

---

## Architecture

```
Steel cloud browser  ->  four tool agent loop  ->  JSON  ->  app
```

| Tool | What it does |
|---|---|
| **snapshot** | Loads the page, settles overlays, screenshots it |
| **extract** | Pulls offer text, filters legal fine print, nav bars and FAQ copy, collapses near duplicates |
| **report** | Scores each offer with plain regex rules, free and readable |
| **structure** | Claude turns scored text into records that compare across brands |

Snapshot, extract and report are the loop shape from the Steel workshop. Structure is the part regex cannot do. It reads "McValue Small Meals are now $5 each plus tax" and knows that is a five dollar burger combo, pickup only, worth tagging for search.

Both scores survive into the output. `rawScore` is the rule based one, `value_score` is the model's, so you can always explain why a deal ranked where it did.

---

## Running it

Node 18 or higher. macOS or Linux, and on Windows use WSL.

```sh
npm install
npx playwright install chromium
cp .env.example .env                       # Steel and Anthropic keys
cp credentials_example.json credentials.json   # restaurant logins and address
npm run check                              # verifies setup, zero credits
npm run smoke                              # smallest real Steel run
```

| Command | What it does |
|---|---|
| `npm run deals` | Public deals from every brand in one session, AI structured |
| `npm run deals:raw` | Same without the Claude pass |
| `npm run login` | Signs into Pizza Pizza, reads the account page |
| `npm run account:bk` | Signs into Burger King, picks a store, pulls member only offers |
| `npm run pick:wendys` | Guest store lookup, no sign in needed |
| `npm run serve` | App at `localhost:3000`, old dashboard at `/dashboard` |

Want to see the interface before running anything? Copy the files out of `sample-data/` into the project root and run `npm run serve`. That data is illustrative, not real.

---

## Where credentials live

`.env` holds Steel, Anthropic and IMAP keys only.

`credentials.json` holds restaurant logins and your address, with optional per brand password overrides:

```json
{
  "email": "you@gmail.com",
  "password": "shared-password-for-new-signups",
  "postalCode": "M4W 3V8",
  "brands": { "burger-king-canada": { "password": "override-for-bk" } }
}
```

Both files are gitignored.

---

## Implementation notes

**One session for many brands.** Steel bills by runtime, so the deals pipeline reuses a single browser across every brand. A full run costs under two cents.

**Canadian egress.** Steel datacenter IPs are usually US, and Canadian restaurant sites behave differently when a request looks foreign. Use `useProxy: { geolocation: { country: 'CA' } }`. Note this is `geolocation`, not `region`. `region` only picks which machine hosts the browser.

**Overlays are most of the work.** Restaurant sites paint late and throw cookie banners, location pickers and age gates over everything. `settlePage()` handles around 22 consent patterns, searches cross origin iframes, and waits for spinners. Pizza Pizza's location modal intercepted every click on the sign in form until this was in place.

**Store selection gates the offers.** Several brands redirect to a store locator before they will show you deals. `restaurant-picker.js` fills the postal code from `credentials.json` and clicks the closest result, then the deals pull continues.

**Failures are contained.** One bad site never kills a run. If Claude is unavailable, `structureDeals` returns the raw scored deals instead of nothing. Sessions always release in a `finally` block.

---

## Brand coverage

| Brand | Status | Notes |
|---|---|---|
| Burger King Canada | Account plus member deals | Signup, store pick, 8 offers behind login |
| Wendy's Canada | Account created | Store lookup works as a guest |
| Popeyes Canada | Account created | Web signup on `/signup` |
| Pizza Pizza | Login and account read | Plain email and password |
| McDonald's Canada | Public deals and store locator only | Rewards are app only, stated on their site |
| Tim Hortons | Not reachable | Emails a one time code, agent cannot complete it |
| Dairy Queen Canada | Not reachable | No sign in on the Canadian site |

That table is the core insight. Most Canadian rewards live in a mobile app with no web login at all, which is exactly why nobody has aggregated this before.

---

## Known limits

Login selectors target element IDs, so a redesign breaks them. A vision based agent is the fix.

Cost control is designed but not shipped. The intent is refreshing once a day, or when a user moves more than 5km.

Order tab shows sample delivery times. Live store lookup is wired for one brand at a time.

Credentials sit in a local file. Production needs encryption at rest and generated unique passwords per brand.

---

Steel.dev, Node.js, Playwright, Claude API, Express

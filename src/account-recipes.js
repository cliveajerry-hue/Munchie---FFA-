/*
 * Saved restaurant account recipes. Burger King is the flow we already
 * ran. Popeyes is the next Canada web signup (email on /signup).
 *
 * Pick a brand with:
 *   npm run account -- popeyes
 *   npm run account -- burger-king
 *   ACCOUNT_BRAND=popeyes-canada
 */

export const ACCOUNT_RECIPES = {
  'burger-king-canada': {
    id: 'burger-king-canada',
    brand: 'Burger King Canada',
    origin: 'https://www.burgerking.ca',
    signInUrl: 'https://www.burgerking.ca/account',
    signUpUrl: 'https://www.burgerking.ca/rewards',
    selectRestaurantUrl: 'https://www.burgerking.ca/store-locator',
    dealsUrl: 'https://www.burgerking.ca/offers',
    match: {
      tokens: ['burger king', 'burgerking', 'bk.ca', 'royal perks'],
      hosts: ['burgerking.ca', 'bk.com'],
    },
    preferEmail: true,
    flow: [
      'Clear brand cookies on this origin (same Steel profile / tab).',
      'Open sign-up (rewards). Accept cookie banners (Accept all).',
      'Never Continue with Google / Apple. Click Continue with Email or Sign up / Log in.',
      'Fill email, then First name, Last name, Password / Confirm password.',
      'Check Terms / Privacy / I agree boxes. Do not open policy documents.',
      'Click Sign up / Continue / Next only after fields and legal boxes are done.',
      'IMAP: newest Burger King verify mail only. Open that one link in this same tab.',
      'If needed, fill store locator (city / postal) and Start order.',
      'Signed in only if the page shows the user first name (TestUser).',
      'After sign-in, open /offers and scrape member deals into account-deals.json.',
    ],
  },

  'wendys-canada': {
    id: 'wendys-canada',
    brand: "Wendy's Canada",
    origin: 'https://order.wendys.com',
    signInUrl: 'https://order.wendys.com/ca/en/sign-in',
    signUpUrl: 'https://order.wendys.com/ca/en/sign-up',
    selectRestaurantUrl: 'https://order.wendys.com/ca/en/select-restaurant',
    locationSearch: 'enter-and-search',
    match: {
      tokens: ['wendy', 'wendys', 'order.wendys'],
      hosts: ['wendys.com', 'order.wendys.com', 'wendys.ca'],
    },
    preferEmail: true,
    flow: [
      'Open select-restaurant (pickup does not require sign-in).',
      'Accept cookies. Use Pickup tab if shown.',
      'Search postal / city from credentials.json.',
      'Click the first store card (closest) — Start order.',
    ],
  },

  'mcdonalds-canada': {
    id: 'mcdonalds-canada',
    brand: "McDonald's Canada",
    origin: 'https://www.mcdonalds.com',
    selectRestaurantUrl: 'https://www.mcdonalds.com/ca/en-ca/restaurant-locator.html',
    match: {
      tokens: ['mcdonald', 'mcdonalds', 'mcd'],
      hosts: ['mcdonalds.com'],
    },
    flow: [
      'Public restaurant locator only — no web account / ordering in Steel.',
      'Search postal / city / province from credentials.json.',
      'First result in the list is the nearest store.',
    ],
  },

  'popeyes-canada': {
    id: 'popeyes-canada',
    brand: 'Popeyes Canada',
    origin: 'https://www.popeyeschicken.ca',
    signInUrl: 'https://www.popeyeschicken.ca/signup',
    signUpUrl: 'https://www.popeyeschicken.ca/signup',
    selectRestaurantUrl: 'https://www.popeyeschicken.ca/locations',
    match: {
      tokens: ['popeyes', 'popeye', 'popeyeschicken'],
      hosts: ['popeyeschicken.ca', 'popeyes.com'],
    },
    preferEmail: true,
    flow: [
      'Clear brand cookies on popeyeschicken.ca.',
      'Open /signup (Sign Up / Log In). Accept cookies / privacy notice.',
      'Use email only. Never Google or Apple.',
      'Fill email, then First name, Last name, Password when those fields appear.',
      'click_link every required legal hyperlink (often 4: Terms, Privacy, Notice, Rewards) — flags mark each done.',
      'Check I agree, then Sign Up / Log In / Continue.',
      'IMAP: newest Popeyes verify mail only. Open that link in this same Steel tab.',
      'Pick a store if the site asks (locations).',
      'Signed in only if the page shows the user first name.',
    ],
  },
};

const ALIASES = {
  wendys: 'wendys-canada',
  'wendys-canada': 'wendys-canada',
  mcdonalds: 'mcdonalds-canada',
  mcd: 'mcdonalds-canada',
  'mcdonalds-canada': 'mcdonalds-canada',
  popeyes: 'popeyes-canada',
  'popeyes-canada': 'popeyes-canada',
  bk: 'burger-king-canada',
  'burger-king': 'burger-king-canada',
  burgerking: 'burger-king-canada',
  'burger-king-canada': 'burger-king-canada',
};

export function listRecipeIds() {
  return Object.keys(ACCOUNT_RECIPES);
}

export function resolveRecipeId(raw) {
  const key = String(raw || '')
    .trim()
    .toLowerCase();
  if (!key) return 'popeyes-canada';
  const id = ALIASES[key] || key;
  if (!ACCOUNT_RECIPES[id]) {
    throw new Error(
      `Unknown restaurant "${raw}". Use: ${listRecipeIds().join(', ')} (or popeyes, burger-king).`
    );
  }
  return id;
}

export function recipeFromArgv(defaultId = 'popeyes-canada') {
  const fromEnv = (
    process.env.PICK_BRAND ||
    process.env.ACCOUNT_BRAND ||
    ''
  ).trim();
  const fromArg = process.argv.slice(2).find((arg) => arg && !arg.startsWith('-'));
  return ACCOUNT_RECIPES[resolveRecipeId(fromArg || fromEnv || defaultId)];
}

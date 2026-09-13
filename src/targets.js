/*
 * The public deals pages your agent visits.
 *
 * These are all public marketing pages. No login, no account access.
 * Add or remove entries here, the rest of the code adapts automatically.
 *
 * "selectors" is optional. If you leave it out, the agent falls back to
 * generic text extraction, which works surprisingly well on deals pages.
 *
 * These three pages don't use a repeated "card" HTML structure the same
 * way, so all three lean on the generic extractor in agent.js rather
 * than dealContainer selectors. That extractor already filters by
 * length and offer-like words, which fits these pages well.
 */

export const targets = [
  {
    brand: "McDonald's Canada",
    url: 'https://www.mcdonalds.com/ca/en-ca/deals-and-promotions.html',
    selectors: {
      dealContainer: null,
      title: null,
      description: null,
    },
  },
  {
    brand: "Wendy's",
    url: 'https://www.wendys.com/offers-coupons',
    selectors: {
      dealContainer: null,
      title: null,
      description: null,
    },
  },
  {
    brand: "Harvey's",
    url: 'https://www.harveys.ca/en/deals.html',
    selectors: {
      dealContainer: null,
      title: null,
      description: null,
    },
  },
];

/*
 * The authenticated read-only demo.
 *
 * Pizza Pizza is here for a reason worth saying out loud: it is one of
 * the few Canadian chains with a plain email-and-password web login.
 * McDonald's keeps rewards app-only, Tim Hortons emails a one-time
 * code, Dairy Queen Canada has no sign-in at all. See README.
 *
 * Brands with a full signup + member-deals flow live in
 * account-recipes.js instead.
 */
export const loginTarget = {
  brand: 'Pizza Pizza',
  signInUrl: 'https://www.pizzapizza.ca/user/sign-in',
  accountUrl: 'https://www.pizzapizza.ca/user/account',
  emailEnv: 'PP_EMAIL',
  passwordEnv: 'PP_PASSWORD',
  selectors: {
    email: '#emailAddress',
    password: '#passwordInput',
    submit: 'button.sign-in-button',
  },
  signedInMarker: /sign\s*out/i,
};

export const dealTargets = targets;

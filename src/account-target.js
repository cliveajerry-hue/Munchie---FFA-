/*
 * Active restaurant for this process. Recipes live in account-recipes.js.
 * Default is Popeyes Canada. Burger King stays available:
 *   npm run account -- burger-king
 */

import { recipeFromArgv } from './account-recipes.js';

export { listRecipeIds } from './account-recipes.js';

export const accountTarget = recipeFromArgv();

export function recipeGoal(target = accountTarget) {
  const steps = (target.flow || []).map((step, i) => `${i + 1}. ${step}`).join('\n');
  return [
    `Finish ${target.brand} signup or login using EMAIL only.`,
    'Prefer Continue with Email, then Sign up / Log in, then Continue / Next.',
    'Fill empty name/email/password fields, then accept terms/privacy, then submit.',
    'Never Google or Apple.',
    steps ? `Saved flow:\n${steps}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

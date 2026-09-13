/*
 * Guest store lookup — no sign-in required.
 * Usage:
 *   npm run pick-restaurant -- mcdonalds
 *   npm run pick-restaurant -- wendys
 *   PICK_BRAND=mcdonalds-canada npm run pick-restaurant
 */

import fs from 'fs';
import { withSteelPage } from './steel-client.js';
import { recipeFromArgv } from './account-recipes.js';
import { profileFromStore, readCredentialsStore } from './credentials.js';
import { pickRestaurant } from './restaurant-picker.js';

const recipe = recipeFromArgv('mcdonalds-canada');
const location = profileFromStore(readCredentialsStore());

console.log(`Store lookup: ${recipe.brand} (${recipe.id})`);
const locationLabel = [location.city, location.province, location.postalCode]
  .filter(Boolean)
  .join(', ');
console.log(locationLabel ? `Location from credentials: ${locationLabel}` : 'Location: (not set in credentials.json)');

if (!location.city && !location.postalCode && !location.address) {
  console.error(
    '\nAdd city, postalCode, or address to credentials.json (or USER_CITY / USER_POSTAL_CODE in .env).'
  );
  process.exit(1);
}

const wallStart = Date.now();
process.env.PICK_TIMING = '1';

const result = await withSteelPage(
  async (page) =>
    pickRestaurant(page, recipe, location, {
      timing: true,
      skipNavigate: true,
    }),
  {
    credentials: false,
    sessionTimeout: 180000,
    useProxy:
      process.env.PICK_CA_PROXY === '1'
        ? { geolocation: { country: 'CA' } }
        : false,
    timing: true,
    startUrl: recipe.selectRestaurantUrl,
  }
);

console.log(`  [timing] Total wall clock: ${((Date.now() - wallStart) / 1000).toFixed(1)}s`);

const output = {
  generatedAt: new Date().toISOString(),
  ...result,
};

fs.writeFileSync('pick-restaurant.json', `${JSON.stringify(output, null, 2)}\n`);

console.log(`\n${'='.repeat(50)}`);
console.log(`Brand:  ${result.brand}`);
console.log(`Status: ${result.status}`);
console.log(`URL:    ${result.url}`);
if (result.shotPath) {
  console.log(`Shot:   ${result.shotPath}`);
}
if (result.note) {
  console.log(`Note:   ${result.note}`);
}
console.log('Saved to pick-restaurant.json');

if (result.storeLabel) {
  console.log(`Store:  ${result.storeLabel}`);
}
if (result.status !== 'picked' && result.status !== 'found') {
  process.exitCode = 1;
}

/*
 * Run this FIRST. It checks your setup without using any Steel credits.
 * Usage: npm run check
 */

import dotenv from 'dotenv';
import { passwordFromStore, profileFromStore, readCredentialsStore } from './credentials.js';
import { accountTarget, listRecipeIds } from './account-target.js';

dotenv.config();

console.log('Checking your setup...\n');

let allGood = true;

// Check 1: Node version
const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
if (nodeMajor >= 18) {
  console.log(`[OK]   Node.js version ${process.versions.node}`);
} else {
  console.log(`[FAIL] Node.js is ${process.versions.node}. You need version 18 or higher.`);
  allGood = false;
}

// Check 2: API key is present, WITHOUT printing it
const key = process.env.STEEL_API_KEY;
if (!key) {
  console.log('[FAIL] STEEL_API_KEY not found.');
  console.log('       Make sure a file named .env sits next to package.json');
  console.log('       and contains a line like: STEEL_API_KEY=ste-xxxxx');
  allGood = false;
} else if (!key.startsWith('ste-')) {
  console.log('[WARN] STEEL_API_KEY found but does not start with "ste-". Double check it.');
} else {
  console.log(`[OK]   STEEL_API_KEY found (${key.length} characters, starts with "ste-")`);
}

const credsStore = readCredentialsStore();
const profile = profileFromStore(credsStore);
const brandPass = passwordFromStore(credsStore, accountTarget);
if (!profile.email) {
  console.log('[WARN] No email in credentials.json. Needed for npm run account. See credentials.example.json.');
} else if (!profile.email.includes('@')) {
  console.log('[WARN] Email in credentials.json does not look like an email address.');
} else {
  console.log(`[OK]   Login email in credentials.json (${profile.email.length} characters, password not printed)`);
}
if (brandPass.password) {
  console.log(`[OK]   Password for ${accountTarget.brand} from ${brandPass.source}`);
} else {
  console.log(`[WARN] No password in credentials.json for ${accountTarget.brand}. Add "password" or brands.${accountTarget.id}.password.`);
}
console.log(`[OK]   Account recipes: ${listRecipeIds().join(', ')} (default this run: ${accountTarget.brand})`);

const anthropic = (process.env.ANTHROPIC_API_KEY || '').trim();
if (anthropic) {
  if (anthropic.startsWith('sk-ant-')) {
    console.log('[OK]   ANTHROPIC_API_KEY found (Haiku picks Continue / email signup clicks)');
  } else {
    console.log('[WARN] ANTHROPIC_API_KEY found but does not start with sk-ant-. Haiku calls will fail.');
  }
} else {
  console.log('[WARN] ANTHROPIC_API_KEY not set. Proceed buttons use scripted matches only.');
}

if ((profile.city || '').trim() || (profile.postalCode || '').trim()) {
  console.log('[OK]   Location in credentials.json (city/postal) for the store finder');
} else {
  console.log('[WARN] city / postalCode not set in credentials.json. Needed if the restaurant asks for a location.');
}

const proxyCountry = (process.env.STEEL_PROXY_COUNTRY || '').trim().toUpperCase();
const useProxy = ['1', 'true', 'yes'].includes(
  (process.env.STEEL_USE_PROXY || '').trim().toLowerCase()
);
if (process.env.STEEL_PROXY_URL) {
  console.log('[OK]   STEEL_PROXY_URL set (Bring Your Own Proxy; country targeting ignored)');
} else if (useProxy) {
  console.log(`[OK]   Steel proxy on (${proxyCountry || 'CA'})`);
} else {
  console.log('[OK]   Steel proxy off (datacenter IP). Set STEEL_USE_PROXY=true to turn it back on.');
}

if ((process.env.APPETIZE_API_KEY || '').trim()) {
  console.log('[OK]   APPETIZE_API_KEY found (npm run appetize)');
} else {
  console.log('[WARN] APPETIZE_API_KEY not set. Native-app path: Appetize → Organization → API Token.');
}
if ((process.env.APPETIZE_APP_KEY || '').trim()) {
  console.log('[OK]   APPETIZE_APP_KEY found (uploaded Appetize build)');
} else {
  console.log('[WARN] APPETIZE_APP_KEY not set. Upload an APK: npm run appetize:upload -- apps/app.apk');
}

if ((process.env.MAIL_IMAP_PASSWORD || '').trim()) {
  console.log('[OK]   MAIL_IMAP_PASSWORD found (reads Verify account links without Gmail in Steel)');
} else {
  console.log('[WARN] MAIL_IMAP_PASSWORD not set. Google blocks Gmail login in Steel; use a Gmail App Password here.');
}

// Check 3: Packages installed
const packages = ['steel-sdk', 'playwright', 'dotenv'];
for (const pkg of packages) {
  try {
    await import(pkg);
    console.log(`[OK]   Package "${pkg}" is installed`);
  } catch {
    console.log(`[FAIL] Package "${pkg}" is missing. Run: npm install`);
    allGood = false;
  }
}

console.log('');
if (allGood) {
  console.log('Everything looks good. Next step: npm run smoke');
} else {
  console.log('Fix the FAIL lines above, then run this again.');
  process.exit(1);
}

/*
 * Restaurant logins and profile live in credentials.json (not .env).
 * .env keeps Steel / Anthropic / IMAP app-password keys only.
 *
 * On first run, if credentials.json is missing, we copy USER_* values
 * from .env into that file so existing setups keep working.
 */

import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

export const CREDENTIALS_FILE = 'credentials.json';

function emptyStore() {
  return {
    email: '',
    password: '',
    firstName: '',
    lastName: '',
    address: '',
    city: '',
    province: '',
    postalCode: '',
    country: 'Canada',
    brands: {},
  };
}

function seedFromEnv() {
  const brands = {};
  const bk = (process.env.USER_PASSWORD_BURGER_KING_CANADA || '').trim();
  if (bk) brands['burger-king-canada'] = { password: bk };
  const popeyes = (process.env.USER_PASSWORD_POPEYES_CANADA || '').trim();
  if (popeyes) brands['popeyes-canada'] = { password: popeyes };

  return {
    email: (process.env.USER_EMAIL || '').trim(),
    password: (process.env.USER_PASSWORD || '').trim(),
    firstName: (process.env.USER_FIRST_NAME || '').trim(),
    lastName: (process.env.USER_LAST_NAME || '').trim(),
    address: (process.env.USER_ADDRESS || '').trim(),
    city: (process.env.USER_CITY || '').trim(),
    province: (process.env.USER_PROVINCE || process.env.USER_REGION || '').trim(),
    postalCode: (process.env.USER_POSTAL_CODE || process.env.USER_ZIP || '').trim(),
    country: (process.env.USER_COUNTRY || '').trim() || 'Canada',
    brands,
  };
}

function hasAnyLogin(store) {
  return Boolean(store.email || store.password || Object.keys(store.brands || {}).length);
}

export function readCredentialsStore() {
  if (!fs.existsSync(CREDENTIALS_FILE)) {
    const seeded = seedFromEnv();
    if (hasAnyLogin(seeded)) {
      writeCredentialsStore(seeded);
      console.log(
        `  [creds] Created ${CREDENTIALS_FILE} from .env user fields. Edit that file for email / restaurant passwords.`
      );
    }
    return seeded;
  }

  try {
    return { ...emptyStore(), ...JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8')) };
  } catch {
    throw new Error(`${CREDENTIALS_FILE} is not valid JSON.`);
  }
}

export function writeCredentialsStore(data) {
  fs.writeFileSync(CREDENTIALS_FILE, `${JSON.stringify({ ...emptyStore(), ...data }, null, 2)}\n`);
}

export function profileFromStore(store) {
  const email = (store.email || process.env.USER_EMAIL || '').trim();
  return {
    email,
    firstName: (store.firstName || process.env.USER_FIRST_NAME || '').trim(),
    lastName: (store.lastName || process.env.USER_LAST_NAME || '').trim(),
    address: (store.address || process.env.USER_ADDRESS || '').trim(),
    city: (store.city || process.env.USER_CITY || '').trim(),
    province: (
      store.province ||
      process.env.USER_PROVINCE ||
      process.env.USER_REGION ||
      ''
    ).trim(),
    postalCode: (
      store.postalCode ||
      process.env.USER_POSTAL_CODE ||
      process.env.USER_ZIP ||
      ''
    ).trim(),
    country: (store.country || process.env.USER_COUNTRY || '').trim() || 'Canada',
  };
}

export function passwordFromStore(store, recipe) {
  const brandPass = store.brands?.[recipe.id]?.password;
  if (brandPass) return { password: brandPass, source: `${CREDENTIALS_FILE}:${recipe.id}` };
  if (store.password) return { password: store.password, source: CREDENTIALS_FILE };
  return { password: '', source: null };
}

export function saveBrandPassword(recipe, password, source) {
  const store = readCredentialsStore();
  store.brands = store.brands || {};
  if (password && !store.brands[recipe.id]?.password) {
    store.brands[recipe.id] = { ...(store.brands[recipe.id] || {}), password };
  }
  if (!store.email && process.env.USER_EMAIL) store.email = process.env.USER_EMAIL.trim();
  writeCredentialsStore(store);
  return source;
}

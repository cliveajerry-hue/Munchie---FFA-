/*
 * Per-brand selectors for guest store lookup (no sign-in).
 * goal: 'locator' = find nearest store on a public locator page.
 *       'order'   = Wendy's-style flow that continues toward ordering.
 */

export function pickerConfig(recipe, page) {
  const id = recipe.id;
  const defaults = defaultConfig(page);

  if (id === 'mcdonalds-canada') {
    return {
      ...defaults,
      goal: 'locator',
      searchMode: 'enter',
      searchLocators: [
        page.getByPlaceholder(/postal code, city, province/i),
        page.getByRole('textbox', { name: /postal code, city, province/i }),
        page.getByLabel(/postal code, city, province/i),
        page.locator('input[placeholder*="Postal" i]'),
        page.locator('input[type="search"]'),
      ],
      resultLocators: [
        page.locator('[class*="restaurant" i][class*="list" i] li a').first(),
        page.locator('[class*="restaurant" i][class*="result" i] a').first(),
        page.locator('[class*="locator" i] a').filter({ hasText: /kilometre|kilometer|km away|open/i }).first(),
        page.locator('[class*="restaurant" i] a[href*="restaurant"]').first(),
        page.getByRole('link', { name: /&|street|st|ave|road|rd|blvd|drive|dr/i }).first(),
      ],
    };
  }

  if (id === 'burger-king-canada') {
    return {
      ...defaults,
      goal: 'order',
      searchMode: 'autocomplete',
      typeMode: 'sequential',
      afterTypeMs: 600,
      suggestionWaitMs: 4000,
      afterSearchMs: 3000,
      resultWaitMs: 7000,
      searchLocators: [
        page.getByPlaceholder(/search.*location|address|city|postal|zip/i),
        page.getByRole('textbox', { name: /search|location|address|city/i }),
        page.locator('input[type="search"]'),
        page.locator('input[placeholder*="Search" i], input[placeholder*="location" i]'),
      ],
      suggestionLocators: [
        page.locator('.pac-item').first(),
        page.locator('[class*="pac-item" i]').first(),
        page.getByText(/\b(Street|Avenue|St|Road|Blvd|Drive)\b.*\bON\b/i).first(),
        page.locator('li, div').filter({ hasText: /,\s*ON\b/i }).first(),
        page.getByRole('option').first(),
      ],
      resultLocators: [
        page.getByRole('button', { name: /^select$/i }).first(),
        page.locator('[class*="store" i], [class*="location" i], [class*="restaurant" i]')
          .filter({ hasText: /km|mi|open|closed|select/i })
          .first(),
        page.getByRole('button', { name: /select|order here|choose|start order/i }).first(),
      ],
    };
  }

  if (id === 'wendys-canada') {
    return {
      ...defaults,
      goal: 'order',
      searchMode: recipe.locationSearch || 'enter-and-search',
      searchLocators: [
        page.getByPlaceholder(/city, state, or zipcode/i),
        page.getByPlaceholder(/zipcode|postal|city, state/i),
        page.getByRole('textbox', { name: /city|location|address|zip/i }),
        page.locator('input[type="search"]'),
        page.locator('input[placeholder*="Zip" i], input[placeholder*="City" i]'),
      ],
      resultLocators: [
        page.getByRole('button', { name: /start order|order here|select (store|restaurant)|order pickup/i }),
        page.getByRole('link', { name: /start order|order here|select (store|restaurant)/i }),
        page.getByText(/start order/i),
        page.locator('article button, [class*="restaurant" i] button, [class*="store" i] button').first(),
      ],
    };
  }

  return defaults;
}

function defaultConfig(page) {
  return {
    goal: 'locator',
    searchMode: 'autocomplete',
    searchLocators: [
      page.getByPlaceholder(/postal|zip|city|address|location/i),
      page.getByRole('textbox', { name: /city|location|address|zip|postal|search/i }),
      page.locator('input[type="search"]'),
    ],
    resultLocators: [
      page.getByRole('button', { name: /start order|order here|select|order pickup/i }),
      page.getByRole('link', { name: /start order|order here|select|directions/i }),
      page.locator('[class*="store" i], [class*="restaurant" i]').locator('a, button').first(),
    ],
  };
}

export function onStoreLocatorPage(url) {
  return /select-restaurant|selectrestaurant|choose-location|find-a-restaurant|store-locator|restaurant-locator|\/locations/i.test(
    url || ''
  );
}

/*
 * Smallest possible real Steel run. Proves your key, your session,
 * and your Playwright connection all work together.
 * Usage: npm run smoke
 */

import { withSteelPage } from './steel-client.js';

await withSteelPage(async (page) => {
  await page.goto('https://news.ycombinator.com', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  const titles = await page.evaluate(() => {
    const rows = document.querySelectorAll('tr.athing .titleline > a');
    return Array.from(rows)
      .slice(0, 5)
      .map((a) => a.textContent.trim());
  });

  console.log('\nTop 5 Hacker News stories:');
  titles.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
  console.log('\nSmoke test passed. Steel is working.');
});

/*
 * Serves the app plus every JSON file the front end reads.
 *
 *   /            the FFA app, what you demo
 *   /dashboard   the original deal aggregator view, before-and-after
 *
 * Usage: npm run serve, then open http://localhost:3000
 * Serving from Node means the JSON comes from the same origin as the
 * page, so no second terminal and no CORS problems.
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const app = express();
const PORT = process.env.PORT || 3000;

app.use('/screenshots', express.static(path.join(ROOT, 'screenshots')));

function serveJson(file) {
  return (req, res) => {
    try {
      res.json(JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')));
    } catch {
      res.status(404).json({ error: `No ${file} yet.` });
    }
  };
}

['deals.json', 'account-deals.json', 'account.json', 'accounts.json', 'pick-restaurant.json']
  .forEach((f) => app.get('/' + f, serveJson(f)));

app.get('/api/deals', serveJson('deals.json'));

app.get('/', (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'dashboard.html')));

app.listen(PORT, () => {
  console.log(`\n  FFA app        http://localhost:${PORT}`);
  console.log(`  Deal dashboard http://localhost:${PORT}/dashboard\n`);
});

/**
 * Builds the websites: static files, ready to copy to any web host. See docs/hosting-web.md.
 *
 *   pnpm build:web                      all three, for the live API
 *   pnpm build:web shop                 only one of: portal, counter, shop
 *   API_URL=/ pnpm build:web            the API answers on the same address, under /api
 *
 *   portal   owners and managers         apps/admin-app/dist/web
 *   counter  the restaurant's counter    apps/pos-app/dist/counter
 *   shop     cafés and shops             apps/pos-app/dist/shop
 *
 * Each till gets a service worker, so it opens without the internet. The portal does not: old figures would only mislead.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const API_URL = process.env.API_URL || 'https://erpapi.vanoxdynamics.com';
const ICON = join(ROOT, 'apps/admin-app/assets/icon.png');

const SITES = {
  portal: { app: 'admin-app', out: 'web', variant: 'waiter', title: 'Vanox ERP', offline: false },
  counter: { app: 'pos-app', out: 'counter', variant: 'counter', title: 'Restaurant Counter', offline: true },
  shop: { app: 'pos-app', out: 'shop', variant: 'retail', title: 'Vanox Till', offline: true },
};

if (API_URL !== '/' && !/^https:\/\/[^/]+$/.test(API_URL) && !/^http:\/\/localhost(:\d+)?$/.test(API_URL)) {
  console.error(`API_URL must be "/" or an https address without a path, for example https://erpapi.vanoxdynamics.com (got ${API_URL})`);
  process.exit(1);
}
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !SITES[name]);
if (unknown.length) {
  console.error(`Unknown site: ${unknown.join(', ')}. Choose from ${Object.keys(SITES).join(', ')}.`);
  process.exit(1);
}

const filesIn = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).filter((f) => statSync(f).isFile());
const webPath = (out, file) => `/${relative(out, file).replaceAll('\\', '/')}`;

function expoExport(name, site, out) {
  // Its own temporary folder: the bundler caches compiled code there, with the settings of one site baked in, so sites built
  // side by side (or a development server) must not share it.
  const temp = mkdtempSync(join(tmpdir(), `web-${name}-`));
  const env = { ...process.env, CI: '1', TEMP: temp, TMP: temp, TMPDIR: temp, EXPO_PUBLIC_API_URL: API_URL, EXPO_PUBLIC_APP_VARIANT: site.variant };
  // The development card machine simulator must never reach a real counter.
  delete env.EXPO_PUBLIC_PINELABS_SIMULATOR;
  return new Promise((done, fail) => {
    const child = spawn(`npx expo export --platform web --output-dir "${out}" --clear`, { cwd: join(ROOT, 'apps', site.app), env, shell: true });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    child.on('close', (code) => {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
      if (code === 0) done();
      else fail(new Error(`${name} did not build:\n${log.slice(-4000)}`));
    });
  });
}

function finish(name, site, out) {
  rmSync(join(out, 'metadata.json'), { force: true });

  // Many hosts leave out folders called node_modules or starting with a dot, and the fonts and pictures are in one.
  const moved = new Map();
  if (existsSync(join(out, 'assets'))) {
    mkdirSync(join(out, 'static'));
    for (const file of filesIn(join(out, 'assets'))) {
      const to = join(out, 'static', basename(file)); // the name carries a hash of the content
      moved.set(webPath(out, file), webPath(out, to));
      renameSync(file, to);
    }
    rmSync(join(out, 'assets'), { recursive: true });
  }
  const scripts = filesIn(join(out, '_expo')).filter((f) => f.endsWith('.js'));
  const renamed = [];
  for (const file of scripts) {
    let code = readFileSync(file, 'utf8');
    for (const [from, to] of moved) code = code.replaceAll(from, to);
    if (code.includes('/node_modules/.pnpm/') && /"\/?assets\//.test(code)) throw new Error(`${name}: a picture or font is still looked for in node_modules`);
    if (/EXPO_PUBLIC_PINELABS_SIMULATOR["']?\s*:\s*["']1/.test(code)) throw new Error(`${name}: the card machine simulator is in the build`);
    // The code changed, so its name must too: hosts and browsers keep these files for a year.
    const hash = createHash('sha256').update(code).digest('hex').slice(0, 20);
    const to = join(out, 'static', `${basename(file).replace(/-[0-9a-f]+\.js$/, '')}-${hash}.js`);
    writeFileSync(to, code);
    renamed.push([webPath(out, file), webPath(out, to)]);
  }
  rmSync(join(out, '_expo'), { recursive: true });

  cpSync(ICON, join(out, 'icon.png'));
  writeFileSync(join(out, 'manifest.webmanifest'), JSON.stringify({
    name: site.title, short_name: site.title, start_url: '/', scope: '/', display: 'standalone', background_color: '#F4F6F8', theme_color: '#176F55',
    icons: [{ src: '/icon.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' }],
  }));

  const api = API_URL === '/' ? '' : ` ${API_URL} ${API_URL.replace(/^http/, 'ws')}`;
  const policy = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:",
    `connect-src 'self'${api}`, "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
  ].join('; ');
  let html = readFileSync(join(out, 'index.html'), 'utf8');
  for (const [from, to] of renamed) html = html.replaceAll(from, to);
  html = html
    .replace(/<title>.*?<\/title>/, `<title>${site.title}</title>`)
    .replace('<meta charset="utf-8" />', `<meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${policy}" />
    <meta name="robots" content="noindex" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/icon.png" />`);
  if (!html.includes('Content-Security-Policy')) throw new Error(`${name}: index.html is not laid out as expected`);

  if (site.offline) {
    writeFileSync(join(out, 'register-worker.js'),
      "if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.js').catch(function () {});\n");
    html = html.replace('</body>', '  <script src="/register-worker.js" defer></script>\n</body>');
  }
  writeFileSync(join(out, 'index.html'), html);

  if (site.offline) {
    // What the screens use: the font package also brings weights nobody asks for.
    const needed = (f) => !/\/Inter_/.test(f) || /\/Inter_(400Regular|500Medium|600SemiBold|700Bold)\./.test(f);
    const files = ['/', ...filesIn(out).map((f) => webPath(out, f)).filter((f) => f !== '/index.html' && needed(f)).sort()];
    const hash = createHash('sha256');
    for (const f of files) hash.update(f).update(readFileSync(join(out, f === '/' ? 'index.html' : f)));
    writeFileSync(join(out, 'service-worker.js'), readFileSync(join(HERE, 'service-worker.js'), 'utf8')
      .replace('__VERSION__', hash.digest('hex').slice(0, 16)).replace('__FILES__', JSON.stringify(files)));
  }

  // Read by Cloudflare Pages and Netlify; for nginx the same lines are in docs/hosting-web.md.
  writeFileSync(join(out, '_headers'), `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=31536000
  Cache-Control: no-cache
/static/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
`);
}

const started = Date.now();
const results = await Promise.allSettled((wanted.length ? wanted : Object.keys(SITES)).map(async (name) => {
  const site = SITES[name];
  const out = join(ROOT, 'apps', site.app, 'dist', site.out);
  rmSync(out, { recursive: true, force: true });
  await expoExport(name, site, out);
  finish(name, site, out);
  const size = filesIn(out).reduce((n, f) => n + statSync(f).size, 0);
  console.log(`${name.padEnd(8)} ${relative(ROOT, out).replaceAll('\\', '/')}  ${(size / 1048576).toFixed(1)} MB`);
}));
const failed = results.filter((r) => r.status === 'rejected');
failed.forEach((r) => console.error(r.reason.message));
console.log(`API: ${API_URL}. ${Math.round((Date.now() - started) / 1000)} s.`);
process.exit(failed.length ? 1 : 0);

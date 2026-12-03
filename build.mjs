import { mkdir, readFile, writeFile } from 'node:fs/promises';

const files = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/staff', 'staff.html', 'text/html; charset=utf-8'],
  ['/privacy', 'privacy.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/classroom.webp', 'classroom.webp', 'image/webp'],
  ['/favicon.svg', 'favicon.svg', 'image/svg+xml; charset=utf-8'],
  ['/robots.txt', 'robots.txt', 'text/plain; charset=utf-8'],
  ['/sitemap.xml', 'sitemap.xml', 'application/xml; charset=utf-8']
];

const assets = Object.fromEntries(
  await Promise.all(
    files.map(async ([route, file, type]) => [
      route,
      [type, await readFile('public/' + file, type === 'image/webp' ? 'base64' : 'utf8')]
    ])
  )
);

await mkdir('dist/server', { recursive: true });
await writeFile(
  'dist/server/index.js',
  'const assets = ' + JSON.stringify(assets) + ';\n' + (await readFile('worker.mjs', 'utf8'))
);

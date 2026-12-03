// Copies only the browser files into dist/ for Workers Static Assets, so api/,
// tests/ and config never become public URLs. Keeps the same relative layout
// index.html already uses (src/…, public/…).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { browserConfig } from './browser-config.mjs';
import { mixpanelBoot } from './mixpanel-boot.mjs';
import { hrvstBoot } from './hrvst-boot.mjs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
cpSync('index.html', 'dist/index.html');
cpSync('privacy.html', 'dist/privacy.html');
// App privacy policy and the public account-deletion page (store rules): /app-privacy, /account/delete.
cpSync('app-privacy.html', 'dist/app-privacy.html');
cpSync('account', 'dist/account', { recursive: true });
cpSync('manifest.webmanifest', 'dist/manifest.webmanifest');
cpSync('sw.js', 'dist/sw.js');
cpSync('src', 'dist/src', { recursive: true });
cpSync('public', 'dist/public', { recursive: true });
// Browser config from the environment (src/config.js has the defaults).
writeFileSync('dist/src/config.js', browserConfig());
// Mixpanel boot from MIXPANEL_PROJECT_TOKEN / MIXPANEL_REGION / MIXPANEL (off until a token is set).
writeFileSync('dist/public/mixpanel-boot.js', mixpanelBoot());
// HRVST usage collector boot from HRVST_USAGE_URL / HRVST (off until the URL is set).
writeFileSync('dist/public/hrvst-boot.js', hrvstBoot());
writeFileSync('dist/_headers', '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/sw.js\n  Cache-Control: no-cache\n/manifest.webmanifest\n  Content-Type: application/manifest+json\n');
console.log('dist/ ready');

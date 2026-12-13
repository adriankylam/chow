// Offline: the shared engine caches the app shell (never /api/; recipes live in IndexedDB).
self.MINI_SW = { name: 'chow', version: 'v1', pages: ['/'], files: ['/manifest.webmanifest', '/icons/icon.v2.svg'] };
importScripts('/shared/mini-sw.1.0.0.js');

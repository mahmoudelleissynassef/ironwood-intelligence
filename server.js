// Ironwood Intelligence — static site server for Railway.
// Zero dependencies. Replicates the previous Vercel behavior exactly:
//   cleanUrls: true       -> /dashboard serves dashboard.html; /dashboard.html 308s to /dashboard
//   trailingSlash: false  -> /pricing/ 308s to /pricing
//   rewrites:
//     admin.<host>/*        -> admin-index.html
//     /admin, /admin/*      -> admin-index.html
//     /dashboard/:page      -> dashboard.html   (client router reads the path)
//     /en, /en/*, /fr, /fr/* -> index.html      (legacy multi-page URLs)
// Listens on $PORT (Railway) — healthcheck path "/".

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const PORT = process.env.PORT || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.pdf': 'application/pdf', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.xml', '.txt', '.svg', '.map', '.webmanifest']);

function send(res, status, body, headers) {
  res.writeHead(status, headers);
  res.end(body);
}

function redirect(res, location) {
  send(res, 308, 'Redirecting...', { Location: location, 'Content-Type': 'text/plain' });
}

function serveFile(req, res, filePath, transform) {
  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    if (transform) data = Buffer.from(transform(data.toString('utf8')), 'utf8');
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.html'
        ? 'public, max-age=0, must-revalidate'
        : (filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=86400' : 'public, max-age=3600'),
    };
    const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (acceptsGzip && COMPRESSIBLE.has(ext) && data.length > 1024) {
      zlib.gzip(data, (gzErr, gz) => {
        if (gzErr) return send(res, 200, data, headers);
        headers['Content-Encoding'] = 'gzip';
        headers['Vary'] = 'Accept-Encoding';
        send(res, 200, gz, headers);
      });
    } else {
      send(res, 200, data, headers);
    }
  });
}

// Files that are in the repo but must never be served. .railwayignore does NOT
// do this: it applies to `railway up` CLI uploads, not to GitHub-triggered
// builds, so everything committed was reachable — CLAUDE.md included, which
// lists the admin account, infrastructure URLs, sheet and credential IDs.
const BLOCKED_FILES = new Set([
  '/server.js', '/stripe-webhook.js', '/landing-stats.js', '/package.json', '/package-lock.json',
  '/railway.json', '/vercel.json', '/.railwayignore', '/.gitignore',
]);
const BLOCKED_EXTS = new Set([
  '.md', '.sql', '.py', '.toml', '.lock', '.env', '.yml', '.yaml', '.ini', '.cfg',
]);
// Legacy admin builds: /admin-upload wrote straight to Supabase with no login,
// and the older console copy faked actions client-side. /admin (admin-index.html)
// replaces both.
const BLOCKED_PAGES = new Set(['/admin-upload', '/admin-upload.html']);
const BLOCKED_DIRS = ['/email-templates/', '/.git/', '/.claude/', '/api/', '/scraper-factory/', '/design-v2/', '/tests/', '/ironwood-admin/'];

function isBlocked(pathname) {
  const lower = pathname.toLowerCase();
  if (BLOCKED_FILES.has(lower) || BLOCKED_PAGES.has(lower)) return true;
  if (BLOCKED_EXTS.has(path.extname(lower))) return true;
  if (BLOCKED_DIRS.some((d) => lower.startsWith(d))) return true;
  // Any dotfile or dot-directory.
  if (lower.split('/').some((seg) => seg.startsWith('.') && seg.length > 1)) return true;
  return false;
}

// Resolve a URL path to a file inside ROOT, or null. Guards against traversal.
function resolveSafe(urlPath) {
  const resolved = path.normalize(path.join(ROOT, urlPath));
  if (!resolved.startsWith(ROOT)) return null;
  return resolved;
}

// The one dynamic route: Stripe's webhook. Everything else under /api/ stays
// refused (isBlocked), which is also why this endpoint returned 404 until now.
const stripe = require('./stripe-webhook');
const stripeWebhook = stripe.makeHandler({
  secret: process.env.STRIPE_WEBHOOK_SECRET || '',
  db: process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY
    ? stripe.makeDb(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY) : null,
});

// Landing headline figures follow each published run (see landing-stats.js).
const landingStats = require('./landing-stats').makeLandingStats();
landingStats.start();

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });
  }
  if (pathname.includes('\0')) return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });

  if (pathname === '/api/stripe-webhook') {
    return stripeWebhook(req, res).catch((e) => {
      console.error('stripe-webhook:', e);
      if (!res.headersSent) send(res, 500, '{"error":"handler error"}', { 'Content-Type': 'application/json' });
    });
  }

  const host = (req.headers.host || '').toLowerCase();

  // Refuse repo files outright — checked before the cleanUrls redirect so a
  // blocked path cannot be laundered through it.
  if (isBlocked(pathname)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });

  // trailingSlash: false
  if (pathname.length > 1 && pathname.endsWith('/')) return redirect(res, pathname.slice(0, -1));
  // cleanUrls: .html URLs redirect to extensionless
  if (pathname.endsWith('.html')) return redirect(res, pathname.slice(0, -5) || '/');

  // Bare domain -> www with the path preserved (relevant once apex DNS points
  // here, e.g. after a Cloudflare cutover; GoDaddy's forwarder drops paths).
  if (host === 'ironwoodintelligence.com') {
    return redirect(res, 'https://www.ironwoodintelligence.com' + pathname);
  }

  // ── rewrites (mirror vercel.json) ──
  let file = null;
  if (host.startsWith('admin.')) {
    file = 'admin-index.html';
  } else if (pathname === '/' || pathname === '/en' || pathname.startsWith('/en/') || pathname === '/fr' || pathname.startsWith('/fr/')) {
    file = 'index.html';
  } else if (pathname === '/dashboard' || /^\/dashboard\/[a-z0-9-]+$/i.test(pathname)) {
    file = 'dashboard.html';
  } else if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    file = 'admin-index.html';
  }
  if (file) return serveFile(req, res, path.join(ROOT, file), file === 'index.html' ? landingStats.apply : null);

  // ── static files ──
  const direct = resolveSafe(pathname);
  if (!direct) return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });

  fs.stat(direct, (err, st) => {
    if (!err && st.isFile()) return serveFile(req, res, direct);
    // cleanUrls: extensionless -> .html
    if (!path.extname(pathname)) {
      const asHtml = resolveSafe(pathname + '.html');
      if (asHtml) {
        return fs.stat(asHtml, (e2, s2) => {
          if (!e2 && s2.isFile()) return serveFile(req, res, asHtml);
          send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
        });
      }
    }
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ironwood site serving on :${PORT}`);
});

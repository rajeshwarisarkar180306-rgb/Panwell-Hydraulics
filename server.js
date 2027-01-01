'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { ensureSeeded } = require('./src/seed');
const { handleApi } = require('./src/api');
const { sendJson, sendError } = require('./src/utils');
const { handleAuth, currentUser, isAllowed } = require('./src/auth');
const { handleManage } = require('./src/manage');

const PORT = Number(process.env.PORT) || 4173;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

ensureSeeded();

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel.includes('\0')) {
    res.writeHead(400);
    return res.end('Bad request');
  }
  const resolved = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(fallback)) {
      const content = fs.readFileSync(fallback);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(content);
    }
    res.writeHead(404);
    return res.end('Not Found');
  }
  const ext = path.extname(resolved).toLowerCase();
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
  });
  res.end(content);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', app: 'Panwell Hydraulics MVP' });
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname.startsWith('/api/auth/')) return await handleAuth(req, res, url.pathname);
      req.user = currentUser(req);
      if (!req.user) return sendError(res, 401, 'Please sign in.');
      if (!isAllowed(req.user.role, req.method, url.pathname)) return sendError(res, 403, 'Your account is not allowed to do this.');
      if (await handleManage(req, res, url.pathname)) return;
      return handleApi(req, res, url.pathname, url.searchParams);
    } catch (err) {
      console.error('[Server Error]', err);
      return sendError(res, 400, err.message);
    }
  }
  return serveStatic(res, url.pathname);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Panwell Hydraulics MVP running at http://localhost:${PORT}`);
});

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});

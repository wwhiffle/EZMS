'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const app = express();
app.disable('x-powered-by');

const rootDir = __dirname;
const indexPath = path.join(rootDir, 'index.html');
const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';

function buildModePage(attribute, title) {
  const source = fs.readFileSync(indexPath, 'utf8');
  return source
    .replace('<html lang="zh-CN">', `<html lang="zh-CN" ${attribute}>`)
    .replace('<head>', '<head>\n  <base href="../">')
    .replace('<title>无猜扫雷EZMS</title>', `<title>${title}</title>`);
}

function sendHtml(res, html) {
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
}

app.get(['/', '/index.html'], (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(indexPath);
});

app.get(['/anm', '/anm/'], (_req, res) => {
  sendHtml(res, buildModePage('data-animation', 'EZMS 自动求解动画'));
});

app.get(['/pure', '/pure/'], (_req, res) => {
  sendHtml(res, buildModePage('data-pure', 'EZMS 弹幕扫雷'));
});

const publicFiles = ['app.js', 'favicon.svg', 'guide.html', 'LICENSE'];
for (const file of publicFiles) {
  app.get(`/${file}`, (_req, res) => {
    const filePath = path.join(rootDir, file);
    if (file.endsWith('.html')) {
      res.set('Cache-Control', 'no-store');
    }
    res.sendFile(filePath);
  });
}

const publicDirs = ['board', 'engine', 'features', 'guide-media', 'shell', 'styles', 'worker'];
for (const dir of publicDirs) {
  app.use(`/${dir}`, express.static(path.join(rootDir, dir), { fallthrough: false }));
}

app.use((err, _req, res, next) => {
  if (err && (err.status === 404 || err.code === 'ENOENT')) {
    return res.status(404).type('text').send('Not Found');
  }
  return next(err);
});

app.use((_req, res) => {
  res.status(404).type('text').send('Not Found');
});

app.listen(port, host, () => {
  console.log(`EZMS server listening on http://${host}:${port}`);
});

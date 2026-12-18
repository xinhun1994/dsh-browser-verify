/**
 * Minimal static server for the browser-verify fixture.
 * Usage: node test/fixture/server.mjs [port]
 */
// @AI-Begin S1a7b 20261020 DSH
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 8123);
// @AI-End S1a7b 20261020 DSH

// @AI-Begin S2c8d 20261020 DSH
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const name = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
  const file = path.join(folder, name);
  try {
    const body = await readFile(file);
    const type = name.endsWith('.html') ? 'text/html; charset=utf-8'
      : name.endsWith('.js') ? 'text/javascript; charset=utf-8'
        : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type });
    response.end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
  }
});
// @AI-End S2c8d 20261020 DSH

// @AI-Begin S3e9f 20261020 DSH
server.listen(port, '127.0.0.1', () => {
  console.log('fixture server listening on http://127.0.0.1:' + port);
});
// @AI-End S3e9f 20261020 DSH

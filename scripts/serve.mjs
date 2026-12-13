import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
};

// Only expose the instrument. Never mix modules from different local edits.
export function createAppServer() {
  return createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    const file = path === '/' ? '/index.html' : path;
    if (!/^\/(index\.html|style\.css|src\/[\w-]+\.js)$/.test(file)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(new URL('..' + file, import.meta.url));
      res.writeHead(200, {
        'Content-Type': types[extname(file)],
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createAppServer().listen(3000, '127.0.0.1', () => {
    console.log('RANATABLE is running at http://localhost:3000/');
  });
}

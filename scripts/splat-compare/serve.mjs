// Static server for the splat comparison. Serves the app's TypeScript (turned
// into JavaScript on the fly with esbuild), node_modules, the reference
// viewer from a hyperscape-spz-tools checkout, and the SPZ under test.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { transform } from 'esbuild';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.ts': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export function serve({ port, roots }) {
  return new Promise((ok) => {
    const s = createServer(async (req, res) => {
      const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const prefix = Object.keys(roots)
        .sort((a, b) => b.length - a.length)
        .find((p) => url.startsWith(p));
      let file = normalize(join(roots[prefix], url.slice(prefix.length)));
      try {
        // The app imports its TypeScript as .js (NodeNext style).
        let body = await readFile(file).catch(async (err) => {
          if (!file.endsWith('.js') || !file.includes('/src/')) throw err;
          file = file.replace(/\.js$/, '.ts');
          return readFile(file);
        });
        if (extname(file) === '.ts') body = (await transform(body.toString(), { loader: 'ts', format: 'esm' })).code;
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    s.listen(port, () => ok(s));
  });
}

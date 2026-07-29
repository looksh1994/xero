"""
serve.py — the local development server.

Replaces `python -m http.server` for one reason: that server sends no caching
headers at all, and a browser then applies its own heuristic freshness. The
result is the failure this file exists to prevent — you edit a module, reload,
and the browser silently serves the PREVIOUS copy from cache, producing errors
that describe code no longer on disk ("does not provide an export named X").
An ES module graph makes it worse, because the page can re-fetch one module and
cache-serve its dependency, so the two disagree.

No-store on every response costs nothing on localhost and makes a reload mean
what it says.

The MIME map is pinned for the same class of reason: on Windows, Python reads
type mappings from the registry, where another installed program may have
claimed .js. A module served as text/plain is refused outright by the browser.
"""

import http.server
import socketserver

PORT = 5173


class DevHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.html': 'text/html',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def log_message(self, fmt, *args):
        # One line per request is useful; the default also prints the date on
        # every line, which drowns out the 404 you are actually looking for.
        print(f'  {fmt % args}')


class ReusableServer(socketserver.ThreadingTCPServer):
    # Without this, restarting the server within a minute or two fails with
    # "address already in use" while the old socket sits in TIME_WAIT.
    allow_reuse_address = True
    daemon_threads = True


if __name__ == '__main__':
    with ReusableServer(('127.0.0.1', PORT), DevHandler) as httpd:
        print(f'\n  Ledger  -  http://localhost:{PORT}\n')
        print(f'  App    http://localhost:{PORT}/index.html')
        print(f'  Tests  http://localhost:{PORT}/tests.html\n')
        print('  Caching is disabled, so a plain reload always gets your latest edit.')
        print('  Press Ctrl+C to stop.\n')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\n  Stopped.')

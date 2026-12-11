#!/usr/bin/env python3
"""Dependency-free loopback evaluator, isolated by default, no directory listing."""
import argparse
import functools
import http.server
import pathlib
import threading
import urllib.parse
import webbrowser

ROOT = pathlib.Path(__file__).resolve().parent.parent

class RackHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript",
                      ".wasm": "application/wasm", ".json": "application/json"}
    isolated = True

    def end_headers(self):
        if self.isolated:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404, "Directory listing disabled")
        return None

    def send_head(self):
        decoded = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        relative = pathlib.PurePosixPath(decoded.lstrip("/"))
        if "\\" in decoded or any(p.startswith(".") for p in relative.parts):
            self.send_error(403, "Path not served")
            return None
        resolved = pathlib.Path(self.translate_path(self.path)).resolve()
        if not resolved.is_relative_to(ROOT):
            self.send_error(403, "Path outside evaluator")
            return None
        return super().send_head()

def create_server(port=8086, isolated=True):
    handler = type("ConfiguredRackHandler", (RackHandler,), {"isolated": isolated})
    return http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(handler, directory=str(ROOT)))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8086)
    parser.add_argument("--plain", action="store_true", help="omit COOP/COEP to qualify the non-isolated core")
    parser.add_argument("--open", action="store_true", help="open the default browser")
    args = parser.parse_args()
    server = create_server(args.port, not args.plain)
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"WebRACK / Experimental / Draft / HOLD\n{url}\nLoopback only. Ctrl+C stops the server.", flush=True)
    if args.open:
        threading.Timer(.3, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == "__main__":
    main()

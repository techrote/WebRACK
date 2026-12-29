"""Bounded, proxy-independent verification of the owner-facing loopback server."""
import http.client
import json
import sys
from urllib.parse import urlsplit

def verify(url, expected_hash):
    parsed = urlsplit(url)
    if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port or parsed.path != "/" or parsed.query or parsed.fragment or parsed.username:
        raise ValueError("Expected explicit IPv4 loopback URL")
    def request(method, path):
        conn = http.client.HTTPConnection("127.0.0.1", parsed.port, timeout=8)
        try:
            conn.request(method, path, headers={"Connection": "close"})
            response = conn.getresponse()
            if response.status != 200:
                raise RuntimeError(f"{method} {path}: HTTP {response.status}")
            body = response.read(2_000_001)
            if len(body) > 2_000_000:
                raise RuntimeError("Unexpected verification response size")
            return response.headers, body
        finally:
            conn.close()
    headers, body = request("GET", "/")
    if b"WebRACK" not in body or headers.get("Cross-Origin-Opener-Policy") != "same-origin" or headers.get("Cross-Origin-Embedder-Policy") != "require-corp":
        raise RuntimeError("Workstation or isolation headers missing")
    wasm, _ = request("HEAD", "/optional/vstloader/boxedwine/boxedwine.wasm")
    if wasm.get("Content-Type") != "application/wasm":
        raise RuntimeError("Incorrect WASM MIME")
    _, receipt = request("GET", "/optional/vstloader/webrack-receipt.json")
    if json.loads(receipt)["archiveSha256"] != expected_hash:
        raise RuntimeError("Served runtime identity mismatch")
    return {"url": url, "isolated": True, "wasmMime": wasm.get("Content-Type")}

if __name__ == "__main__":
    print(json.dumps(verify(sys.argv[1], sys.argv[2])))

#!/usr/bin/env python3
"""Field — generative ambient soundscape engine (stdlib-only server).

    python3 server.py            # http://localhost:8000
    PORT=9000 python3 server.py

API
    POST /api/compose   {text}            -> score JSON
    GET  /api/presets                     -> [scene text, ...]
    GET  /api/scenes                      -> saved scenes
    POST /api/scenes    {name, text, score} -> saved scene
    DELETE /api/scenes/<id>
    GET  /api/health
Static files are served from ./static.
"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from composer import PRESETS, compose

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA_FILE = ROOT / "data" / "scenes.json"
_lock = threading.Lock()


def _load_scenes() -> list[dict]:
    try:
        return json.loads(DATA_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save_scenes(scenes: list[dict]) -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    DATA_FILE.write_text(json.dumps(scenes, indent=2), encoding="utf-8")


class Handler(SimpleHTTPRequestHandler):
    server_version = "Field/1.0"

    def log_message(self, fmt, *args):  # quieter logs
        if "/api/" in (args[0] if args else ""):
            super().log_message(fmt, *args)

    # -- helpers -----------------------------------------------------------
    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 1_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return {}

    # -- routing -----------------------------------------------------------
    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            return self._json({"ok": True, "service": "field-soundscape"})
        if path == "/api/presets":
            return self._json({"presets": PRESETS})
        if path == "/api/scenes":
            with _lock:
                return self._json({"scenes": _load_scenes()})
        if path.startswith("/api/"):
            return self._json({"error": "not found"}, 404)
        if path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/compose":
            text = str(self._body().get("text", "")).strip()
            if not text:
                return self._json({"error": "describe a scene first"}, 400)
            if len(text) > 2000:
                return self._json({"error": "scene description too long"}, 400)
            return self._json(compose(text))
        if path == "/api/scenes":
            data = self._body()
            text = str(data.get("text", "")).strip()
            if not text:
                return self._json({"error": "scene text required"}, 400)
            scene = {
                "id": uuid.uuid4().hex[:12],
                "name": str(data.get("name") or text[:60])[:80],
                "text": text[:2000],
                "score": data.get("score") or compose(text),
                "created": int(time.time()),
            }
            with _lock:
                scenes = _load_scenes()
                scenes.insert(0, scene)
                _save_scenes(scenes[:200])
            return self._json(scene, 201)
        return self._json({"error": "not found"}, 404)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/api/scenes/"):
            scene_id = path.rsplit("/", 1)[-1]
            with _lock:
                scenes = _load_scenes()
                kept = [s for s in scenes if s.get("id") != scene_id]
                if len(kept) == len(scenes):
                    return self._json({"error": "not found"}, 404)
                _save_scenes(kept)
            return self._json({"ok": True})
        return self._json({"error": "not found"}, 404)


def main() -> None:
    port = int(os.environ.get("PORT", "8000"))
    os.chdir(STATIC)  # SimpleHTTPRequestHandler serves from cwd
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Field soundscape engine → http://localhost:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Deploy zhiyue-admin Worker (KV + secret) via Cloudflare API surrogate."""
import json, os, secrets, sys, urllib.request, urllib.error, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

API = "https://api.cloudflare.com/client/v4"
ACCOUNT = "18776803c46c6b65c6ceea061bb9a300"
SCRIPT = "zhiyue-admin"
HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(HERE, "..", ".admin_token")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

opener = urllib.request.build_opener(NoRedirect())

def call(method, path, body=None, raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={"Content-Type": ctype})
    add_surrogate_to_request(req, "custom.cloudflare", allowed_hosts=["api.cloudflare.com"])
    try:
        with opener.open(req, timeout=60) as r:
            return r.status, read_json_response(r)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")

# admin token: reuse local copy or generate (never printed)
if os.path.exists(TOKEN_FILE):
    admin_token = open(TOKEN_FILE).read().strip()
else:
    admin_token = secrets.token_urlsafe(32)
    with open(TOKEN_FILE, "w") as f:
        f.write(admin_token + "\n")
    os.chmod(TOKEN_FILE, 0o600)
print("admin token file ready")

# KV namespace (reuse by title)
s, d = call("GET", f"/accounts/{ACCOUNT}/storage/kv/namespaces?per_page=100")
ns_id = None
for ns in (d.get("result") or []):
    if ns.get("title") == "zhiyue-admin":
        ns_id = ns["id"]
if not ns_id:
    s, d = call("POST", f"/accounts/{ACCOUNT}/storage/kv/namespaces", {"title": "zhiyue-admin"})
    print("kv create", s, d.get("success"), d.get("errors"))
    ns_id = (d.get("result") or {}).get("id")
print("kv namespace", ns_id)

code = open(os.path.join(HERE, "worker.js"), "rb").read()
metadata = {
    "main_module": "worker.js",
    "compatibility_date": "2026-12-01",
    "bindings": [
        {"type": "kv_namespace", "name": "ADMIN_KV", "namespace_id": ns_id},
        {"type": "secret_text", "name": "ADMIN_TOKEN", "text": admin_token},
    ],
}
boundary = "----zhiyue" + uuid.uuid4().hex
parts = []
def part(name, filename, ctype, data):
    head = f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\""
    if filename: head += f"; filename=\"{filename}\""
    head += f"\r\nContent-Type: {ctype}\r\n\r\n"
    parts.append(head.encode() + data + b"\r\n")
part("metadata", None, "application/json", json.dumps(metadata).encode())
part("worker.js", "worker.js", "application/javascript+module", code)
body = b"".join(parts) + f"--{boundary}--\r\n".encode()
s, d = call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}",
            raw=body, ctype=f"multipart/form-data; boundary={boundary}")
print("worker upload", s, d.get("success"), d.get("errors"))

s, d = call("POST", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/subdomain",
            {"enabled": True})
print("subdomain enable", s, d.get("success"), d.get("errors"))

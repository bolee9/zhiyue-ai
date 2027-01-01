#!/usr/bin/env python3
"""Web wrapper Android APK cloud build (runs in GitHub Actions).

Flow: request GitHub OIDC id-token -> claim build params + signing keystore
from the Worker (keystore never travels in workflow inputs) -> build WebView
APK with aapt2/javac/d8/zipalign/apksigner -> upload APK back to Worker with
the one-time upload token issued at claim time.
"""
import base64, hashlib, json, os, re, shutil, subprocess, sys, tempfile
import urllib.request, urllib.error
from xml.sax.saxutils import escape as xml_escape

WORKER = os.environ.get("WORKER_URL", "https://web-wrapper.xlb8712403.workers.dev")
BUILD_ID = os.environ["BUILD_ID"]
HERE = os.path.dirname(os.path.abspath(__file__))

def http(method, url, body=None, headers=None, raw=False):
    data = body if (raw or body is None) else json.dumps(body).encode()
    hdrs = {"User-Agent": "web-wrapper-build/1.0 (+https://web-wrapper.xlb8712403.workers.dev)"}
    hdrs.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    if not raw and body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

def oidc_token():
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    tok = os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]
    sep = "&" if "?" in url else "?"
    status, body = http("GET", f"{url}{sep}audience=web-wrapper",
                        headers={"Authorization": f"Bearer {tok}"})
    if status != 200:
        raise RuntimeError(f"OIDC token request failed {status}")
    return json.loads(body)["value"]

def run(cmd, **kw):
    print("+", os.path.basename(cmd[0]), " ".join(cmd[1:])[:200], flush=True)
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=600, **kw)
    if r.stdout.strip():
        print(r.stdout.strip()[:2000])
    if r.returncode != 0:
        raise RuntimeError(f"{os.path.basename(cmd[0])} failed: {(r.stderr or r.stdout)[:1500]}")
    return r.stdout

def find_toolchain():
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") \
        or "/usr/local/lib/android/sdk"
    bt_root = os.path.join(sdk, "build-tools")
    def ver_key(name):
        return tuple(int(x) for x in re.findall(r"\d+", name)) or (0,)
    bts = sorted(os.listdir(bt_root), key=ver_key)
    bt = os.path.join(bt_root, bts[-1])
    # compileSdk: prefer 35 (matches targetSdkVersion), else newest >= 34.
    plats = []
    for name in os.listdir(os.path.join(sdk, "platforms")):
        m = re.fullmatch(r"android-(\d+)", name)
        jar_path = os.path.join(sdk, "platforms", name, "android.jar")
        if m and os.path.exists(jar_path):
            plats.append((int(m.group(1)), jar_path))
    if not plats or max(v for v, _ in plats) < 34:
        raise RuntimeError(f"need Android platform >= 34, found {[v for v, _ in plats]}")
    jar = dict(plats).get(35) or max(plats)[1]
    print("compileSdk android.jar:", jar)
    java_home = os.environ.get("JAVA_HOME") or shutil.which("javac").rsplit("/bin/", 1)[0]
    return bt, jar, java_home

DEFAULT_ICON = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

def icon_png(icon_b64):
    if not icon_b64:
        return DEFAULT_ICON
    raw = base64.b64decode(re.sub(r"^data:image/\w+;base64,", "", icon_b64))
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return raw
    # Non-PNG (e.g. JPEG): convert if Pillow available, else fall back.
    try:
        import io
        from PIL import Image
        img = Image.open(io.BytesIO(raw)).convert("RGBA")
        out = io.BytesIO(); img.save(out, "PNG")
        return out.getvalue()
    except Exception as e:
        print("icon convert failed, using default:", e)
        return DEFAULT_ICON

def render(tmpl, vars):
    return re.sub(r"\{\{(\w+)\}\}", lambda m: str(vars.get(m.group(1), "")), tmpl)

def build(params, work):
    bt, android_jar, java_home = find_toolchain()
    pkg = params["packageName"]
    vars = {
        "PACKAGE": pkg,
        "APP_NAME": xml_escape(params["appName"], {'"': "&quot;"}),
        "URL": params["url"].replace("\\", "\\\\").replace('"', '\\"'),
        "VERSION_NAME": params.get("version") or "1.0.0",
        "VERSION_CODE": params.get("versionCode") or 1,
        "FULL_SCREEN": "true" if params.get("fullScreen") is not False else "false",
        "EXTERNAL_MODE": params.get("externalMode") or "external",
    }
    with open(os.path.join(HERE, "AndroidManifest.xml.tmpl")) as f:
        manifest = render(f.read(), vars)
    with open(os.path.join(HERE, "MainActivity.java.tmpl")) as f:
        java_src = render(f.read(), vars)
    open(os.path.join(work, "AndroidManifest.xml"), "w").write(manifest)
    src_dir = os.path.join(work, "src", *pkg.split("."))
    os.makedirs(src_dir)
    open(os.path.join(src_dir, "MainActivity.java"), "w").write(java_src)
    icon = icon_png(params.get("iconBase64"))
    for d in ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]:
        dpath = os.path.join(work, "res", "mipmap-" + d)
        os.makedirs(dpath)
        open(os.path.join(dpath, "ic_launcher.png"), "wb").write(icon)
        open(os.path.join(dpath, "ic_launcher_round.png"), "wb").write(icon)
    aapt2 = os.path.join(bt, "aapt2")
    run([aapt2, "compile", "--dir", os.path.join(work, "res"),
         "-o", os.path.join(work, "compiled.zip")])
    run([aapt2, "link", "-o", os.path.join(work, "unsigned.apk"), "-I", android_jar,
         "--manifest", os.path.join(work, "AndroidManifest.xml"),
         os.path.join(work, "compiled.zip"), "--java", os.path.join(work, "gen"),
         "--min-sdk-version", "24", "--target-sdk-version", "35"])
    java_files = []
    for root, _, files in os.walk(os.path.join(work, "src")):
        java_files += [os.path.join(root, f) for f in files if f.endswith(".java")]
    gen = os.path.join(work, "gen")
    if os.path.isdir(gen):
        for root, _, files in os.walk(gen):
            java_files += [os.path.join(root, f) for f in files if f.endswith(".java")]
    classes = os.path.join(work, "classes"); os.makedirs(classes)
    run([os.path.join(java_home, "bin", "javac"), "-encoding", "UTF-8",
         "-source", "8", "-target", "8", "-cp", android_jar, "-d", classes] + java_files)
    class_files = []
    for root, _, files in os.walk(classes):
        class_files += [os.path.join(root, f) for f in files if f.endswith(".class")]
    run([os.path.join(bt, "d8"), "--min-api", "24", "--lib", android_jar, "--output", work] + class_files)
    run([os.path.join(java_home, "bin", "jar"), "uf",
         os.path.join(work, "unsigned.apk"), "-C", work, "classes.dex"])
    run([os.path.join(bt, "zipalign"), "-f", "4",
         os.path.join(work, "unsigned.apk"), os.path.join(work, "aligned.apk")])
    ks = os.path.join(work, "keystore.jks")
    open(ks, "wb").write(base64.b64decode(params["keystoreB64"]))
    out = os.path.join(work, "app.apk")
    pw = params["keystorePassword"]
    run([os.path.join(bt, "apksigner"), "sign", "--ks", ks, "--ks-pass", "pass:" + pw,
         "--ks-key-alias", params.get("keyAlias") or "webwrapper",
         "--key-pass", "pass:" + pw, "--out", out, os.path.join(work, "aligned.apk")])
    verify = run([os.path.join(bt, "apksigner"), "verify", "--print-certs", out])
    print(verify[:1000])
    return out

def main():
    token = oidc_token()
    status, body = http("POST", f"{WORKER}/api/build/claim", {"buildId": BUILD_ID},
                        {"Authorization": f"Bearer {token}"})
    if status != 200:
        raise RuntimeError(f"claim failed {status}: {body[:500]!r}")
    params = json.loads(body)
    upload_token = params.pop("uploadToken")
    try:
        with tempfile.TemporaryDirectory() as work:
            apk = build(params, work)
            data = open(apk, "rb").read()
        sha = hashlib.sha256(data).hexdigest()
        status, body = http("POST", f"{WORKER}/api/build/upload?buildId={BUILD_ID}",
                            data, {"x-upload-token": upload_token,
                                   "x-apk-sha256": sha,
                                   "Content-Type": "application/vnd.android.package-archive"},
                            raw=True)
        if status != 200:
            raise RuntimeError(f"upload failed {status}: {body[:500]!r}")
        print(f"APK uploaded: {len(data)} bytes sha256={sha}")
    except Exception as e:
        http("POST", f"{WORKER}/api/build/fail",
             {"buildId": BUILD_ID, "error": str(e)[:500]},
             {"x-upload-token": upload_token})
        raise

if __name__ == "__main__":
    main()

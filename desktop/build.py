"""Build a Windows x64 standalone executable from the current production UI."""

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parent
NAME = "浙师大综合教务助手.exe"
VERSION = "2.9.0"
RELEASE = f"浙师大综合教务助手-{VERSION}.exe"
SDK_VERSION = "1.0.3351.48"
SDK_SHA256 = "ad98e9d951361e62b6edc137273ec1787242c5c28539c1a101f98a1e07d060f9"
WEBVIEW = ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll")
PY_PACKAGES = (
    "certifi", "charset_normalizer", "fake_useragent", "idna",
    "pyasn1", "requests", "rsa", "urllib3",
)
CSC = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


def run(args, **kwargs):
    subprocess.run(args, check=True, creationflags=subprocess.CREATE_NO_WINDOW, **kwargs)


def sdk(work):
    package = work / "webview2.nupkg"
    if not package.exists():
        url = ("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
               f"{SDK_VERSION}/microsoft.web.webview2.{SDK_VERSION}.nupkg")
        run(["curl.exe", "--fail", "--location", "--silent", "--show-error",
             "--max-time", "90", "--retry", "2", url, "--output", package])
    if hashlib.sha256(package.read_bytes()).hexdigest() != SDK_SHA256:
        raise ValueError(f"SDK checksum mismatch. Remove {package} and retry.")
    with zipfile.ZipFile(package) as archive:
        for filename in WEBVIEW:
            (work / filename).write_bytes(archive.read("lib/net462/" + filename))
        for source, output in [
            ("runtimes/win-x64/native/WebView2Loader.dll", "WebView2Loader.dll"),
            ("LICENSE.txt", "WebView2-LICENSE.txt"), ("NOTICE.txt", "WebView2-NOTICE.txt"),
        ]:
            (work / output).write_bytes(archive.read(source))


def compile_shell(work, output, source, *extra):
    run([CSC, "/nologo", "/platform:x64", "/target:winexe", "/optimize+",
         "/codepage:65001", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
         f"/win32manifest:{DESKTOP / 'App.manifest'}", f"/win32icon:{work / 'app.ico'}",
         f"/out:{output}", *extra, DESKTOP / "Product.cs", DESKTOP / source])


def runtime_files(archive, runtime):
    for name in ("python.exe", "python314.dll", "python3.dll", "vcruntime140.dll",
                 "vcruntime140_1.dll", "LICENSE.txt"):
        archive.write(runtime / name, name)
    for name in ("_bz2", "_ctypes", "_decimal", "_elementtree", "_hashlib", "_lzma",
                 "_queue", "_socket", "_ssl", "_uuid", "_wmi", "_zoneinfo", "_zstd",
                 "pyexpat", "select", "unicodedata"):
        archive.write(runtime / "DLLs" / (name + ".pyd"), name + ".pyd")
    for name in ("libcrypto-3-x64.dll", "libffi-8.dll", "libssl-3-x64.dll", "zlib1.dll"):
        archive.write(runtime / "DLLs" / name, name)

    # Use the actual .py files, never a developer's .pyc with embedded source paths.
    lib = runtime / "Lib"
    standard = io.BytesIO()
    with zipfile.ZipFile(standard, "w", zipfile.ZIP_DEFLATED) as pyzip:
        for source in sorted(lib.rglob("*.py")):
            path = source.relative_to(lib)
            if len(path.parts) > 1 and path.parts[0] not in {
                "collections", "compression", "concurrent", "ctypes", "email", "encodings",
                "html", "http", "importlib", "json", "logging", "pathlib", "re", "string",
                "sysconfig", "tomllib", "urllib", "xml", "xmlrpc", "zipfile", "zoneinfo",
            }:
                continue
            if path.name in {"__hello__.py", "antigravity.py", "this.py", "turtle.py"}:
                continue
            if {"tests", "test", "__pycache__"}.isdisjoint(path.parts):
                pyzip.write(source, path)
    archive.writestr("python314.zip", standard.getvalue(), zipfile.ZIP_STORED)
    archive.writestr("python314._pth", "python314.zip\n.\npackages\n")


def packages(archive):
    site = ROOT / ".venv/Lib/site-packages"
    for name in PY_PACKAGES:
        for source in sorted((site / name).rglob("*.py")):
            rel = source.relative_to(site)
            if {"tests", "test", "__pycache__"}.isdisjoint(rel.parts):
                archive.write(source, "packages/" + rel.as_posix())
        (dist_info,) = site.glob(f"{name}-*.dist-info")
        for file in sorted(dist_info.rglob("*")):
            if file.is_file() and file.name.startswith(("LICENSE", "NOTICE", "COPYING")):
                archive.write(file, "packages/" + file.relative_to(site).as_posix())
        if name == "fake_useragent":
            archive.write(dist_info / "METADATA", f"packages/{dist_info.name}/METADATA")
    for data in ("fake_useragent/data/browsers.jsonl", "certifi/cacert.pem"):
        archive.write(site / data, "packages/" + data)


def assets(archive, modules):
    static = ROOT / "jwxt/web/static"
    index = (static / "index.html").read_text(encoding="utf-8")
    archive.writestr("jwxt/web/static/index.html", index)
    links = re.findall(r'(?:href|src)="\./(assets/[^"]+)"', index)
    if not any(link.endswith(".js") for link in links):
        raise ValueError("Build the frontend first with bun run build")
    for link in links:
        if not (static / link).is_file():
            raise FileNotFoundError(link)
    planner = ROOT / "frontend/src/features/smart/planner.wasm"
    kernels = list((static / "assets").glob("planner-*.wasm"))
    if len(kernels) != 1 or kernels[0].read_bytes() != planner.read_bytes():
        raise ValueError("Missing or stale planner.wasm. Rebuild the UI with bun run build.")
    for file in sorted((static / "assets").iterdir()):
        if not re.fullmatch(r"[\w.-]+-[\w-]{8,}\.(?:m?js|css|ttf|woff2?|svg|png|webp|wasm|bcmap|pfb|otf)", file.name):
            raise ValueError(f"Unexpected generated asset: {file.name}")
        archive.write(file, "jwxt/web/static/assets/" + file.name)
    dependencies = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["dependencies"]
    for name in sorted(set(dependencies) | {"tailwindcss", "scheduler", "dompurify", "marked", "pdfjs-dist"}):
        if not re.fullmatch(r"(?:@[\w-]+/)?[\w.-]+", name) or name in {".", ".."}:
            raise ValueError(f"Unexpected dependency: {name}")
        for file in sorted((modules / name).glob("LICENSE*")):
            if file.is_file() and file.suffix.lower() in {"", ".md", ".txt"}:
                archive.write(file, f"licenses/{name}/{file.name}")


def bundle(work, runtime, modules):
    with zipfile.ZipFile(work / "app.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        for name in [NAME, *WEBVIEW, "WebView2Loader.dll", "WebView2-LICENSE.txt",
                     "WebView2-NOTICE.txt"]:
            archive.write(work / name, name)
        archive.write(DESKTOP / "App.config", NAME + ".config")
        runtime_files(archive, runtime)
        packages(archive)
        assets(archive, modules)
        archive.write(DESKTOP / "service.py", "service.py")
        for name in ["__init__", "core", "web/__init__", "web/grab", "web/grades",
                     "web/schedule", "web/server", "web/service", "web/term", "web/handbook",
                     "web/smart_read", "web/plan_files", "web/affairs", "web/affairs_personal", "web/award_lookup",
                     "web/cas_client", "web/session_store", "web/awards", "web/ai_chat", "web/chat_response",
                     "web/assistant", "web/ehall_catalog", "web/yzt_ai", "web/campus", "web/campus_data", "web/campus_growth", "web/campus_source"]:
            path = "jwxt/" + name + ".py"
            archive.write(ROOT / path, path)


def audit(archive):
    if len(archive.namelist()) != len(set(archive.namelist())):
        raise ValueError("Duplicate entry in desktop archive")
    forbidden = re.compile(
        r"(^|/)(?:\.git|\.venv|__pycache__|\.jwxt_credentials[^/]*|node_modules|docs|tests?)(?:/|$)"
        r"|\.(?:pyc|pyo|har|log|map|pdb|bak)$", re.I
    )
    private = {
        path.lower().encode(encoding)
        for root in (Path.home(), ROOT)
        for path in (str(root), root.as_posix(), str(root).replace("\\", "\\\\"))
        for encoding in ("utf-8", "utf-16le")
    }
    for entry in archive.namelist():
        data = archive.read(entry)
        if forbidden.search(entry) or ".." in Path(entry).parts or Path(entry).is_absolute():
            raise ValueError(f"Disallowed archive path: {entry}")
        lower = data.lower()
        if any(path in lower for path in private):
            raise ValueError(f"Private local path found in: {entry}")
        if entry.endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(data)) as nested:
                audit(nested)


def verify_version():
    product = (DESKTOP / "Product.cs").read_text(encoding="utf-8-sig")
    manifest = (DESKTOP / "App.manifest").read_text(encoding="utf-8-sig")
    for key in ("AssemblyVersion", "AssemblyFileVersion"):
        if f'{key}("{VERSION}.0")' not in product:
            raise ValueError(f"{key} does not match the desktop release")
    if (f'AssemblyInformationalVersion("{VERSION}")' not in product or
            f'version="{VERSION}.0"' not in manifest):
        raise ValueError("Desktop product or manifest version mismatch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, default=ROOT.parent / "work/desktop")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    parser.add_argument("--runtime", type=Path, default=ROOT / ".runtime")
    parser.add_argument("--node-modules", type=Path, default=ROOT / "node_modules")
    args = parser.parse_args()
    verify_version()
    work = args.work.resolve()
    work.mkdir(exist_ok=True, parents=True)
    output = args.output.resolve() / RELEASE
    if output == work / NAME:
        raise ValueError("Choose an output directory different from --work")
    print("Preparing WebView2 and icon...", flush=True)
    sdk(work)
    run([CSC, "/nologo", "/target:exe", "/r:System.Drawing.dll", "/codepage:65001",
         f"/out:{work / 'IconBuilder.exe'}", DESKTOP / "IconBuilder.cs"])
    run([work / "IconBuilder.exe", work / "app.ico"])
    run([CSC, "/nologo", "/target:exe", "/codepage:65001",
         f"/out:{work / 'WatchStateTests.exe'}", DESKTOP / "WatchState.cs", DESKTOP / "WatchStateTests.cs"])
    run([work / "WatchStateTests.exe"])
    compile_shell(work, work / NAME, "Window.cs", DESKTOP / "WatchState.cs",
                  *(f"/r:{work / file}" for file in WEBVIEW))
    print("Packing desktop runtime...", flush=True)
    modules = args.node_modules.resolve()
    alternate = work.parent / "frontend-deps/node_modules"
    if not (modules / "react").is_dir() and (alternate / "react").is_dir():
        modules = alternate
    bundle(work, args.runtime.resolve(), modules)
    with zipfile.ZipFile(work / "app.zip") as archive:
        audit(archive)
    with tempfile.TemporaryDirectory(dir=work) as temp:
        launcher = Path(temp) / NAME
        compile_shell(work, launcher, "Launcher.cs", "/r:System.IO.Compression.dll",
                      "/r:System.IO.Compression.FileSystem.dll", f"/resource:{work / 'app.zip'},app.zip")
        print("Running offline self-test...", flush=True)
        environment = dict(os.environ, TEMP=temp, TMP=temp)
        result = subprocess.run([launcher, "--self-test"], env=environment, timeout=60,
                                capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        print(result.stdout.decode("ascii", "replace").strip())
        if result.returncode or any(Path(temp).glob("ZJNU-*")):
            print(result.stderr.decode("mbcs", "replace"), file=sys.stderr)
            raise RuntimeError(f"Desktop self-test failed (exit {result.returncode})")
        output.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(launcher, output)
    print(output)
    print("SHA256", hashlib.sha256(output.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()

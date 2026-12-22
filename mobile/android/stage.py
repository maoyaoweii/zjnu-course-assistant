"""Stage only distributable sources and assets, never workspace or account state."""

from pathlib import Path
import json
import re
import shutil
import sys
import sysconfig
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SITE = Path(sysconfig.get_path("purelib"))
PACKAGES = ("certifi", "charset_normalizer", "fake_useragent", "idna", "pyasn1", "requests", "rsa", "urllib3")


def stage(work):
    if sys.version_info[:2] != (3, 14):
        raise RuntimeError("Run with the project's Python 3.14 environment")
    dest = work / "python"
    work.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        tree = Path(tmp) / "python"

        def include(base, rel):
            source = base / rel
            if not source.resolve().is_relative_to(base.resolve()) or not source.is_file():
                raise ValueError(rel)
            target = tree / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)

        for package in PACKAGES:
            include(SITE, Path(package, "__init__.py"))
            for source in (SITE / package).rglob("*.py"):
                include(SITE, source.relative_to(SITE))
            for metadata in SITE.glob(f"{package}-*.dist-info/METADATA"):
                include(SITE, metadata.relative_to(SITE))
                for item in metadata.parent.rglob("LICENSE*"):
                    if item.is_file():
                        include(SITE, item.relative_to(SITE))
        include(SITE, Path("certifi/cacert.pem"))
        include(SITE, Path("fake_useragent/data/browsers.jsonl"))
        # Give the zip importer's resource loader an ordinary, importable package.
        (tree / "fake_useragent/data/__init__.py").touch()
        for source in (ROOT / "jwxt").rglob("*.py"):
            include(ROOT, source.relative_to(ROOT))
        web = Path("jwxt/web/static")
        include(ROOT, web / "index.html")
        planner = ROOT / "frontend/src/features/smart/planner.wasm"
        kernels = list((ROOT / web / "assets").glob("planner-*.wasm"))
        if len(kernels) != 1 or kernels[0].read_bytes() != planner.read_bytes():
            raise ValueError("Missing or stale planner.wasm. Rebuild the UI with bun run build.")
        for source in (ROOT / web / "assets").iterdir():
            if source.suffix in {".css", ".js", ".woff2", ".ttf", ".png", ".svg", ".webp", ".woff", ".mjs", ".wasm", ".bcmap", ".pfb", ".otf"}:
                include(ROOT, source.relative_to(ROOT))
        # Retain the browser dependencies' distribution notices with the bundled UI.
        modules = ROOT / "node_modules"
        packages = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["dependencies"]
        for name in sorted(set(packages) | {"tailwindcss", "scheduler", "dompurify", "marked", "pdfjs-dist"}):
            if not re.fullmatch(r"(?:@[\w-]+/)?[\w.-]+", name) or name in {".", ".."}:
                raise ValueError("Invalid frontend dependency name")
            for license_file in sorted((modules / name).glob("LICENSE*")):
                if license_file.is_file() and license_file.suffix.lower() in {"", ".md", ".txt"}:
                    target = tree / "ui_licenses" / name / license_file.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(license_file, target)
        if dest.exists():
            if dest.is_symlink() or dest.is_junction() or dest.resolve().parent != work.resolve():
                raise ValueError(dest)
            shutil.rmtree(dest)
        tree.rename(dest)


if __name__ == "__main__":
    stage(Path(sys.argv[1]).resolve())

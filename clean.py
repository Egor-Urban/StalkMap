# ./clean.py

import argparse
import fnmatch
import shutil
from pathlib import Path

ARTIFACT_DIRS = {
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache",
    ".tox", ".nox", ".hypothesis", ".eggs", "node_modules", ".parcel-cache",
    ".vite", "build", "dist", "coverage", "htmlcov", "logs",
}
ENVIRONMENT_DIRS = {".venv", "venv", "env", ".env"}
ARTIFACT_FILES = {".DS_Store", "Thumbs.db", "desktop.ini", ".coverage"}
ARTIFACT_PATTERNS = ("*.pyc", "*.pyo", "*.log", ".coverage.*", "._*")
DATABASE_PATTERNS = ("*.db", "*.sqlite", "*.sqlite3", "*.db-wal", "*.db-shm", "*.db-journal", "*.sqlite-wal", "*.sqlite-shm", "*.sqlite-journal", "*.sqlite3-wal", "*.sqlite3-shm", "*.sqlite3-journal")



def matches_any(name, patterns):
    for pattern in patterns:
        if fnmatch.fnmatchcase(name, pattern):
            return True

    return False


def is_local_config(name):
    if name == ".env.example" or name.endswith(".example"):
        return False

    return name == ".env" or name.startswith(".env.")


def collect_targets(root, source_only=False):
    targets = []
    for path in sorted(root.iterdir()):
        name = path.name
        if name == ".git":
            continue
        artifact = name in ARTIFACT_DIRS or name.endswith(".egg-info")
        if name in ENVIRONMENT_DIRS and (path / "pyvenv.cfg").is_file():
            artifact = True
        if name in ARTIFACT_FILES or matches_any(name, ARTIFACT_PATTERNS):
            artifact = True
        if source_only and (is_local_config(name) or matches_any(name, DATABASE_PATTERNS)):
            artifact = True
        if artifact:
            targets.append(path)
        elif path.is_dir() and not path.is_symlink():
            targets.extend(collect_targets(path, source_only))

    return targets


def remove_target(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    else:
        shutil.rmtree(path)



def main():
    parser = argparse.ArgumentParser(description="Clearing project")
    parser.add_argument("--dry-run", action="store_true", help="Show del list")
    parser.add_argument("--source-only", action="store_true", help="del local bases and .env-files, save .env.example and Git")
    options = parser.parse_args()
    root = Path(__file__).resolve().parent
    targets = collect_targets(root, options.source_only)
    failures = 0
    for path in targets:
        print(path.relative_to(root))
        if not options.dry_run:
            try:
                remove_target(path)
            except OSError as error:
                failures += 1
                print(f"Cant delete {path.relative_to(root)} - {error}")
    if options.dry_run:
        print(f"Found deleting objects - {len(targets)}")
    else:
        print(f"Deleted objects - {len(targets) - failures}")

    return int(failures > 0)

if __name__ == "__main__":
    raise SystemExit(main())

# ./config.py

import logging
import os
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get("STALKMAP_DB_PATH", str(PROJECT_DIR / "data" / "stalkmap.db"))
LOG_DIRECTORY = str(PROJECT_DIR / "logs")
LOG_LEVEL = logging.INFO

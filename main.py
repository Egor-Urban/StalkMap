# ./main.py

# Version: 1.6.8
# Project: Stalk Map
# Developer: Egor Urban

import os

import uvicorn

from backend.api import create_app
from backend.console import start_console
from logger import setup_logging



def main():
    setup_logging()
    server = None

    def stop_server():
        server.should_exit = True

    def open_console(db):
        start_console(db, stop_server)

    app = create_app(console_start=open_console)
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8080"))
    settings = uvicorn.Config(app, host=host, port=port, log_config=None, proxy_headers=False, limit_concurrency=64, backlog=128, timeout_keep_alive=5, h11_max_incomplete_event_size=16384, server_header=False)
    server = uvicorn.Server(settings)
    server.run()

if __name__ == "__main__":
    main()

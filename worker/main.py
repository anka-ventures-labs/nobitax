"""Deploy entrypoint for `nobitax-jobs` (matches `infra/asus/deploy-dev.sh`).

Supports both:
- `uvicorn main:app --host "$WORKER_HOST" --port "$WORKER_PORT"`
- `python main.py`
"""

from __future__ import annotations

import sys
from pathlib import Path

# Ensure worker/ directory is on sys.path regardless of invocation cwd
_WORKER_DIR = str(Path(__file__).resolve().parent)
if _WORKER_DIR not in sys.path:
    sys.path.insert(0, _WORKER_DIR)

from server import app, create_app, run_server  # noqa: E402

__all__ = ["app", "create_app", "run_server"]

if __name__ == "__main__":
    run_server()

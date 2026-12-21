import re
import shlex
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FILES = ["deploy/backend.Dockerfile", "deploy/frontend.Dockerfile"]
RELEASE = (ROOT / "deploy/release/build-images.sh").read_text()
VERIFIER = "strategy/zkvm/release/linux-amd64/atlas-zkvm"


def test_build_entrypoints():
    compose = (ROOT / "compose.yaml").read_text()
    assert re.findall(r"(?m)^ +dockerfile: (\S+)$", compose) == FILES
    assert re.findall(r'--file "\$repo/([^"]+)"', RELEASE) == FILES
    assert compose.count("context: .\n") == 2
    assert RELEASE.count(' "$repo"\n') == 2
    assert not (ROOT / "Dockerfile").exists()
    assert not (ROOT / "package.sh").exists()
    assert "VITE_TRINE_TEST_PRIVATE_KEY:+blocked" in compose


@pytest.mark.parametrize("name", FILES)
def test_copy_inputs(name):
    source = (ROOT / name).read_text()
    assert "Supervisor/brokerchain-supervisor" not in source
    assert not re.search(r"\|\|\s*true", source)
    inputs = []
    for line in source.splitlines():
        if not line.startswith("COPY ") or line.startswith("COPY --from="):
            continue
        inputs.extend(shlex.split(line)[1:-1])
    assert inputs
    for item in inputs:
        path = (ROOT / item).resolve()
        assert path.is_relative_to(ROOT) and path != ROOT
        if item == VERIFIER and not path.exists():
            # External release prerequisite, deliberately absent from git archives.
            assert f'verifier="$repo/{item}"' in RELEASE
            assert 'if [[ ! -f "$verifier" ]]; then' in RELEASE
            continue
        assert path.exists(), item
    if name == FILES[0]:
        assert {"backend/app", "backend/engine_workers", VERIFIER} <= set(inputs)
        for module in ("_strategy_runtime/__init__.py", "database.py", "background_jobs.py"):
            assert (ROOT / "backend/app" / module).is_file()
        assert "--workers 1 " in source
    else:
        assert {
            "frontend/src",
            "frontend/vite.config.ts",
            "deploy/nginx.conf",
            "deploy/nginx-entrypoint.sh",
        } <= set(inputs)
        assert "RUN npm run build" in source and "COPY --from=build /app/dist " in source
        assert (
            "if (name.endsWith('.wasm')) continue" in (ROOT / "frontend/vite.config.ts").read_text()
        )
        for config in ("deploy/nginx.conf", "deploy/release/nginx-tls.conf.template"):
            assert "proxy_request_buffering off;" in (ROOT / config).read_text()


def test_excluded_local_inputs():
    ignored = set((ROOT / ".dockerignore").read_text().splitlines())
    assert {
        "**/.env",
        "**/.env.*",
        "**/*.key",
        "**/*.pem",
        "**/.data",
        "**/__pycache__",
        "frontend/src/**/*.test.*",
        "backend/tests",
        "backend/.engine-venv",
    } <= ignored

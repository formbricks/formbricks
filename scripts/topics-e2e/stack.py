"""Own an isolated local database, actual Hub API/worker and actual Taxonomy HTTP service.

The only scripted responses are the LLM/embedding provider. No production credentials are inherited.
The supervisor terminates only its children and drops only the database it creates.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit, urlunsplit
from urllib.request import urlopen

from provider import Provider


class ProviderServer(ThreadingHTTPServer):
    # Classification admits32 concurrent originals; the socket backlog must accept that burst.
    request_queue_size = 128
    daemon_threads = True


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hub", type=Path, required=True)
    parser.add_argument("--taxonomy", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--database-url", required=True)
    parser.add_argument("--web-url", default="http://127.0.0.1:3000")
    args = parser.parse_args()
    parts = urlsplit(args.database_url)
    if parts.hostname not in {"127.0.0.1", "localhost"} or parts.scheme not in {"postgres", "postgresql"}:
        raise ValueError("Topics fixtures require an explicitly local PostgreSQL server")
    runtime = args.runtime.resolve()
    runtime.mkdir(parents=True, exist_ok=True)
    (runtime / "ready.json").unlink(missing_ok=True)
    name = "topics_e2e_" + str(os.getpid())
    database = urlunsplit(parts._replace(path="/" + name))
    api_port, taxonomy_port = port(), port()
    provider = ProviderServer(("127.0.0.1", 0), Provider)
    provider.daemon_threads = True
    threading.Thread(target=provider.serve_forever, daemon=True).start()
    hub_url = f"http://127.0.0.1:{api_port}"
    provider_url = f"http://127.0.0.1:{provider.server_port}/v1"
    # Keep system tool locations; never inherit cloud, provider or application credentials.
    env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "LANG", "SYSTEMROOT") if key in os.environ}
    env.update(DATABASE_URL=database, GOOSE_DRIVER="postgres", GOOSE_DBSTRING=database,
        GOEXPERIMENT="jsonv2", GOTOOLCHAIN="local", API_KEY="synthetic-topics-api", PORT=str(api_port),
        HUB_INTERNAL_API_URL=hub_url, HUB_INTERNAL_API_TOKEN="synthetic-topics-internal",
        TAXONOMY_SERVICE_URL=f"http://127.0.0.1:{taxonomy_port}", TAXONOMY_SERVICE_TOKEN="synthetic-topics-compute",
        TAXONOMY_ORGANIZATION_POLICY_URL=args.web_url.rstrip("/") + "/api/v1/hub/taxonomy-policy",
        TAXONOMY_ORGANIZATION_POLICY_TOKEN="synthetic-topics-policy", APP_ENV="test",
        TAXONOMY_LLM_PROVIDER="openai-compatible", TAXONOMY_LLM_MODEL="synthetic-topics",
        TAXONOMY_LLM_BASE_URL=provider_url, TAXONOMY_LLM_API_KEY="synthetic-topics-provider",
        TAXONOMY_LLM_CONTEXT_WINDOW_TOKENS="128000", TAXONOMY_LLM_STRUCTURED_OUTPUT_MODE="json-schema",
        EMBEDDING_PROVIDER="openai", EMBEDDING_PROVIDER_API_KEY="synthetic-topics-provider",
        EMBEDDING_MODEL="text-embedding-3-small", EMBEDDING_RESPONSE_MODEL="text-embedding-3-small",
        EMBEDDING_BASE_URL=provider_url, EMBEDDING_NORMALIZE="true")
    children, logs = [], []
    created = False

    def run(command, cwd):
        with (runtime / "setup.log").open("a") as log:
            subprocess.run(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)

    def spawn(command, cwd, name):
        log = (runtime / (name + ".log")).open("w")
        logs.append(log)
        children.append(subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT))

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        run(["createdb", "--maintenance-db=" + args.database_url, name], runtime)
        created = True
        run(["goose", "-dir", str(args.hub.resolve() / "migrations"), "up"], runtime)
        run(["river", "migrate-up", "--database-url", database], runtime)
        shutil.copyfile(args.hub / "openapi.yaml", runtime / "openapi.yaml")
        for binary, package in (("hub-api", "./cmd/api"), ("hub-worker", "./cmd/worker")):
            target = runtime / binary
            run(["go", "build", "-o", str(target), package], args.hub)
            spawn([str(target)], runtime, binary)
        spawn([str(args.taxonomy.resolve() / ".venv/bin/python"), "-m", "uvicorn", "taxonomy_service.main:app",
            "--host", "127.0.0.1", "--port", str(taxonomy_port)], args.taxonomy, "taxonomy")
        for url in (hub_url + "/health", f"http://127.0.0.1:{taxonomy_port}/health"):
            for _ in range(300):
                if any(child.poll() is not None for child in children):
                    raise RuntimeError("A Topics service exited; inspect owned runtime logs")
                try:
                    with urlopen(url, timeout=1) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(.2)
            else:
                raise RuntimeError("Topics service readiness timed out")
        values = {"HUB_API_URL": hub_url, "HUB_API_KEY": "synthetic-topics-api",
            "TAXONOMY_ORGANIZATION_POLICY_TOKEN": "synthetic-topics-policy", "TOPICS_E2E_REQUIRED": "1"}
        # All values are synthetic and newline-free. CI imports them before the application builds.
        (runtime / "app.env").write_text("".join(key + "=" + value + "\n" for key, value in values.items()))
        (runtime / "ready.json").write_text(json.dumps({"pid": os.getpid(), "database": name, "provider": "synthetic", **values}))
        print("Actual Hub, River and Taxonomy services ready with synthetic provider", flush=True)
        while True:
            if any(child.poll() is not None for child in children):
                raise RuntimeError("A Topics service exited; inspect owned runtime logs")
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        provider.shutdown()
        for log in logs:
            log.close()
        if created:
            run(["dropdb", "--maintenance-db=" + args.database_url, "--force", name], runtime)


if __name__ == "__main__":
    main()

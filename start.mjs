import { spawn, execSync } from "node:child_process";

const isWin = process.platform === "win32";

const backend = spawn(
  "python",
  [
    "-m",
    "uvicorn",
    "app.main:app",
    "--reload",
    "--app-dir",
    "backend",
    "--host",
    "127.0.0.1",
    "--port",
    "8000",
  ],
  { stdio: "inherit" }
);

const frontend = isWin
  ? spawn("cmd.exe", ["/c", "npm", "run", "dev", "--prefix", "frontend"], {
      stdio: "inherit",
    })
  : spawn("npm", ["run", "dev", "--prefix", "frontend"], {
      stdio: "inherit",
    });

function killTree(proc) {
  if (!proc || proc.killed || !proc.pid) return;
  if (isWin) {
    try {
      execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" });
    } catch {
      // process may already have exited
    }
  } else {
    proc.kill("SIGTERM");
  }
}

function shutdown() {
  killTree(backend);
  killTree(frontend);
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

backend.on("exit", (code) => {
  killTree(frontend);
  process.exit(code ?? 0);
});

frontend.on("exit", (code) => {
  killTree(backend);
  process.exit(code ?? 0);
});

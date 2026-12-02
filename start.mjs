import { spawn, execSync } from "node:child_process";

const isWin = process.platform === "win32";
const BACKEND_HEALTH_URL = "http://127.0.0.1:8000/api/health";

let frontend = null;
let exiting = false;

console.log("[saahayak] Starting FastAPI backend on http://127.0.0.1:8000 ...");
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

function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  killTree(frontend);
  killTree(backend);
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

backend.on("exit", (code) => {
  if (!exiting) {
    console.error(`[saahayak] Backend exited with code ${code ?? 0}`);
    shutdown(code ?? 0);
  }
});

async function waitForBackend(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !exiting) {
    try {
      const res = await fetch(BACKEND_HEALTH_URL);
      if (res.ok) {
        return true;
      }
    } catch {
      // Backend still importing packages / binding port
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const ready = await waitForBackend();
if (exiting) process.exit(1);

if (ready) {
  console.log("[saahayak] Backend is ready! Starting Vite frontend on http://127.0.0.1:5173 ...");
} else {
  console.warn("[saahayak] Backend still starting up; launching Vite frontend anyway...");
}

frontend = isWin
  ? spawn("cmd.exe", ["/c", "npm", "run", "dev", "--prefix", "frontend"], {
      stdio: "inherit",
    })
  : spawn("npm", ["run", "dev", "--prefix", "frontend"], {
      stdio: "inherit",
    });

frontend.on("exit", (code) => {
  if (!exiting) {
    shutdown(code ?? 0);
  }
});

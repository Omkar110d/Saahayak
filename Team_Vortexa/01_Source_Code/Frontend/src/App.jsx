import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  LayoutDashboard,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
} from "lucide-react";
import { API_BASE, api } from "./api";
import AuthPage from "./components/AuthPage";
import CitizenPortal from "./components/CitizenPortal";
import LandingPage, { BrandLogo, StatusChip } from "./components/LandingPage";
import OfficerQueue from "./components/OfficerQueue";

const AUTH_STORAGE_KEY = "saahayak_auth";

function getInitialPortalFromPath() {
  if (typeof window === "undefined") return null;
  const p = window.location.pathname.toLowerCase();
  if (p.startsWith("/officer")) return "officer";
  if (p.startsWith("/citizen")) return "citizen";
  return null;
}

function getInitialResetTokenFromQuery() {
  if (typeof window === "undefined") return "";
  try {
    return (new URLSearchParams(window.location.search).get("reset_token") || "").trim();
  } catch {
    return "";
  }
}

export default function App() {
  const [auth, setAuth] = useState(() => {
    try {
      const saved = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (!parsed?.token || !String(parsed.token).startsWith("shk1.")) {
        localStorage.removeItem(AUTH_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });
  const initialPortal = getInitialPortalFromPath();
  const [resetToken, setResetToken] = useState(() => getInitialResetTokenFromQuery());
  const [screen, setScreen] = useState(() =>
    resetToken ? "auth" : auth ? "app" : initialPortal ? "auth" : "landing"
  ); // "landing" | "auth" | "app"
  const [authMode, setAuthMode] = useState(() => (resetToken ? "forgot" : "login"));
  const [authRole, setAuthRole] = useState(() => initialPortal || "citizen");

  const [metadata, setMetadata] = useState(null);
  const [grievances, setGrievances] = useState([]);
  const [observability, setObservability] = useState(null);
  const [scanResult, setScanResult] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [backendError, setBackendError] = useState("");

  const isOfficer = auth?.user?.role === "officer";

  const syncPath = (nextPath) => {
    if (
      typeof window !== "undefined" &&
      (window.location.pathname !== nextPath || window.location.search)
    ) {
      window.history.replaceState(null, "", nextPath);
    }
  };

  const refreshAll = useCallback(async () => {
    try {
      setBackendError("");
      const grievanceParams = {
        viewer_role: auth?.user?.role || "public",
        viewer_email: auth?.user?.email || "",
        viewer_contact: auth?.user?.contact || "",
      };
      const [metaRes, grvRes, obsRes] = await Promise.all([
        api.metadata(),
        api.listGrievances(grievanceParams),
        isOfficer ? api.observabilityTraces() : Promise.resolve(null),
      ]);
      setMetadata(metaRes);
      setGrievances(grvRes.grievances || []);
      if (isOfficer) setObservability(obsRes);
    } catch (err) {
      const target = API_BASE || (typeof window !== "undefined" ? `${window.location.origin}/api` : "http://127.0.0.1:8000");
      setBackendError(
        `Unable to reach backend via ${target} (${err.message}). Make sure you started both servers using "npm run dev" in the project root.`
      );
    }
  }, [auth, isOfficer]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!isOfficer || screen !== "app") return undefined;
    let cancelled = false;
    const runBackgroundScan = async () => {
      try {
        const res = await api.predictiveScan();
        if (cancelled) return;
        const newAlerts = res?.newly_escalated_tickets?.length || 0;
        const newEsc = res?.escalation_tick?.escalations_fired?.length || 0;
        if (newAlerts > 0 || newEsc > 0) {
          setScanResult(res);
          await refreshAll();
        }
      } catch {
        // Ignore transient background scan failure; manual refresh handles retry
      }
    };
    runBackgroundScan();
    const timer = setInterval(runBackgroundScan, 60000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOfficer, screen, refreshAll]);

  useEffect(() => {
    if (!backendError) return undefined;
    const timer = setInterval(() => {
      refreshAll();
    }, 2500);
    return () => clearInterval(timer);
  }, [backendError, refreshAll]);

  const handleAuthenticated = (user, token) => {
    const nextAuth = { user, token };
    setAuth(nextAuth);
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(nextAuth));
    const rolePath = user?.role === "officer" ? "/officer" : "/citizen";
    syncPath(rolePath);
    setScreen("app");
  };

  const handleLogout = () => {
    setAuth(null);
    setObservability(null);
    setScanResult(null);
    localStorage.removeItem(AUTH_STORAGE_KEY);
    syncPath("/");
    setScreen("landing");
  };

  const handleRunSlaScan = async () => {
    setScanning(true);
    try {
      const res = await api.predictiveScan();
      setScanResult(res);
      await refreshAll();
    } catch (err) {
      setBackendError(err.message);
    } finally {
      setScanning(false);
    }
  };

  if (screen === "landing") {
    return (
      <LandingPage
        onNavigateAuth={(mode, role) => {
          setAuthMode(mode);
          setAuthRole(role);
          syncPath(role === "officer" ? "/officer" : "/citizen");
          setScreen("auth");
        }}
      />
    );
  }

  if (screen === "auth") {
    return (
      <AuthPage
        initialMode={authMode}
        initialRole={authRole}
        initialResetToken={resetToken}
        onResetTokenConsumed={() => {
          setResetToken("");
          setAuthMode("login");
          syncPath(authRole === "officer" ? "/officer" : "/citizen");
        }}
        talukas={metadata?.talukas || []}
        onAuthenticated={handleAuthenticated}
        onSwitchPortal={(nextRole) => {
          setAuthRole(nextRole);
          syncPath(nextRole === "officer" ? "/officer" : "/citizen");
        }}
        onBackToLanding={() => {
          syncPath("/");
          setScreen("landing");
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#f7f6f1] text-[#0d2429] flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-[#f7f6f1]/95 backdrop-blur-md border-b border-[#dfe3dc]">
        <div
          className={`${
            isOfficer ? "max-w-7xl mx-auto px-4 sm:px-6 py-3" : "w-full px-4 sm:px-6 py-2.5"
          } flex flex-wrap items-center justify-between gap-3`}
        >
          <button
            type="button"
            onClick={() => {
              syncPath("/");
              setScreen("landing");
            }}
            className="flex items-center gap-3 text-left bg-transparent"
          >
            <BrandLogo />
            <div className="hidden sm:block pl-3 border-l border-[#dfe3dc]">
              <div className="text-xs font-extrabold text-[#0d2429] leading-tight">
                {isOfficer
                  ? auth?.user?.department_id
                    ? `${auth.user.department_name || auth.user.department_id} Console`
                    : "District Officer Oversight"
                  : "Citizen Self-Service"}
              </div>
              <p className="text-[11px] text-[#647478]">
                {isOfficer
                  ? auth?.user?.department_id
                    ? `${auth.user.name} • Scoped to ${auth.user.department_id} & Multi-Dept Cases`
                    : `${auth?.user?.name || "Coordinator"} • All Departments • Nanded`
                  : "Multilingual Civic Assistant & Ticket Tracker • Nanded"}
              </p>
            </div>
          </button>

          {/* Status Chips */}
          <div className="flex flex-wrap items-center gap-2">
            {isOfficer && metadata?.active_policy_version && (
              <StatusChip
                label={`Policy ${metadata.active_policy_version}`}
                status="PASS"
              />
            )}
            {isOfficer && metadata?.clock?.is_simulated && (
              <StatusChip
                label={`Sim Clock ${metadata.clock.effective_date}`}
                status="WARN"
              />
            )}
            {isOfficer ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#0d2429] text-[#d8f27b] px-3 py-1 text-[11px] font-bold">
                <LayoutDashboard className="w-3 h-3" />
                {auth?.user?.department_id
                  ? `${auth.user.department_id} • Officer`
                  : "All Depts Coordinator"}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#edf0e9] border border-[#dfe3dc] text-[#28645b] px-3 py-1 text-[11px] font-bold">
                <MessageSquarePlus className="w-3 h-3" />
                Citizen Portal
              </span>
            )}
          </div>

          {/* Actions + User Logout */}
          <div className="flex items-center gap-2">
            {isOfficer && (
              <button
                type="button"
                disabled={scanning}
                onClick={handleRunSlaScan}
                className="btn-pill btn-dark px-3.5 py-2 text-xs disabled:opacity-50"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-[#d8f27b]" />
                <span>{scanning ? "Scanning..." : "Run SLA Scan"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={refreshAll}
              title="Refresh Data"
              className="w-9 h-9 rounded-full border border-[#cfd6cf] bg-white hover:border-[#0d2429] grid place-items-center text-[#0d2429] transition"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title={`Sign Out (${auth?.user?.name || "User"})`}
              className="btn-pill btn-ghost px-3.5 py-2 text-xs"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={
          isOfficer
            ? "max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex-1 space-y-4"
            : "w-full flex-1 flex flex-col"
        }
      >
        {backendError && (
          <div className={isOfficer ? "" : "px-4 sm:px-6 pt-3"}>
            <div className="p-3.5 rounded-2xl bg-[#fdeaea] border border-[#f2b8b5] text-xs font-semibold text-[#7f1d1d]">
              {backendError}
            </div>
          </div>
        )}

        {scanResult && (
          <div className="p-4 card-paper text-xs text-[#0d2429] flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-[#28645b]">Proactive SLA Scan Complete:</strong> Scanned{" "}
              {scanResult.scanned_count} active ticket(s) —{" "}
              <strong>{scanResult.at_risk_count}</strong> at risk (&ge;75% SLA),{" "}
              <strong>{scanResult.newly_escalated_tickets.length}</strong> escalated,{" "}
              <strong>{scanResult.recurring_hotspots?.length || 0}</strong> hotspot(s).
            </div>
            <button
              type="button"
              onClick={() => setScanResult(null)}
              className="btn-pill btn-ghost px-3 py-1 text-[11px]"
            >
              Dismiss
            </button>
          </div>
        )}

        {!isOfficer && (
          <CitizenPortal
            user={auth?.user}
            metadata={metadata}
            grievances={grievances}
            onDataChanged={refreshAll}
          />
        )}
        {isOfficer && (
          <OfficerQueue
            user={auth?.user}
            grievances={grievances}
            departments={metadata?.departments || []}
            talukas={metadata?.talukas || []}
            observability={observability}
            onDataChanged={refreshAll}
          />
        )}
      </main>
    </div>
  );
}

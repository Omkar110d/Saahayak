import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  LayoutDashboard,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { API_BASE, api } from "./api";
import AuthPage from "./components/AuthPage";
import CitizenPortal from "./components/CitizenPortal";
import LandingPage from "./components/LandingPage";
import ObservabilityExplorer from "./components/ObservabilityExplorer";
import OfficerQueue from "./components/OfficerQueue";

const AUTH_STORAGE_KEY = "saahayak_auth";

function getInitialPortalFromPath() {
  if (typeof window === "undefined") return null;
  const p = window.location.pathname.toLowerCase();
  if (p.startsWith("/officer")) return "officer";
  if (p.startsWith("/citizen")) return "citizen";
  return null;
}

export default function App() {
  const [auth, setAuth] = useState(() => {
    try {
      const saved = localStorage.getItem(AUTH_STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const initialPortal = getInitialPortalFromPath();
  const [screen, setScreen] = useState(() =>
    auth ? "app" : initialPortal ? "auth" : "landing"
  ); // "landing" | "auth" | "app"
  const [authMode, setAuthMode] = useState("login");
  const [authRole, setAuthRole] = useState(() => initialPortal || "citizen");

  const [activeView, setActiveView] = useState(() =>
    auth?.user?.role === "officer" ? "officer" : "citizen"
  );
  const [metadata, setMetadata] = useState(null);
  const [grievances, setGrievances] = useState([]);
  const [observability, setObservability] = useState(null);
  const [scanResult, setScanResult] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [backendError, setBackendError] = useState("");

  const isOfficer = auth?.user?.role === "officer";

  const syncPath = (nextPath) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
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
        metadata ? Promise.resolve(metadata) : api.metadata(),
        api.listGrievances(grievanceParams),
        isOfficer ? api.observabilityTraces() : Promise.resolve(null),
      ]);
      if (!metadata) setMetadata(metaRes);
      setGrievances(grvRes.grievances || []);
      if (isOfficer) setObservability(obsRes);
    } catch (err) {
      const target = API_BASE || (typeof window !== "undefined" ? `${window.location.origin}/api` : "http://127.0.0.1:8000");
      setBackendError(
        `Unable to reach backend via ${target} (${err.message}). Make sure you started both servers using "npm run dev" in the project root.`
      );
    }
  }, [metadata, auth, isOfficer]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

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
    setActiveView(user?.role === "officer" ? "officer" : "citizen");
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
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Navigation Bar (Role-Isolated) */}
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              syncPath("/");
              setScreen("landing");
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <div
              className={`w-9 h-9 rounded-xl text-white flex items-center justify-center shadow-sm ${
                isOfficer ? "bg-amber-600" : "bg-indigo-600"
              }`}
            >
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold text-slate-900 leading-tight">
                Saahayak {isOfficer ? "• Officer Portal" : "• Citizen Portal"}
              </h1>
              <p className="text-[11px] text-slate-500">
                {isOfficer
                  ? "District Triage, Policy Audit & Observability Console • Nanded"
                  : "Multilingual Civic Grievance Assistant & Ticket Tracker • Nanded"}
              </p>
            </div>
          </button>

          {/* Role-Specific Navigation */}
          {isOfficer ? (
            <nav className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
              <NavTab
                active={activeView !== "observability"}
                onClick={() => setActiveView("officer")}
                icon={<LayoutDashboard className="w-4 h-4" />}
                label="Officer Command Centre"
              />
              <NavTab
                active={activeView === "observability"}
                onClick={() => setActiveView("observability")}
                icon={<Activity className="w-4 h-4" />}
                label="Observability & Trace Explorer"
              />
            </nav>
          ) : (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-semibold text-indigo-700">
              <MessageSquarePlus className="w-4 h-4" />
              <span>Citizen Grievance Chatbot &amp; My Tickets</span>
            </div>
          )}

          {/* Actions + User Logout */}
          <div className="flex items-center gap-2">
            {isOfficer && (
              <button
                type="button"
                disabled={scanning}
                onClick={handleRunSlaScan}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold shadow-sm transition disabled:opacity-50"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{scanning ? "Scanning..." : "Run Proactive SLA Scan"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={refreshAll}
              title="Refresh Data"
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title={`Sign Out (${auth?.user?.name || "User"})`}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 text-xs font-medium text-slate-700 transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex-1 space-y-4">
        {backendError && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {backendError}
          </div>
        )}

        {scanResult && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong>Proactive SLA &amp; Hotspot Scan Complete:</strong> Scanned{" "}
              {scanResult.scanned_count} active ticket(s) —{" "}
              <strong>{scanResult.at_risk_count}</strong> at SLA breach risk (&ge;75%
              threshold),{" "}
              <strong>{scanResult.newly_escalated_tickets.length}</strong> newly
              escalated, and{" "}
              <strong>{scanResult.recurring_hotspots?.length || 0}</strong>{" "}
              recurring hotspot(s) detected.
            </div>
            <button
              type="button"
              onClick={() => setScanResult(null)}
              className="text-amber-700 hover:underline font-medium"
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
        {isOfficer && activeView !== "observability" && (
          <OfficerQueue
            user={auth?.user}
            grievances={grievances}
            departments={metadata?.departments || []}
            talukas={metadata?.talukas || []}
            observability={observability}
            onDataChanged={refreshAll}
          />
        )}
        {isOfficer && activeView === "observability" && (
          <ObservabilityExplorer observability={observability} />
        )}
      </main>
    </div>
  );
}

function NavTab({ active, onClick, icon, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
        active
          ? "bg-white text-indigo-700 shadow-sm"
          : "text-slate-600 hover:text-slate-900"
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

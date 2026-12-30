import React, { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Building2, Lock, Mail, MapPin, Phone, ShieldCheck, User } from "lucide-react";
import { api } from "../api";
import { BrandLogo, StatusChip } from "./LandingPage";

export default function AuthPage({
  initialMode = "login",
  initialRole = "citizen",
  talukas = [],
  onAuthenticated,
  onSwitchPortal,
  onBackToLanding,
}) {
  const [role, setRole] = useState(initialRole); // "citizen" | "officer"
  const [mode, setMode] = useState(() =>
    initialRole === "officer" ? "login" : initialMode
  ); // "login" | "signup" (citizen only)
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contact, setContact] = useState("");
  const [taluka, setTaluka] = useState("Ardhapur");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [demoLoadingDept, setDemoLoadingDept] = useState(null);
  const [demoOfficers, setDemoOfficers] = useState([]);
  const [deptSearch, setDeptSearch] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setMode(role === "officer" ? "login" : initialMode);
  }, [initialMode, role]);

  useEffect(() => {
    setRole(initialRole);
    if (initialRole === "officer") {
      setMode("login");
    }
    setError("");
  }, [initialRole]);

  const isOfficer = role === "officer";
  const activeMode = isOfficer ? "login" : mode;

  useEffect(() => {
    if (!isOfficer) return undefined;
    let cancelled = false;
    api
      .demoOfficers()
      .then((res) => {
        if (!cancelled && Array.isArray(res?.officers)) {
          setDemoOfficers(res.officers);
        }
      })
      .catch(() => {
        // Silent if offline; manual email/password remains usable
      });
    return () => {
      cancelled = true;
    };
  }, [isOfficer]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const cleanEmail = email.trim();
      const res =
        activeMode === "signup"
          ? await api.signup({
              name: name.trim(),
              email: cleanEmail,
              contact,
              password,
              role: "citizen",
              taluka,
            })
          : await api.login({ email: cleanEmail, password, expected_role: role });
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDemoOfficerLogin = async (officer) => {
    setError("");
    const tag = officer.department_id || "ALL";
    setDemoLoadingDept(tag);
    try {
      const res = await api.demoLogin("officer", officer.department_id || "ALL");
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err.message || "Could not sign in as demo officer.");
    } finally {
      setDemoLoadingDept(null);
    }
  };

  const handlePortalSwitch = () => {
    const nextRole = isOfficer ? "citizen" : "officer";
    setRole(nextRole);
    setMode("login");
    setError("");
    if (onSwitchPortal) onSwitchPortal(nextRole);
  };

  return (
    <div className="min-h-screen bg-[#f7f6f1] text-[#0d2429] flex flex-col justify-center items-center px-4 py-10 relative overflow-hidden">
      <div
        className="absolute w-[680px] h-[680px] -top-56 -right-44 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle, rgba(216, 242, 123, 0.36) 0%, rgba(247, 246, 241, 0) 68%)",
        }}
      />

      <div
        className={`w-full relative z-10 space-y-5 ${
          isOfficer && demoOfficers.length > 0 ? "max-w-xl" : isOfficer ? "max-w-lg" : "max-w-md"
        }`}
      >
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToLanding}
            className="btn-pill btn-ghost px-4 py-2 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Saahayak</span>
          </button>
          <BrandLogo />
        </div>

        <div className="bg-white border border-[#dfe3dc] rounded-[26px] shadow-[0_24px_60px_rgba(13,36,41,0.1)] p-6 sm:p-8 space-y-6">
          {/* Dedicated Portal Header */}
          <div className="space-y-3">
            <StatusChip
              label={isOfficer ? "Authorized Officer Sign In" : "Citizen Self-Service"}
              status={isOfficer ? "WARN" : "PASS"}
            />

            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-[14px] bg-[#0d2429] text-[#d8f27b] grid place-items-center shrink-0">
                {isOfficer ? <Lock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
              </div>
              <div>
                <h1 className="text-[22px] font-bold tracking-tight text-[#0d2429] leading-tight">
                  {isOfficer ? "Officer" : "Citizen"}{" "}
                  <em className="font-serif-italic text-[#28645b] font-normal">
                    {isOfficer ? "Command Console" : "Portal"}
                  </em>
                </h1>
                <p className="text-xs text-[#647478] mt-0.5">
                  {isOfficer
                    ? "Sign in with issued department credentials — each department officer sees their own & joint multi-dept cases"
                    : "Voice/text intake, saved drafts & ticket tracker"}
                </p>
              </div>
            </div>
          </div>

          {/* Login / Sign Up Switcher (Citizen Portal Only) */}
          {!isOfficer && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-[#edf0e9] border border-[#dfe3dc]">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setError("");
                }}
                className={`py-2 rounded-full text-xs font-extrabold transition ${
                  activeMode === "login"
                    ? "bg-[#0d2429] text-white shadow-xs"
                    : "text-[#647478] hover:text-[#0d2429]"
                }`}
              >
                Citizen Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("signup");
                  setError("");
                }}
                className={`py-2 rounded-full text-xs font-extrabold transition ${
                  activeMode === "signup"
                    ? "bg-[#0d2429] text-white shadow-xs"
                    : "text-[#647478] hover:text-[#0d2429]"
                }`}
              >
                Citizen Sign Up
              </button>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-[#fdeaea] border border-[#f2b8b5] text-xs font-semibold text-[#7f1d1d]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {activeMode === "signup" && (
              <>
                <div>
                  <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Enter full name"
                      className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                      Phone / Contact
                    </label>
                    <div className="relative">
                      <Phone className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={contact}
                        onChange={(e) => setContact(e.target.value)}
                        placeholder="+91-98..."
                        className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                      Taluka
                    </label>
                    <div className="relative">
                      <MapPin className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <select
                        value={taluka}
                        onChange={(e) => setTaluka(e.target.value)}
                        aria-label="Taluka"
                        className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-2 py-2.5 text-sm text-[#0d2429] focus:outline-none focus:border-[#28645b]"
                      >
                        {(talukas.length > 0
                          ? talukas
                          : ["Nanded", "Ardhapur", "Bhokar", "Kinwat"]
                        ).map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </>
            )}

            <div className="space-y-3.5">
              <div>
                <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                  {isOfficer ? "Official Officer Email" : "Email Address"}
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={isOfficer ? "demo-water@example.invalid" : "citizen@example.com"}
                    className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isOfficer ? "Enter account password" : "Minimum 4 characters"}
                    className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || Boolean(demoLoadingDept)}
              className="btn-pill btn-dark w-full py-3 text-sm disabled:opacity-50 mt-2"
            >
              <span>
                {loading
                  ? "Authenticating..."
                  : activeMode === "login"
                  ? isOfficer
                    ? "Sign In to Officer Command Centre"
                    : "Sign In to Citizen Portal"
                  : "Create Citizen Account"}
              </span>
              <ArrowUpRight className="w-4 h-4 text-[#d8f27b]" />
            </button>
          </form>

          {/* Pre-Provisioned Demo Department Officers (No Self Sign-Up) */}
          {isOfficer && demoOfficers.length > 0 && (
            <div className="pt-4 border-t border-[#dfe3dc] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold tracking-[0.14em] uppercase text-[#28645b]">
                  <Building2 className="w-3.5 h-3.5" />
                  Demo Department Officers ({demoOfficers.length})
                </span>
                <span className="text-[11px] font-mono text-[#647478]">
                  Password: <strong className="text-[#0d2429]">demo1234</strong>
                </span>
              </div>

              {demoOfficers.length > 6 && (
                <input
                  type="text"
                  value={deptSearch}
                  onChange={(e) => setDeptSearch(e.target.value)}
                  placeholder="Filter by ID (D001-D020), department name, or @example.invalid email..."
                  className="w-full rounded-xl border border-[#d6dcd3] bg-[#f7f6f1] px-3 py-2 text-xs text-[#0d2429] placeholder:text-[#647478]/70 focus:outline-none focus:border-[#28645b]"
                />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-72 overflow-y-auto pr-1">
                {demoOfficers
                  .filter((off) => {
                    const q = deptSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      String(off.department_id || "ALL").toLowerCase().includes(q) ||
                      String(off.department_name || "").toLowerCase().includes(q) ||
                      String(off.name || "").toLowerCase().includes(q) ||
                      String(off.email || "").toLowerCase().includes(q)
                    );
                  })
                  .map((off) => {
                  const tag = off.department_id || "ALL";
                  const busy = demoLoadingDept === tag;
                  return (
                    <button
                      key={off.email}
                      type="button"
                      disabled={Boolean(demoLoadingDept) || loading}
                      onClick={() => handleDemoOfficerLogin(off)}
                      className="text-left p-3 rounded-2xl border border-[#dfe3dc] bg-[#f7f6f1] hover:bg-[#edf6d4] hover:border-[#b9d95e] transition flex items-start justify-between gap-2 group disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full bg-[#0d2429] text-[#d8f27b] font-mono text-[10px] font-bold shrink-0">
                            {off.department_id || "ALL"}
                          </span>
                          <span className="text-xs font-extrabold text-[#0d2429] truncate">
                            {off.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#28645b] font-semibold truncate mt-1">
                          {off.department_name}
                        </div>
                        <div className="text-[10px] font-mono text-[#647478] truncate mt-0.5">
                          {off.email}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="inline-block px-2 py-0.5 rounded-full bg-white border border-[#dfe3dc] text-[10px] font-bold text-[#0d2429]">
                          {busy ? "..." : `${off.total_visible_count} cases`}
                        </span>
                        {off.multi_dept_count > 0 && (
                          <div className="text-[9.5px] font-bold text-[#28645b] mt-1">
                            {off.multi_dept_count} multi-dept
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Portal Switcher Footer */}
          <div className="pt-4 border-t border-[#dfe3dc] text-center">
            <button
              type="button"
              onClick={handlePortalSwitch}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-[#647478] hover:text-[#28645b] transition"
            >
              <span>
                {isOfficer
                  ? "Citizen reporting an issue? Switch to Citizen Portal"
                  : "Department Officer? Switch to Officer Sign In"}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

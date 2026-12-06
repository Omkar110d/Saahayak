import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Lock,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  User,
} from "lucide-react";
import { api } from "../api";

export default function AuthPage({
  initialMode = "login",
  initialRole = "citizen",
  talukas = [],
  onAuthenticated,
  onSwitchPortal,
  onBackToLanding,
}) {
  const [mode, setMode] = useState(initialMode); // "login" | "signup"
  const [role, setRole] = useState(initialRole); // "citizen" | "officer"
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contact, setContact] = useState("");
  const [taluka, setTaluka] = useState("Ardhapur");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    setRole(initialRole);
    setError("");
  }, [initialRole]);

  const isOfficer = role === "officer";

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res =
        mode === "signup"
          ? await api.signup({
              name,
              email,
              contact,
              password,
              role,
              taluka,
            })
          : await api.login({ email, password, expected_role: role });
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center px-4 py-10 relative">
      <div
        className={`absolute inset-0 pointer-events-none ${
          isOfficer
            ? "bg-[radial-gradient(circle_at_top,_rgba(217,119,6,0.16),_transparent_55%)]"
            : "bg-[radial-gradient(circle_at_top,_rgba(79,70,229,0.20),_transparent_55%)]"
        }`}
      />

      <div className="w-full max-w-md relative z-10 space-y-5">
        <button
          type="button"
          onClick={onBackToLanding}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Saahayak Home
        </button>

        <div
          className={`bg-slate-900 border rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6 ${
            isOfficer ? "border-amber-500/30" : "border-slate-800"
          }`}
        >
          {/* Dedicated Portal Header */}
          <div className="space-y-2.5">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider ${
                isOfficer
                  ? "bg-amber-950/70 border border-amber-500/40 text-amber-300"
                  : "bg-indigo-950/80 border border-indigo-500/40 text-indigo-300"
              }`}
            >
              {isOfficer ? <Lock className="w-3 h-3" /> : <User className="w-3 h-3" />}
              {isOfficer ? "Authorized Officer Access" : "Citizen Self-Service"}
            </span>

            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-lg ${
                  isOfficer
                    ? "bg-amber-600 shadow-amber-600/25"
                    : "bg-indigo-600 shadow-indigo-600/30"
                }`}
              >
                {isOfficer ? (
                  <Lock className="w-5 h-5 text-white" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-white" />
                )}
              </div>
              <div>
                <h1 className="text-xl font-bold text-white">
                  {isOfficer ? "Saahayak Officer Portal" : "Saahayak Citizen Portal"}
                </h1>
                <p className="text-xs text-slate-400">
                  {isOfficer
                    ? "Triage queue, policy-gate audit, SLA & trace console"
                    : "File voice/text complaints & track your ticket updates"}
                </p>
              </div>
            </div>
          </div>

          {/* Login / Sign Up Switcher */}
          <div className="grid grid-cols-2 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError("");
              }}
              className={`py-2 rounded-lg text-xs font-semibold transition ${
                mode === "login"
                  ? isOfficer
                    ? "bg-amber-600 text-white"
                    : "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {isOfficer ? "Officer Sign In" : "Citizen Sign In"}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setError("");
              }}
              className={`py-2 rounded-lg text-xs font-semibold transition ${
                mode === "signup"
                  ? isOfficer
                    ? "bg-amber-600 text-white"
                    : "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {isOfficer ? "Officer Sign Up" : "Citizen Sign Up"}
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-700/60 text-xs text-rose-200">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === "signup" && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">
                    {isOfficer ? "Officer Full Name" : "Full Name"}
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={
                        isOfficer ? "e.g., District Duty Officer" : "Enter your full name"
                      }
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      {isOfficer ? "Desk Phone / Ext." : "Phone / Contact"}
                    </label>
                    <div className="relative">
                      <Phone className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={contact}
                        onChange={(e) => setContact(e.target.value)}
                        placeholder="+91-98..."
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      {isOfficer ? "Jurisdiction Taluka" : "Taluka"}
                    </label>
                    <div className="relative">
                      <MapPin className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                      <select
                        value={taluka}
                        onChange={(e) => setTaluka(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-2 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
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

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                {isOfficer ? "Official / Officer Email" : "Email Address"}
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={
                    isOfficer ? "officer@saahayak.local" : "Enter your email address"
                  }
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="password"
                  required
                  minLength={4}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 4 characters"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className={`w-full py-2.5 rounded-xl text-white text-sm font-semibold shadow-lg transition disabled:opacity-50 ${
                isOfficer
                  ? "bg-amber-600 hover:bg-amber-500 shadow-amber-600/25"
                  : "bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/25"
              }`}
            >
              {loading
                ? "Please wait..."
                : mode === "login"
                ? isOfficer
                  ? "Sign In to Officer Command Centre"
                  : "Sign In to Citizen Portal"
                : isOfficer
                ? "Register Officer Account"
                : "Create Citizen Account"}
            </button>
          </form>

          {/* Portal Switcher Footer */}
          <div className="pt-3 border-t border-slate-800 text-center">
            <button
              type="button"
              onClick={handlePortalSwitch}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition"
            >
              <span>
                {isOfficer
                  ? "Citizen reporting an issue? Open Citizen Portal"
                  : "Department Officer? Open Officer Portal Login"}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Building2, Lock, Mail, MapPin, Phone, ShieldCheck, User } from "lucide-react";
import { api } from "../api";
import { BrandLogo, StatusChip } from "./LandingPage";

export default function AuthPage({
  initialMode = "login",
  initialRole = "citizen",
  initialResetToken = "",
  onResetTokenConsumed,
  talukas = [],
  onAuthenticated,
  onSwitchPortal,
  onBackToLanding,
}) {
  const [role, setRole] = useState(initialRole); // "citizen" | "officer"
  const [mode, setMode] = useState(() =>
    initialResetToken ? "forgot" : initialRole === "officer" ? "login" : initialMode
  ); // "login" | "signup" | "forgot"
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contact, setContact] = useState("");
  const [taluka, setTaluka] = useState("Ardhapur");
  const [password, setPassword] = useState("");
  const [signupStep, setSignupStep] = useState("details"); // "details" | "verify"
  const [signupOtp, setSignupOtp] = useState("");
  const [resetStep, setResetStep] = useState(() =>
    initialResetToken ? "verify" : "request"
  ); // "request" | "verify"
  const [verifiedLinkToken, setVerifiedLinkToken] = useState(initialResetToken || "");
  const [verifyingToken, setVerifyingToken] = useState(Boolean(initialResetToken));
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [previewCode, setPreviewCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [demoLoadingDept, setDemoLoadingDept] = useState(null);
  const [demoOfficers, setDemoOfficers] = useState([]);
  const [deptSearch, setDeptSearch] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (initialResetToken) {
      setMode("forgot");
      return;
    }
    setMode(role === "officer" && initialMode === "signup" ? "login" : initialMode);
    setSignupStep("details");
    setSignupOtp("");
  }, [initialMode, role, initialResetToken]);

  useEffect(() => {
    if (initialResetToken) return;
    setRole(initialRole);
    if (initialRole === "officer") {
      setMode("login");
    }
    setSignupStep("details");
    setSignupOtp("");
    setError("");
    setStatusMessage("");
    setPreviewCode("");
  }, [initialRole, initialResetToken]);

  useEffect(() => {
    if (!initialResetToken) {
      setVerifiedLinkToken("");
      setVerifyingToken(false);
      return undefined;
    }
    let cancelled = false;
    setVerifyingToken(true);
    setMode("forgot");
    setResetStep("verify");
    setError("");
    setStatusMessage("");
    api
      .verifyResetToken(initialResetToken)
      .then((res) => {
        if (cancelled) return;
        setVerifiedLinkToken(initialResetToken);
        if (res.email) setEmail(res.email);
        if (res.role === "officer" || res.role === "citizen") setRole(res.role);
        setStatusMessage(
          `Email link verified for ${res.email}. Enter and confirm your new password below.`
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setVerifiedLinkToken("");
        setResetStep("request");
        setError(err.message || "Reset link is invalid or expired.");
      })
      .finally(() => {
        if (!cancelled) setVerifyingToken(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialResetToken]);

  const isOfficer = role === "officer";
  const activeMode = isOfficer && mode === "signup" ? "login" : mode;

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

  const handleRequestSignupOtp = async () => {
    setError("");
    setStatusMessage("");
    setPreviewCode("");
    setLoading(true);
    try {
      const cleanEmail = email.trim();
      const res = await api.requestSignupOtp({
        name: name.trim(),
        email: cleanEmail,
        contact,
        password,
        role: "citizen",
        taluka,
      });
      setStatusMessage(
        res.message ||
          `6-digit verification OTP sent to ${cleanEmail}. Enter it below to finish creating your account.`
      );
      setPreviewCode(res.preview_code || "");
      setSignupStep("verify");
    } catch (err) {
      setError(err.message || "Could not send sign-up verification OTP.");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (activeMode === "signup") {
      if (signupStep === "details") {
        await handleRequestSignupOtp();
        return;
      }
      setError("");
      setStatusMessage("");
      setLoading(true);
      try {
        const res = await api.verifySignupOtp({
          name: name.trim(),
          email: email.trim(),
          contact,
          password,
          role: "citizen",
          taluka,
          otp_code: signupOtp.trim(),
        });
        setSignupStep("details");
        setSignupOtp("");
        setPreviewCode("");
        onAuthenticated(res.user, res.token);
      } catch (err) {
        setError(err.message || "Invalid or expired Sign-Up OTP.");
      } finally {
        setLoading(false);
      }
      return;
    }

    setError("");
    setStatusMessage("");
    setLoading(true);
    try {
      const res = await api.login({
        email: email.trim(),
        password,
        expected_role: role,
      });
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const openForgotPassword = () => {
    setMode("forgot");
    setResetStep("request");
    setVerifiedLinkToken("");
    setResetCode("");
    setNewPassword("");
    setConfirmPassword("");
    setError("");
    setStatusMessage("");
    setPreviewCode("");
  };

  const handleRequestResetCode = async (e) => {
    if (e) e.preventDefault();
    setError("");
    setStatusMessage("");
    setPreviewCode("");
    setVerifiedLinkToken("");
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError("Please enter your registered email address.");
      return;
    }
    setLoading(true);
    try {
      const res = await api.forgotPassword({
        email: cleanEmail,
        expected_role: role,
      });
      setStatusMessage(
        res.message ||
          `If an account exists for ${cleanEmail}, a verification email with a Reset Password link and 6-digit OTP has been sent.`
      );
      setPreviewCode(res.preview_code || "");
      setResetStep("verify");
    } catch (err) {
      setError(err.message || "Could not send password reset code.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetPasswordSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setStatusMessage("");
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    setLoading(true);
    try {
      const payload = verifiedLinkToken
        ? {
            reset_token: verifiedLinkToken,
            new_password: newPassword,
          }
        : {
            email: email.trim(),
            code: resetCode.trim(),
            new_password: newPassword,
            expected_role: role,
          };
      const res = await api.resetPassword(payload);
      if (res.email) setEmail(res.email);
      setMode("login");
      setResetStep("request");
      setVerifiedLinkToken("");
      setResetCode("");
      setNewPassword("");
      setConfirmPassword("");
      setPassword("");
      setPreviewCode("");
      if (onResetTokenConsumed) onResetTokenConsumed();
      setStatusMessage(
        res.message ||
          "Password updated successfully. Sign in with your new password."
      );
    } catch (err) {
      setError(err.message || "Could not reset password.");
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
    setResetStep("request");
    setError("");
    setStatusMessage("");
    setPreviewCode("");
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

          {/* Login / Sign Up Switcher (Citizen Portal Only, hidden during Forgot Password) */}
          {!isOfficer && activeMode !== "forgot" && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-[#edf0e9] border border-[#dfe3dc]">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setSignupStep("details");
                  setSignupOtp("");
                  setError("");
                  setStatusMessage("");
                  setPreviewCode("");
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
                  setSignupStep("details");
                  setSignupOtp("");
                  setError("");
                  setStatusMessage("");
                  setPreviewCode("");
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

          {activeMode === "forgot" && (
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[#f7f6f1] border border-[#dfe3dc]">
              <div>
                <div className="text-xs font-extrabold text-[#0d2429]">
                  Forgot Password Recovery
                </div>
                <div className="text-[11px] text-[#647478]">
                  {verifyingToken
                    ? "Verifying your email reset link..."
                    : verifiedLinkToken
                    ? `Email link verified for ${email.trim() || "your account"}`
                    : resetStep === "request"
                    ? "Enter your account email to receive a Reset Link + 6-digit OTP"
                    : `Click the Reset Link in your email or enter the 6-digit OTP sent to ${email.trim()}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setResetStep("request");
                  setVerifiedLinkToken("");
                  setError("");
                  setStatusMessage("");
                  setPreviewCode("");
                  if (onResetTokenConsumed) onResetTokenConsumed();
                }}
                className="text-[11px] font-bold text-[#28645b] hover:text-[#0d2429] inline-flex items-center gap-1 shrink-0"
              >
                <ArrowLeft className="w-3 h-3" />
                <span>Sign In</span>
              </button>
            </div>
          )}

          {statusMessage && (
            <div className="p-3 rounded-xl bg-[#edf6d4] border border-[#b9d95e] text-xs font-semibold text-[#15803d] space-y-1">
              <div>{statusMessage}</div>
              {previewCode && (
                <div className="font-mono text-[11px] text-[#0d2429]">
                  Offline SMTP simulation code: <strong>{previewCode}</strong>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-[#fdeaea] border border-[#f2b8b5] text-xs font-semibold text-[#7f1d1d]">
              {error}
            </div>
          )}

          {activeMode === "forgot" ? (
            resetStep === "request" ? (
              <form onSubmit={handleRequestResetCode} className="space-y-3.5">
                <div>
                  <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                    {isOfficer ? "Official Officer Email" : "Registered Email Address"}
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        isOfficer ? "Enter issued officer email" : "citizen@example.com"
                      }
                      className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                    />
                  </div>
                  {isOfficer && (
                    <p className="text-[11px] text-[#647478] mt-1.5">
                      Synthetic demo accounts (<code>@example.invalid</code>) use{" "}
                      <strong>demo1234</strong> below; issued officer emails receive a 6-digit reset code.
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-pill btn-dark w-full py-3 text-sm disabled:opacity-50"
                >
                  <span>
                    {loading ? "Sending Reset Email..." : "Send Reset Link & 6-Digit OTP"}
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-[#d8f27b]" />
                </button>
              </form>
            ) : (
              <form onSubmit={handleResetPasswordSubmit} className="space-y-3.5">
                {!verifiedLinkToken && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429]">
                      6-Digit OTP Verification Code
                    </label>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleRequestResetCode()}
                      className="text-[11px] font-bold text-[#28645b] hover:text-[#0d2429] hover:underline disabled:opacity-40"
                    >
                      Resend email
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    minLength={4}
                    maxLength={12}
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value)}
                    placeholder="Enter 6-digit OTP code"
                    className="w-full rounded-xl border border-[#d6dcd3] bg-white px-3.5 py-2.5 text-sm font-mono tracking-[0.2em] text-center text-[#0d2429] placeholder:text-[#647478]/60 placeholder:tracking-normal focus:outline-none focus:border-[#28645b]"
                  />
                </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                      New Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Min 4 characters"
                        className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429] mb-1.5">
                      Confirm Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#647478] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className="w-full rounded-xl border border-[#d6dcd3] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#0d2429] placeholder:text-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setResetStep("request");
                      setError("");
                      setStatusMessage("");
                      setPreviewCode("");
                    }}
                    className="text-[11px] font-bold text-[#647478] hover:text-[#0d2429] hover:underline"
                  >
                    Use a different email
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-pill btn-dark w-full py-3 text-sm disabled:opacity-50"
                >
                  <span>
                    {loading ? "Updating Password..." : "Reset Password & Return to Sign In"}
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-[#d8f27b]" />
                </button>
              </form>
            )
          ) : activeMode === "signup" && signupStep === "verify" ? (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[#f7f6f1] border border-[#dfe3dc]">
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-[#0d2429]">
                  Verify Email to Complete Sign Up
                </div>
                <div className="text-[11px] text-[#647478] truncate">
                  OTP sent to <strong>{email.trim()}</strong>
                  {contact.trim() ? ` & SMS (${contact.trim()})` : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSignupStep("details");
                  setSignupOtp("");
                  setError("");
                  setStatusMessage("");
                  setPreviewCode("");
                }}
                className="text-[11px] font-bold text-[#28645b] hover:text-[#0d2429] hover:underline shrink-0"
              >
                Edit details
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429]">
                  6-Digit Sign-Up OTP Code
                </label>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleRequestSignupOtp}
                  className="text-[11px] font-bold text-[#28645b] hover:text-[#0d2429] hover:underline disabled:opacity-40"
                >
                  Resend OTP
                </button>
              </div>
              <input
                type="text"
                required
                minLength={4}
                maxLength={12}
                value={signupOtp}
                onChange={(e) => setSignupOtp(e.target.value)}
                placeholder="Enter 6-digit OTP code"
                className="w-full rounded-xl border border-[#d6dcd3] bg-white px-3.5 py-2.5 text-sm font-mono tracking-[0.2em] text-center text-[#0d2429] placeholder:text-[#647478]/60 placeholder:tracking-normal focus:outline-none focus:border-[#28645b]"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-pill btn-dark w-full py-3 text-sm disabled:opacity-50 mt-2"
            >
              <span>
                {loading ? "Verifying OTP & Creating Account..." : "Verify OTP & Create Citizen Account"}
              </span>
              <ArrowUpRight className="w-4 h-4 text-[#d8f27b]" />
            </button>
          </form>
          ) : (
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
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[10px] font-extrabold tracking-wider uppercase text-[#0d2429]">
                    Password
                  </label>
                  {activeMode === "login" && (
                    <button
                      type="button"
                      onClick={openForgotPassword}
                      className="text-[11px] font-bold text-[#28645b] hover:text-[#0d2429] hover:underline transition"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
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
                  ? activeMode === "signup"
                    ? "Sending Verification OTP..."
                    : "Authenticating..."
                  : activeMode === "login"
                  ? isOfficer
                    ? "Sign In to Officer Command Centre"
                    : "Sign In to Citizen Portal"
                  : "Send Verification OTP"}
              </span>
              <ArrowUpRight className="w-4 h-4 text-[#d8f27b]" />
            </button>
          </form>
          )}

          {/* Pre-Provisioned Demo Department Officers (No Self Sign-Up) */}
          {isOfficer && activeMode === "login" && demoOfficers.length > 0 && (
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

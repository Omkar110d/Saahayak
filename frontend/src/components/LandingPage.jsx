import React from "react";
import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock,
  FileCheck2,
  Layers,
  Lock,
  Mic,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

const AGENTS = [
  {
    icon: Mic,
    title: "1. Multilingual Intake Agent",
    desc: "Understands Marathi, Hindi, Hinglish, and English via voice or text, extracting structured complaints and asking clarifying questions.",
  },
  {
    icon: FileCheck2,
    title: "2. RAG Case Memory Agent",
    desc: "Searches 800+ historical grievances using FAISS semantic embeddings to surface verified past resolutions.",
  },
  {
    icon: ShieldAlert,
    title: "3. Deterministic Policy Gate",
    desc: "Locks sensitive, bribery, or low-confidence cases to HUMAN_REVIEW with automatic PII redaction and zero auto-rejection.",
  },
  {
    icon: Layers,
    title: "4. Duplicate Clustering Agent",
    desc: "Links related reports within 72 hours into IncidentClusters while preserving every citizen's unique ticket ID.",
  },
  {
    icon: Clock,
    title: "5. Predictive SLA & Hotspot Agent",
    desc: "Uses 80th-percentile historical resolution durations to trigger pre-emptive SLA alerts before deadlines expire.",
  },
  {
    icon: Activity,
    title: "6. Action & Observability Agent",
    desc: "Routes departments, logs immutable AI_SYSTEM audit records, dispatches webhooks, and records Langfuse traces.",
  },
];

export default function LandingPage({ onNavigateAuth }) {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-600/30">
              <ShieldCheck className="w-5 h-5 text-white" />
            </div>
            <div>
              <span className="text-lg font-bold tracking-tight text-white">
                Saahayak
              </span>
              <span className="hidden sm:inline-block ml-2 text-xs text-slate-400">
                Agentic Civic Grievance AI
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => onNavigateAuth("login", "citizen")}
              className="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
            >
              Citizen Sign In
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth("login", "officer")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-500/40 bg-amber-950/30 hover:bg-amber-900/40 text-xs sm:text-sm font-medium text-amber-200 transition"
            >
              <Lock className="w-3.5 h-3.5 text-amber-400" />
              <span>Officer Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth("signup", "citizen")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-indigo-600/25 transition"
            >
              <span>Citizen Sign Up</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1">
        <section className="relative overflow-hidden py-16 sm:py-24 px-4 sm:px-6">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(79,70,229,0.22),_transparent_55%)] pointer-events-none" />
          <div className="max-w-5xl mx-auto text-center relative z-10 space-y-6">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-indigo-950/80 border border-indigo-700/50 text-indigo-300 text-xs font-medium">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Saahayak • Agentic AI Civic Grievance Redressal</span>
            </div>

            <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-white leading-tight">
              From Complaint Intake to{" "}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 via-sky-300 to-emerald-300">
                Policy-Governed Action
              </span>
            </h1>

            <p className="max-w-3xl mx-auto text-base sm:text-lg text-slate-300 leading-relaxed">
              Saahayak understands Marathi, Hindi, Hinglish, and English voice or text
              grievances, retrieves historical precedents, detects duplicate clusters,
              predicts SLA breaches before they happen, and protects sensitive citizens
              under deterministic human-in-the-loop governance.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigateAuth("signup", "citizen")}
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold shadow-xl shadow-indigo-600/30 transition"
              >
                <Bot className="w-4 h-4" />
                <span>Citizen Portal • File Grievance</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigateAuth("login", "officer")}
                className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-amber-100 text-sm font-semibold transition"
              >
                <Lock className="w-4 h-4 text-amber-400" />
                <span>Officer Portal • Command Centre</span>
              </button>
            </div>

            {/* Non-Negotiable Safeguards Strip */}
            <div className="pt-8 grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-4xl mx-auto text-left">
              {[
                "Sensitive cases never auto-close",
                "Zero silent duplicate merges",
                "Citizen confirmation & dispute",
                "Immutable AI_SYSTEM audit trail",
              ].map((rule) => (
                <div
                  key={rule}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs text-slate-300"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{rule}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6 Agentic Capabilities Grid */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-20">
          <div className="text-center mb-10">
            <h2 className="text-2xl font-bold text-white">
              6 Coordinated Agentic Capabilities
            </h2>
            <p className="text-sm text-slate-400 mt-1">
              Built on PostgreSQL (Neon) / SQLite, FAISS vector memory, Gemini Intake, and Langfuse Observability
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {AGENTS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="p-6 rounded-2xl bg-slate-900/70 border border-slate-800 hover:border-indigo-500/50 transition space-y-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-indigo-950 border border-indigo-800/60 flex items-center justify-center text-indigo-400">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-semibold text-white">
                    {item.title}
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}

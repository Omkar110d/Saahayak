import React from "react";
import {
  ArrowRight,
  Check,
  Lock,
  MessageSquare,
  Mic,
  ShieldCheck,
} from "lucide-react";

const PIPELINE_STEPS = [
  {
    num: "01",
    title: "Voice, text & photo intake in your language",
    body: "Citizens speak or write in Marathi, Hindi, Hinglish, or English, or attach site photos. Saahayak transcribes audio, reads back spoken updates with Edge-TTS, checks photos for stock watermarks, blank frames, or AI visuals, and shows an editable confirmation summary before anything is submitted.",
  },
  {
    num: "02",
    title: "Safety & privacy rules checked in code",
    body: "Before any ticket is routed, CategoryMaster rules check if it is sensitive, anonymous, photo-flagged, unmapped, or below 0.85 confidence. Those cases are locked to HUMAN_REVIEW, personal details are redacted on sensitive reports, and auto-rejection is strictly blocked.",
  },
  {
    num: "03",
    title: "Past resolution lookup across 800 cases",
    body: "Each complaint is encoded with multilingual Sentence-Transformers (paraphrase-multilingual-MiniLM-L12-v2) and matched against a local 384-dim FAISS index of 800 Nanded records so officers immediately see relevant precedents.",
  },
  {
    num: "04",
    title: "72-hour duplicate grouping without dropping IDs",
    body: "Similar open complaints (cosine ≥ 0.82) in the same taluka and category within 72 hours are linked into one IncidentCluster—prioritized by severity (50%), affected population (25%), and volume (25%)—while every citizen keeps their own personal tracking ID.",
  },
  {
    num: "05",
    title: "Early SLA delay alerts & hotspot detection",
    body: "Using 80th-percentile (p80) historical resolution times, Saahayak raises pre-emptive warnings once a ticket crosses 75% of its department SLA window and surfaces recurring regional hotspots and congested queues.",
  },
  {
    num: "06",
    title: "Department dispatch, notices & audit trail",
    body: "Tickets are assigned across 20 departments and 30 policy categories, logged under immutable AI_SYSTEM vs. HUMAN_OFFICER audit entries, paired with HTML Email (Nodemailer/SMTP), SMS (Traccar/webhook), work orders, and Langfuse traces.",
  },
];

const CITIZEN_BULLETS = [
  "Record complaints via browser mic (MediaRecorder / Web Speech) or type naturally in Marathi, Hindi, Hinglish, or English",
  "Hear spoken replies back in your language via Microsoft Edge-TTS",
  "Review and edit taluka, category, description, phone, and email before confirming submission",
  "Attach photos with advisory EXIF metadata & Gemini Vision checks—suspicious photos flag for review instead of blocking your complaint",
  "Track status live, receive HTML Email and SMS updates, confirm completed fixes, or dispute poor work to auto-reopen into HUMAN_REVIEW",
];

const OFFICER_BULLETS = [
  "Separate role-isolated login (PBKDF2-SHA256) with whistleblower details automatically masked as [REDACTED - IDENTITY PROTECTED]",
  "Pre-emptive SLA alerts for tickets approaching 75% deadline thresholds, plus recurring taluka hotspot and department bottleneck panels",
  "Filter queues by status, department, taluka, incident cluster ID, or active SLA breach alerts",
  "Confirm AI-linked duplicate clusters for coordinated field action while keeping every citizen's individual GRV-LIVE ticket intact",
  "Inspect past RAG precedents, reassign departments or duty officers, dispatch field work orders (WO-...), and log timestamped actions",
];

export default function LandingPage({ onNavigateAuth }) {
  return (
    <div className="min-h-screen bg-stone-50 text-slate-900 flex flex-col">
      {/* Navigation */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-stone-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-700 flex items-center justify-center text-white">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="leading-tight">
              <span className="text-base font-bold tracking-tight text-slate-900">
                Saahayak
              </span>
              <span className="hidden sm:inline-block ml-2 text-xs text-slate-500">
                Civic Grievance Redressal
              </span>
            </div>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm text-slate-600">
            <a href="#workflow" className="hover:text-slate-900 transition">
              How it works
            </a>
            <a href="#portals" className="hover:text-slate-900 transition">
              Portals
            </a>
            <a href="#reliability" className="hover:text-slate-900 transition">
              Safeguards
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigateAuth("login", "citizen")}
              className="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium text-slate-700 hover:bg-stone-100 transition"
            >
              Citizen Sign In
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth("login", "officer")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100/80 text-xs sm:text-sm font-medium text-amber-900 transition"
            >
              <Lock className="w-3.5 h-3.5 text-amber-700" />
              <span>Officer Login</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth("signup", "citizen")}
              className="hidden sm:inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-sm font-medium transition"
            >
              <span>File Complaint</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-16 sm:pt-16 sm:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <p className="inline-block text-xs font-semibold uppercase tracking-wider text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-3 py-1 rounded-md">
                Nanded District • 16 Talukas • Multilingual Helpdesk
              </p>

              <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-900 leading-[1.15]">
                Report local civic issues in your own language. Track them until fixed.
              </h1>

              <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
                Citizens shouldn’t have to guess government department codes or fill rigid English forms. Speak or write in{" "}
                <span className="text-slate-900 font-medium">
                  Marathi, Hindi, Hinglish, or English
                </span>
                , attach site photos, verify the extracted summary, and let Saahayak handle precedent lookup, duplicate clustering, SLA alerts, and accountable officer routing.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onNavigateAuth("signup", "citizen")}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-sm font-semibold shadow-sm transition"
                >
                  <Mic className="w-4 h-4" />
                  <span>Open Citizen Portal</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateAuth("login", "officer")}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-white hover:bg-stone-100 border border-stone-300 text-slate-800 text-sm font-semibold transition"
                >
                  <Lock className="w-4 h-4 text-amber-700" />
                  <span>Officer Command Centre</span>
                </button>
              </div>

              <div className="pt-3 border-t border-stone-200 flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-600">
                <span>• Zero silent auto-rejection</span>
                <span>• Sensitive cases locked to human review</span>
                <span>• Confirm or dispute any resolution</span>
              </div>
            </div>

            {/* Concrete Sample Walkthrough Card */}
            <div className="lg:col-span-5">
              <div className="bg-white rounded-2xl border border-stone-200 shadow-sm overflow-hidden">
                <div className="px-5 py-3.5 bg-stone-100/80 border-b border-stone-200 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <MessageSquare className="w-3.5 h-3.5 text-indigo-700" />
                    <span>How a submission flows</span>
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono">
                    Sample Preview
                  </span>
                </div>

                <div className="p-5 space-y-4 text-xs">
                  <div className="p-3.5 rounded-xl bg-stone-50 border border-stone-200 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span className="font-medium text-slate-700">
                        1. Citizen Voice + Photo
                      </span>
                      <span>Marathi • street_pipe.jpg</span>
                    </div>
                    <p className="text-slate-800 leading-relaxed">
                      “वझिराबादमध्ये मुख्य पाण्याची पाईपलाईन ३ दिवसांपासून फुटली आहे.”
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl bg-indigo-50/60 border border-indigo-200/70 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-indigo-900">
                        2. Verified Summary &amp; Photo Check
                      </span>
                      <span className="text-emerald-700 font-medium">
                        Confirmed by citizen
                      </span>
                    </div>
                    <p className="text-slate-700">
                      Main water pipeline leak in Vazirabad, Nanded Taluka • Real street photo (EXIF checked)
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-3 rounded-lg border border-stone-200 bg-white">
                      <p className="text-[11px] text-slate-500">RAG &amp; Cluster</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        Linked INC cluster
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        2 nearby reports (72h)
                      </p>
                    </div>
                    <div className="p-3 rounded-lg border border-stone-200 bg-white">
                      <p className="text-[11px] text-slate-500">SLA &amp; Policy</p>
                      <p className="font-semibold text-amber-800 mt-0.5">
                        p80 Early Warning
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Alert at 75% deadline
                      </p>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-stone-100 flex items-center justify-between text-[11px] text-slate-500">
                    <span>Email, SMS &amp; work order logged</span>
                    <span className="font-medium text-slate-700">
                      Citizen can Confirm or Dispute
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Step-by-Step Editorial Workflow (All 6 Agents) */}
        <section
          id="workflow"
          className="bg-white border-y border-stone-200 py-16 px-4 sm:px-6"
        >
          <div className="max-w-6xl mx-auto space-y-10">
            <div className="max-w-2xl">
              <h2 className="text-2xl sm:text-3xl font-bold text-slate-900">
                Six focused steps from intake to closure
              </h2>
              <p className="text-sm sm:text-base text-slate-600 mt-2">
                Instead of letting one black-box prompt guess everything, Saahayak splits intake, retrieval, clustering, safety policy, SLA forecasting, and notifications into six traceable stages.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 border-t border-l border-stone-200">
              {PIPELINE_STEPS.map((step) => (
                <div
                  key={step.num}
                  className="p-6 border-r border-b border-stone-200 bg-white space-y-2.5"
                >
                  <span className="inline-block font-mono text-xs font-semibold text-indigo-700">
                    Step {step.num}
                  </span>
                  <h3 className="text-base font-semibold text-slate-900">
                    {step.title}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {step.body}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Citizen & Officer Portals */}
        <section id="portals" className="max-w-6xl mx-auto px-4 sm:px-6 py-16 space-y-10">
          <div className="max-w-2xl">
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900">
              Separate workspaces for citizens and officers
            </h2>
            <p className="text-sm sm:text-base text-slate-600 mt-2">
              Role-isolated authentication keeps citizen self-service simple while giving district officers the context, alerts, and dispatch tools they actually need.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Citizen Card */}
            <div className="bg-white rounded-2xl border border-stone-200 border-t-4 border-t-indigo-700 p-6 sm:p-7 flex flex-col justify-between space-y-6">
              <div className="space-y-5">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wider text-indigo-700">
                    Citizen Portal
                  </span>
                  <h3 className="text-xl font-bold text-slate-900 mt-1">
                    Speak naturally. Stay in control of your ticket.
                  </h3>
                </div>

                <ul className="space-y-3">
                  {CITIZEN_BULLETS.map((text) => (
                    <li
                      key={text}
                      className="flex items-start gap-2.5 text-sm text-slate-600 leading-relaxed"
                    >
                      <Check className="w-4 h-4 text-indigo-700 shrink-0 mt-1" />
                      <span>{text}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-4 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => onNavigateAuth("signup", "citizen")}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-sm font-medium transition"
                >
                  <span>Go to Citizen Portal</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Officer Card */}
            <div className="bg-white rounded-2xl border border-stone-200 border-t-4 border-t-amber-600 p-6 sm:p-7 flex flex-col justify-between space-y-6">
              <div className="space-y-5">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wider text-amber-800">
                    Officer Command Centre
                  </span>
                  <h3 className="text-xl font-bold text-slate-900 mt-1">
                    Prioritized triage, early delay warnings &amp; field dispatch.
                  </h3>
                </div>

                <ul className="space-y-3">
                  {OFFICER_BULLETS.map((text) => (
                    <li
                      key={text}
                      className="flex items-start gap-2.5 text-sm text-slate-600 leading-relaxed"
                    >
                      <Check className="w-4 h-4 text-amber-700 shrink-0 mt-1" />
                      <span>{text}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-4 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => onNavigateAuth("login", "officer")}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium transition"
                >
                  <Lock className="w-4 h-4" />
                  <span>Open Officer Console</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Safeguards, Fallbacks & Portability */}
        <section
          id="reliability"
          className="bg-white border-t border-stone-200 py-14 px-4 sm:px-6"
        >
          <div className="max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2">
              <h3 className="text-sm font-bold uppercase tracking-wide text-slate-900">
                Policy rules stay deterministic
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                AI confidence never overrides safety checks. Sensitive complaints, whistleblower cases, flagged images, and low-confidence drafts always stop at human review with zero auto-rejection or legal liability claims.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold uppercase tracking-wide text-slate-900">
                Built for unreliable networks
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Runs on Neon Serverless PostgreSQL (with DoH DNS lookup) and switches cleanly to local SQLite mode, backup Gemini models, keyword classification rules, offline FAISS search, and simulated Email/SMS receipts when external services drop.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold uppercase tracking-wide text-slate-900">
                Adaptable via CSV &amp; fully audited
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                All 20 departments, 30 CategoryMaster SLA rules, and 800 historical records load from CSVs so any municipality or campus can deploy without code edits, backed by immutable audit logs and Langfuse execution traces.
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-stone-200 bg-stone-50 py-7 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div>
            <span className="font-semibold text-slate-800">Saahayak</span> — Built with FastAPI, React, Neon PostgreSQL, FAISS, Gemini, Edge-TTS, Nodemailer &amp; Langfuse.
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => onNavigateAuth("signup", "citizen")}
              className="text-indigo-700 hover:underline font-medium"
            >
              Citizen Portal
            </button>
            <button
              type="button"
              onClick={() => onNavigateAuth("login", "officer")}
              className="text-amber-800 hover:underline font-medium"
            >
              Officer Console
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

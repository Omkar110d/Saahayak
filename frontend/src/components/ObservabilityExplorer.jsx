import React, { useState } from "react";
import { Activity, Bot, ExternalLink, Layers, ShieldCheck, Webhook } from "lucide-react";

export default function ObservabilityExplorer({ observability }) {
  const [tab, setTab] = useState("agents");

  const agents = observability?.agents || [];
  const traces = observability?.traces || [];
  const audits = observability?.audit_logs || [];
  const webhooks = observability?.webhook_receipts || [];
  const clusters = observability?.incident_clusters || [];

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Observability &amp; Trace Explorer
            </h2>
            <p className="text-xs text-slate-500">
              Inspect the 6 autonomous agents, step-by-step traces, immutable AI_SYSTEM audit records, webhooks, and incident clusters
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {[
              { id: "agents", label: `6 Agents (${agents.length || 6})`, icon: Bot },
              { id: "traces", label: `Agent Traces (${traces.length})`, icon: Activity },
              { id: "audits", label: `Audit Logs (${audits.length})`, icon: ShieldCheck },
              { id: "webhooks", label: `Webhook Receipts (${webhooks.length})`, icon: Webhook },
              { id: "clusters", label: `Incident Clusters (${clusters.length})`, icon: Layers },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl border transition ${
                    tab === item.id
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {tab === "agents" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {agents.length === 0 ? (
              <EmptyState text="Refresh traces to inspect the 6 registered agents." />
            ) : (
              agents.map((ag) => (
                <div
                  key={ag.agent_id}
                  className="border border-slate-200 rounded-xl p-4 bg-slate-50/60 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold tracking-wide">
                      {ag.agent_id} • {ag.tagline}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">
                      {ag.last_status || "READY"}
                    </span>
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {ag.display_name}
                    </h3>
                    <p className="text-[11px] font-medium text-indigo-700">
                      {ag.capability}
                    </p>
                  </div>
                  <p className="text-slate-600 leading-relaxed">{ag.description}</p>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {(ag.tools || []).map((tool) => (
                      <span
                        key={tool}
                        className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-slate-600"
                      >
                        {tool}
                      </span>
                    ))}
                  </div>
                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
                    <span>Runs: {ag.executions ?? 0}</span>
                    <span>Avg latency: {ag.avg_duration_ms ?? 0} ms</span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "traces" && (
          <div className="space-y-3">
            {traces.length === 0 ? (
              <EmptyState text="No agent trace spans recorded yet." />
            ) : (
              traces.map((tr) => (
                <div
                  key={tr.id}
                  className="border border-slate-200 rounded-xl p-4 bg-slate-50/50 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-indigo-700">
                        {tr.trace_id}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {tr.agent_name}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-200/70 text-slate-700 font-mono">
                        {tr.step_name}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-slate-500">
                      <span>Ticket: {tr.ticket_id}</span>
                      <span>{tr.duration_ms} ms</span>
                      {tr.langfuse_url && (
                        <a
                          href={tr.langfuse_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-600 hover:underline font-medium"
                        >
                          Langfuse <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <pre className="p-2.5 rounded-lg bg-slate-900 text-slate-200 text-[11px] overflow-x-auto max-h-40">
                      {JSON.stringify(tr.input, null, 2)}
                    </pre>
                    <pre className="p-2.5 rounded-lg bg-slate-900 text-emerald-200 text-[11px] overflow-x-auto max-h-40">
                      {JSON.stringify(tr.output, null, 2)}
                    </pre>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "audits" && (
          <div className="space-y-2.5">
            {audits.length === 0 ? (
              <EmptyState text="No audit logs recorded yet." />
            ) : (
              audits.map((a) => (
                <div
                  key={a.id}
                  className="border border-slate-200 rounded-xl p-3.5 text-xs space-y-1 bg-white"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-semibold">
                        {a.actor}
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {a.ticket_id}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                        {a.action_type}
                      </span>
                    </div>
                    <span className="text-slate-500">
                      Model: {a.model} • Conf: {((a.confidence || 0) * 100).toFixed(0)}%
                    </span>
                  </div>
                  <p className="text-slate-700">{a.reasoning}</p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "webhooks" && (
          <div className="space-y-2.5">
            {webhooks.length === 0 ? (
              <EmptyState text="No simulated webhook receipts recorded yet." />
            ) : (
              webhooks.map((w) => (
                <div
                  key={w.id}
                  className="border border-slate-200 rounded-xl p-3.5 text-xs space-y-1.5 bg-slate-50/50"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                        {w.channel}
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {w.webhook_id}
                      </span>
                    </div>
                    <span className="font-mono text-slate-500">{w.ticket_id}</span>
                  </div>
                  <pre className="p-2.5 rounded-lg bg-slate-900 text-emerald-200 text-[11px] overflow-x-auto">
                    {JSON.stringify(w.payload, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "clusters" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {clusters.length === 0 ? (
              <EmptyState text="No incident clusters created yet." />
            ) : (
              clusters.map((cl) => (
                <div
                  key={cl.incident_id}
                  className="border border-slate-200 rounded-xl p-4 bg-white space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-indigo-700">
                      {cl.incident_id}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                      {cl.ticket_count} Ticket(s) • Priority {cl.holistic_priority_score}
                    </span>
                  </div>
                  <p className="text-slate-800 font-medium">{cl.root_summary}</p>
                  <p className="text-slate-500">
                    Taluka: {cl.taluka || "N/A"} • Category: {cl.category_id} • Status: {cl.status}
                  </p>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyState({ text }) {
  return (
    <div className="text-center py-10 text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl">
      {text}
    </div>
  );
}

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
      <div className="bg-white border border-[#dfe3dc] rounded-[24px] p-5 sm:p-6 shadow-[0_8px_24px_rgba(13,36,41,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-lg font-bold text-[#0d2429] tracking-tight">
              Observability &amp; Trace Explorer
            </h2>
            <p className="text-xs text-[#647478]">
              Inspect autonomous agents, step-by-step traces, immutable audit records, webhooks, and incident clusters
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {[
              { id: "agents", label: `Agents (${agents.length || 6})`, icon: Bot },
              { id: "traces", label: `Traces (${traces.length})`, icon: Activity },
              { id: "audits", label: `Audits (${audits.length})`, icon: ShieldCheck },
              { id: "webhooks", label: `Webhooks (${webhooks.length})`, icon: Webhook },
              { id: "clusters", label: `Clusters (${clusters.length})`, icon: Layers },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full text-xs font-extrabold px-3.5 py-1.5 border transition ${
                    tab === item.id
                      ? "bg-[#0d2429] text-white border-[#0d2429]"
                      : "bg-[#f7f6f1] text-[#647478] border-[#dfe3dc] hover:border-[#0d2429] hover:text-[#0d2429]"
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
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {agents.length === 0 ? (
              <EmptyState text="Refresh traces to inspect the registered agents." />
            ) : (
              agents.map((ag) => (
                <div
                  key={ag.agent_id}
                  className="border border-[#dfe3dc] rounded-[20px] p-4 bg-[#f7f6f1] space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#28645b]">
                      {ag.agent_id} • {ag.tagline}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 bg-[#edf6d4] border border-[#cde09b] text-[#0d2429] font-bold text-[10px]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#5a7c18]" />
                      {ag.last_status || "READY"}
                    </span>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#0d2429]">
                      {ag.display_name}
                    </h3>
                    <p className="text-[11px] font-semibold text-[#28645b]">
                      {ag.capability}
                    </p>
                  </div>
                  <p className="text-[#647478] leading-relaxed">{ag.description}</p>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {(ag.tools || []).map((tool) => (
                      <span
                        key={tool}
                        className="px-2 py-0.5 rounded-lg bg-white border border-[#dfe3dc] font-mono text-[10px] text-[#0d2429]"
                      >
                        {tool}
                      </span>
                    ))}
                  </div>
                  <div className="pt-2 border-t border-[#dfe3dc] flex items-center justify-between font-mono text-[11px] text-[#647478]">
                    <span>Runs: {ag.executions ?? 0}</span>
                    <span>Avg: {ag.avg_duration_ms ?? 0} ms</span>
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
                  className="border border-[#dfe3dc] rounded-[20px] p-4 bg-[#f7f6f1] space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-[#28645b]">
                        {tr.trace_id}
                      </span>
                      <span className="font-bold text-[#0d2429]">
                        {tr.agent_name}
                      </span>
                      <span className="v-chip">{tr.step_name}</span>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] text-[#647478]">
                      <span>Ticket: {tr.ticket_id}</span>
                      <span>{tr.duration_ms} ms</span>
                      {tr.langfuse_url && (
                        <a
                          href={tr.langfuse_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#28645b] hover:underline font-bold"
                        >
                          Langfuse <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <pre className="p-3 rounded-xl bg-[#0d2429] text-[#f7f6f1] font-mono text-[11px] overflow-x-auto max-h-40">
                      {JSON.stringify(tr.input, null, 2)}
                    </pre>
                    <pre className="p-3 rounded-xl bg-[#0d2429] text-[#d8f27b] font-mono text-[11px] overflow-x-auto max-h-40">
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
              audits.map((a) => {
                const actorBadgeClass =
                  a.actor === "AI_SYSTEM"
                    ? "bg-[#edf6d4] border-[#cde09b] text-[#0d2429]"
                    : a.actor === "HUMAN_OFFICER"
                    ? "bg-[#e7f1fb] border-[#b6d4f4] text-[#0d2429]"
                    : "bg-white border-[#dfe3dc] text-[#0d2429]";
                return (
                  <div
                    key={a.id}
                    className="border border-[#dfe3dc] rounded-2xl p-3.5 text-xs space-y-1 bg-[#f7f6f1]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 border font-mono font-bold text-[10px] ${actorBadgeClass}`}
                        >
                          {a.actor}
                        </span>
                        <span className="font-mono font-bold text-[#0d2429]">
                          {a.ticket_id || "PRE-TICKET"}
                        </span>
                        <span className="font-mono text-[11px] text-[#647478]">
                          {a.action_type}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[#647478]">
                        Model: {a.model || "n/a"} • Conf:{" "}
                        {a.confidence != null
                          ? `${Math.round(a.confidence * 100)}%`
                          : "n/a"}
                        {a.timestamp
                          ? ` • ${String(a.timestamp).slice(0, 19).replace("T", " ")}`
                          : ""}
                      </span>
                    </div>
                    <p className="text-[#0d2429]">{a.reasoning}</p>
                  </div>
                );
              })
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
                  className="border border-[#dfe3dc] rounded-2xl p-3.5 text-xs space-y-1.5 bg-[#f7f6f1]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 bg-[#edf6d4] border border-[#cde09b] text-[#0d2429] font-bold text-[10px]">
                        {w.channel}
                      </span>
                      <span className="font-mono font-bold text-[#0d2429]">
                        {w.webhook_id}
                      </span>
                    </div>
                    <span className="font-mono text-[#647478]">{w.ticket_id}</span>
                  </div>
                  <pre className="p-3 rounded-xl bg-[#0d2429] text-[#d8f27b] font-mono text-[11px] overflow-x-auto">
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
                  className="border border-[#dfe3dc] rounded-2xl p-4 bg-[#f7f6f1] space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-[#28645b]">
                      {cl.incident_id}
                    </span>
                    <span className="v-chip">
                      {cl.ticket_count} Ticket(s) • Priority {cl.holistic_priority_score}
                    </span>
                  </div>
                  <p className="text-[#0d2429] font-bold">{cl.root_summary}</p>
                  <p className="font-mono text-[11px] text-[#647478]">
                    Taluka: {cl.taluka || "N/A"} • Cat: {cl.category_id} • Status: {cl.status}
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
    <div className="text-center py-10 text-xs font-semibold text-[#647478] border border-dashed border-[#cfd6cf] rounded-2xl bg-[#f7f6f1]">
      {text}
    </div>
  );
}

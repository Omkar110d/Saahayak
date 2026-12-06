import React, { useMemo, useState } from "react";
import {
  AlertOctagon,
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileSearch,
  Layers,
  Lock,
  ShieldAlert,
  Webhook,
  X,
} from "lucide-react";
import { api } from "../api";
import { StatusPill } from "./CitizenPortal";

export default function OfficerQueue({
  user,
  grievances,
  departments = [],
  observability,
  onDataChanged,
}) {
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [departmentFilter, setDepartmentFilter] = useState("ALL");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");
  const [updating, setUpdating] = useState(false);
  const [confirmingClusterId, setConfirmingClusterId] = useState(null);

  const kpis = useMemo(() => {
    const total = grievances.length;
    const autoResolved = grievances.filter(
      (g) => g.status === "Resolved"
    ).length;
    const humanReview = grievances.filter((g) =>
      ["Human Review Required", "DISPUTED_REOPENED"].includes(g.status)
    ).length;
    const slaAlerts = grievances.filter((g) => g.escalation_alert_sent).length;
    return { total, autoResolved, humanReview, slaAlerts };
  }, [grievances]);

  const departmentOptions = useMemo(() => {
    if (departments.length > 0) return departments;
    const seen = new Map();
    grievances.forEach((g) => {
      if (g.department_id && !seen.has(g.department_id)) {
        seen.set(g.department_id, {
          department_id: g.department_id,
          department_name: g.department_name || g.department_id,
        });
      }
    });
    return Array.from(seen.values());
  }, [departments, grievances]);

  const filteredGrievances = useMemo(() => {
    return grievances.filter((g) => {
      if (statusFilter !== "ALL" && g.status !== statusFilter) return false;
      if (departmentFilter !== "ALL" && g.department_id !== departmentFilter)
        return false;
      if (sensitiveOnly && !g.sensitive) return false;
      return true;
    });
  }, [grievances, statusFilter, departmentFilter, sensitiveOnly]);

  const duplicateGroups = useMemo(() => {
    return (observability?.incident_clusters || []).filter(
      (c) => (c.ticket_count || 1) > 1
    );
  }, [observability]);

  const drawerDetails = useMemo(() => {
    if (!selectedTicket) return null;
    const tid = selectedTicket.ticket_id;
    return {
      audits: (observability?.audit_logs || []).filter(
        (a) => a.ticket_id === tid
      ),
      webhooks: (observability?.webhook_receipts || []).filter(
        (w) => w.ticket_id === tid
      ),
      traces: (observability?.traces || [])
        .filter((t) => t.ticket_id === tid)
        .slice()
        .reverse(),
    };
  }, [selectedTicket, observability]);

  const handleConfirmCluster = async (incidentId) => {
    if (!incidentId || confirmingClusterId) return;
    setConfirmingClusterId(incidentId);
    try {
      await api.confirmIncidentCluster(incidentId, {
        officer_name: user?.name || "District Duty Officer",
        notes: "Duplicate group confirmed in Officer Command Centre (individual ticket IDs preserved).",
      });
      await onDataChanged();
    } finally {
      setConfirmingClusterId(null);
    }
  };

  const handleOfficerResolve = async (newStatus) => {
    if (!selectedTicket || updating) return;
    setUpdating(true);
    try {
      const res = await api.officerAction(selectedTicket.ticket_id, {
        status: newStatus,
        resolution_text:
          newStatus === "Resolved"
            ? resolutionNote.trim() ||
              "Verified and resolved by authorized Human Duty Officer."
            : undefined,
        officer_name: user?.name || "District Duty Officer",
        notes:
          resolutionNote.trim() ||
          `Officer transitioned ticket to ${newStatus}.`,
      });
      setSelectedTicket(res.ticket);
      setResolutionNote("");
      await onDataChanged();
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total Grievances"
          value={kpis.total}
          icon={<Layers className="w-5 h-5 text-indigo-600" />}
          accent="border-l-indigo-500"
        />
        <KpiCard
          title="Auto-Resolved"
          value={kpis.autoResolved}
          icon={<CheckCircle2 className="w-5 h-5 text-emerald-600" />}
          accent="border-l-emerald-500"
        />
        <KpiCard
          title="Held in Human Review"
          value={kpis.humanReview}
          icon={<ShieldAlert className="w-5 h-5 text-rose-600" />}
          accent="border-l-rose-500"
        />
        <KpiCard
          title="Proactive SLA Breach Alerts"
          value={kpis.slaAlerts}
          icon={<AlertOctagon className="w-5 h-5 text-amber-600" />}
          accent="border-l-amber-500"
        />
      </div>

      {/* Duplicate Incident Groups & Alerts Strip */}
      {duplicateGroups.length > 0 && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-900">
              <Layers className="w-4 h-4 text-amber-600" />
              AI-Suggested Duplicate Incident Groups ({duplicateGroups.length})
            </div>
            <span className="text-[11px] text-amber-800">
              Individual ticket IDs preserved • Confirm groups below
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {duplicateGroups.map((grp) => (
              <div
                key={grp.incident_id}
                className="bg-white rounded-xl border border-amber-200 p-3 text-xs flex items-start justify-between gap-3"
              >
                <div>
                  <span className="font-mono font-semibold text-indigo-700">
                    {grp.incident_id}
                  </span>
                  <p className="text-slate-800 font-medium mt-0.5">
                    {grp.root_summary}
                  </p>
                  <p className="text-slate-500 mt-0.5">
                    {grp.taluka} • {grp.category_id}
                  </p>
                </div>
                <div className="text-right shrink-0 space-y-1.5">
                  <span className="inline-block px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold">
                    {grp.ticket_count} Tickets
                  </span>
                  <div className="text-[11px] text-slate-600">
                    Priority: <strong>{grp.holistic_priority_score}</strong>
                  </div>
                  {grp.status === "CONFIRMED" ? (
                    <span className="inline-block px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold text-[10px]">
                      Confirmed
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={confirmingClusterId === grp.incident_id}
                      onClick={() => handleConfirmCluster(grp.incident_id)}
                      className="block ml-auto px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-[11px] disabled:opacity-50"
                    >
                      {confirmingClusterId === grp.incident_id
                        ? "Confirming..."
                        : "Confirm Group"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Triage Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Officer Triage Queue
            </h2>
            <p className="text-xs text-slate-500">
              Click any grievance row to inspect Policy Gate reasoning, RAG precedents, Audit Logs, and Traces
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={sensitiveOnly}
                onChange={(e) => setSensitiveOnly(e.target.checked)}
                className="rounded border-slate-300 text-rose-600"
              />
              Sensitive Only
            </label>
            <select
              aria-label="Filter by Department"
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white max-w-[220px]"
            >
              <option value="ALL">All Departments ({grievances.length})</option>
              {departmentOptions.map((d) => {
                const count = grievances.filter(
                  (g) => g.department_id === d.department_id
                ).length;
                return (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_id} • {d.department_name} ({count})
                  </option>
                );
              })}
            </select>
            <select
              aria-label="Filter by Status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
            >
              <option value="ALL">All Statuses</option>
              <option value="Human Review Required">Human Review Required</option>
              <option value="DISPUTED_REOPENED">DISPUTED_REOPENED</option>
              <option value="In Progress">In Progress</option>
              <option value="Resolved">Resolved</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Ticket &amp; Citizen</th>
                <th className="px-4 py-3 text-left">Category &amp; Dept</th>
                <th className="px-4 py-3 text-left">Incident Cluster</th>
                <th className="px-4 py-3 text-left">Holistic Priority</th>
                <th className="px-4 py-3 text-left">Demo SLA Risk</th>
                <th className="px-4 py-3 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filteredGrievances.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-slate-500 text-sm"
                  >
                    No grievances match the current filters.
                  </td>
                </tr>
              ) : (
                filteredGrievances.map((g) => (
                  <tr
                    key={g.ticket_id}
                    onClick={() => setSelectedTicket(g)}
                    className="hover:bg-indigo-50/40 cursor-pointer transition"
                  >
                    <td className="px-4 py-3.5 align-top">
                      <div className="font-mono text-xs font-semibold text-indigo-700">
                        {g.ticket_id}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs">
                        {g.identity_hiding ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                            <Lock className="w-3 h-3" />
                            {g.citizen_name}
                          </span>
                        ) : (
                          <span className="text-slate-700 font-medium">
                            {g.citizen_name || "Anonymous"}
                          </span>
                        )}
                      </div>
                      {g.sensitive && (
                        <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-rose-600 text-white">
                          Sensitive
                        </span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 align-top max-w-xs">
                      <div className="font-medium text-slate-900 text-xs">
                        {g.category_id} • {g.category || "Unmapped"}
                      </div>
                      <div className="text-xs text-slate-500 truncate">
                        {g.description || g.raw_input}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {g.department_name} ({g.taluka || "N/A"})
                      </div>
                    </td>

                    <td className="px-4 py-3.5 align-top">
                      <div className="font-mono text-xs text-slate-700">
                        {g.incident_id || "—"}
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 mt-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          (g.incident_ticket_count || 1) > 1
                            ? "bg-amber-100 text-amber-800 border border-amber-200"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        <Layers className="w-3 h-3" />
                        {g.incident_ticket_count || 1} linked
                      </span>
                    </td>

                    <td className="px-4 py-3.5 align-top">
                      <div className="text-sm font-bold text-slate-900">
                        {g.holistic_priority_score ?? "—"}
                      </div>
                      <span className="text-[11px] text-slate-500">
                        Urgency: {g.urgency}
                      </span>
                    </td>

                    <td className="px-4 py-3.5 align-top">
                      <div className="flex items-center gap-2">
                        <div className="w-16 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              g.escalation_alert_sent
                                ? "bg-amber-500"
                                : "bg-emerald-500"
                            }`}
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round((g.predicted_breach_risk || 0) * 100)
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="text-xs font-medium text-slate-700">
                          {Math.round((g.predicted_breach_risk || 0) * 100)}%
                        </span>
                      </div>
                      {g.escalation_alert_sent && (
                        <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                          <Clock className="w-3 h-3" />
                          BREACH RISK ALERT
                        </span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 align-top">
                      <StatusPill status={g.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-2.5 border-t border-slate-100 bg-slate-50/70 text-[11px] text-slate-500">
          Note: SLA deadlines, risk scores, AI summaries, RAG precedents, and photo assessments are synthetic hackathon demo values &amp; advisory recommendations.
        </div>
      </div>

      {/* Slide-Over Explainability Drawer */}
      {selectedTicket && drawerDetails && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs">
          <div className="w-full max-w-2xl bg-white h-full shadow-2xl overflow-y-auto p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-indigo-700">
                    {selectedTicket.ticket_id}
                  </span>
                  <StatusPill status={selectedTicket.status} />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 mt-1">
                  AI Explainability &amp; Governance Drawer
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Citizen: {selectedTicket.citizen_name} | Contact:{" "}
                  {selectedTicket.citizen_contact}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="p-2 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Policy Gate Explanation */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-600" />
                Policy Gate Decision
              </h4>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 space-y-1">
                <p>
                  <strong>Rule Applied:</strong>{" "}
                  {selectedTicket.policy_gate_reason || "Standard Policy Gate"}
                </p>
                <p>
                  <strong>Assigned Department:</strong>{" "}
                  {selectedTicket.department_name} •{" "}
                  <strong>Assignee:</strong> {selectedTicket.assignee}
                </p>
                <p>
                  <strong>Confidence:</strong>{" "}
                  {((selectedTicket.confidence || 0) * 100).toFixed(0)}% |{" "}
                  <strong>Sensitive:</strong>{" "}
                  {String(selectedTicket.sensitive)} |{" "}
                  <strong>Identity Hiding:</strong>{" "}
                  {String(selectedTicket.identity_hiding)}
                </p>
              </div>
            </section>

            {/* Top-3 Retrieved RAG Historical Precedents */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <FileSearch className="w-4 h-4 text-indigo-600" />
                Top-3 Retrieved RAG Historical Precedents (FAISS)
              </h4>
              {selectedTicket.retrieved_precedents?.length > 0 ? (
                <div className="space-y-2">
                  {selectedTicket.retrieved_precedents.map((p, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl border border-slate-200 bg-white text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-indigo-700">
                          {p.grievance_id} ({p.category_id})
                        </span>
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">
                          Cosine Sim: {(p.similarity_score * 100).toFixed(1)}%
                        </span>
                      </div>
                      <p className="text-slate-700">{p.complaint_text}</p>
                      {p.resolution_text && (
                        <p className="text-emerald-700">
                          <strong>Past Resolution:</strong> {p.resolution_text}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  No historical precedents stored.
                </p>
              )}
            </section>

            {/* Officer Human Action */}
            <section className="space-y-2 p-4 rounded-xl bg-indigo-50/60 border border-indigo-200">
              <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-800">
                Human Officer Review &amp; Resolution
              </h4>
              <textarea
                rows={2}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder="Enter field inspection notes or official resolution message..."
                className="w-full text-xs border border-indigo-200 rounded-lg p-2.5 bg-white"
              />
              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => handleOfficerResolve("In Progress")}
                  className="px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                >
                  Mark In Progress
                </button>
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => handleOfficerResolve("Resolved")}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                >
                  Approve &amp; Resolve Ticket
                </button>
              </div>
            </section>

            {/* Agent Step Traces */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Bot className="w-4 h-4 text-emerald-600" />
                Agent Execution Step Traces ({drawerDetails.traces.length})
              </h4>
              <div className="space-y-2">
                {drawerDetails.traces.map((tr) => (
                  <div
                    key={tr.id}
                    className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                  >
                    <div className="flex items-center justify-between font-medium text-slate-800">
                      <span>
                        {tr.agent_name} ({tr.step_name})
                      </span>
                      <span className="text-slate-500">
                        {tr.duration_ms} ms
                      </span>
                    </div>
                    {tr.langfuse_url && (
                      <a
                        href={tr.langfuse_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-indigo-600 hover:underline mt-1"
                      >
                        Open in Langfuse <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* AI_SYSTEM Audit Logs (JSON) */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                AI_SYSTEM &amp; Officer Audit Logs (JSON)
              </h4>
              <pre className="p-3 rounded-xl bg-slate-900 text-slate-100 text-[11px] overflow-x-auto">
                {JSON.stringify(drawerDetails.audits, null, 2)}
              </pre>
            </section>

            {/* Simulated Webhook / WhatsApp / Email Payloads */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Webhook className="w-4 h-4 text-amber-600" />
                Simulated Webhook / Email / WhatsApp Payloads
              </h4>
              <pre className="p-3 rounded-xl bg-slate-900 text-emerald-200 text-[11px] overflow-x-auto">
                {JSON.stringify(drawerDetails.webhooks, null, 2)}
              </pre>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({ title, value, icon, accent }) {
  return (
    <div
      className={`bg-white rounded-2xl border border-slate-200 border-l-4 ${accent} p-4 shadow-sm flex items-center justify-between`}
    >
      <div>
        <div className="text-xs font-medium text-slate-500">{title}</div>
        <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
      </div>
      <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
        {icon}
      </div>
    </div>
  );
}

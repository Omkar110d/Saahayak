import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertOctagon,
  ArrowRightLeft,
  Briefcase,
  Camera,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileSearch,
  Flame,
  History,
  Layers,
  Lock,
  Play,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api";
import { StatusPill } from "./CitizenPortal";

function getSentimentStyle(sentiment) {
  const s = (sentiment || "NEUTRAL").toUpperCase();
  if (["DISTRESS", "PANIC", "URGENT", "ANGRY"].some((k) => s.includes(k))) {
    return "bg-rose-50 text-rose-700 border-rose-200";
  }
  if (["NEGATIVE", "FRUSTRATED", "CONCERNED"].some((k) => s.includes(k))) {
    return "bg-amber-50 text-amber-800 border-amber-200";
  }
  return "bg-slate-100 text-slate-700 border-slate-200";
}

function readImageAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || "");
      const b64 = str.includes(",") ? str.split(",")[1] : str;
      resolve({ name: file.name, type: file.type || "image/jpeg", base64: b64, dataUrl: str });
    };
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
}

export default function OfficerQueue({
  user,
  grievances,
  departments = [],
  talukas = [],
  observability,
  onDataChanged,
}) {
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [departmentFilter, setDepartmentFilter] = useState("ALL");
  const [talukaFilter, setTalukaFilter] = useState("ALL");
  const [clusterFilter, setClusterFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [slaAlertsOnly, setSlaAlertsOnly] = useState(false);

  const [selectedTicket, setSelectedTicket] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");
  const [humanSignedOff, setHumanSignedOff] = useState(false);
  const [reassignDeptId, setReassignDeptId] = useState("");
  const [reassignAssignee, setReassignAssignee] = useState("");
  const [workOrderPriority, setWorkOrderPriority] = useState("HIGH");
  const [workOrderInstructions, setWorkOrderInstructions] = useState("");

  const [updating, setUpdating] = useState(false);
  const [reassigning, setReassigning] = useState(false);
  const [dispatchingWorkOrder, setDispatchingWorkOrder] = useState(false);
  const [actionFeedback, setActionFeedback] = useState(null);
  const [drawerError, setDrawerError] = useState("");
  const [confirmingClusterId, setConfirmingClusterId] = useState(null);

  // Governance Workbench: Extensions 01 & 07 (Policy Packs + Simulated Clock)
  const [showWorkbench, setShowWorkbench] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState("policy"); // "policy" | "clock"
  const [policyState, setPolicyState] = useState(null);
  const [clockState, setClockState] = useState(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyFeedback, setPolicyFeedback] = useState(null);
  const [policyError, setPolicyError] = useState(null);
  const [caseEvalResult, setCaseEvalResult] = useState(null);
  const [showCustomCsvUpload, setShowCustomCsvUpload] = useState(false);
  const [customVersionId, setCustomVersionId] = useState("V5-CUSTOM");
  const [customCsvs, setCustomCsvs] = useState({
    department_csv: "",
    category_csv: "",
    fields_csv: "",
    local_rules_csv: "",
  });
  const [clockBusy, setClockBusy] = useState(false);
  const [clockTickSummary, setClockTickSummary] = useState(null);
  const [customClockDate, setCustomClockDate] = useState("2026-12-29");

  // Extension 06: Preventive inspection approvals
  const [approvingInspectionKey, setApprovingInspectionKey] = useState(null);
  const [inspectionFeedback, setInspectionFeedback] = useState(null);

  // Drawer Extensions 03, 04, 07 state
  const [drawerTasks, setDrawerTasks] = useState([]);
  const [drawerTransfers, setDrawerTransfers] = useState([]);
  const [drawerTimeline, setDrawerTimeline] = useState(null);
  const [loadingDrawerExtras, setLoadingDrawerExtras] = useState(false);
  const [taskBusy, setTaskBusy] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDeptId, setNewTaskDeptId] = useState("D002");
  const [newTaskDependsOn, setNewTaskDependsOn] = useState("");
  const [transferDrafts, setTransferDrafts] = useState({});
  const [repairBeforeImg, setRepairBeforeImg] = useState(null);
  const [repairAfterImg, setRepairAfterImg] = useState(null);
  const [repairNote, setRepairNote] = useState("");
  const [submittingRepair, setSubmittingRepair] = useState(false);
  const [repairReport, setRepairReport] = useState(null);

  const loadGovernanceState = useCallback(async () => {
    try {
      const [pRes, cRes] = await Promise.all([api.policyState(), api.getClock()]);
      setPolicyState(pRes);
      setClockState(cRes);
    } catch {
      // Ignore transient errors during initial render
    }
  }, []);

  useEffect(() => {
    loadGovernanceState();
  }, [loadGovernanceState]);

  const loadDrawerDetails = useCallback(async (ticketId) => {
    if (!ticketId) return;
    setLoadingDrawerExtras(true);
    try {
      const [tasksRes, timelineRes] = await Promise.all([
        api.ticketTasks(ticketId),
        api.ticketTimeline(ticketId),
      ]);
      setDrawerTasks(tasksRes?.tasks || []);
      setDrawerTransfers(tasksRes?.transfer_history || []);
      setDrawerTimeline(timelineRes || null);
    } catch {
      // Keep drawer usable even if extra endpoints fail
    } finally {
      setLoadingDrawerExtras(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedTicket?.ticket_id) return;
    const fresh = grievances.find((g) => g.ticket_id === selectedTicket.ticket_id);
    if (fresh) {
      setSelectedTicket(fresh);
    }
  }, [grievances, selectedTicket?.ticket_id]);

  const openTicketDrawer = (ticket) => {
    setSelectedTicket(ticket);
    setReassignDeptId(ticket.department_id || "");
    setReassignAssignee(ticket.assignee || "");
    setWorkOrderPriority(ticket.urgency === "CRITICAL" ? "CRITICAL" : "HIGH");
    setWorkOrderInstructions("");
    setResolutionNote("");
    setHumanSignedOff(false);
    setRepairBeforeImg(null);
    setRepairAfterImg(null);
    setRepairNote("");
    setRepairReport(ticket.repair_verification || null);
    setActionFeedback(null);
    setDrawerError("");
    loadDrawerDetails(ticket.ticket_id);
  };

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

  const talukaOptions = useMemo(() => {
    const merged = new Set(talukas.filter(Boolean));
    grievances.forEach((g) => {
      if (g.taluka) merged.add(g.taluka);
    });
    return Array.from(merged).sort();
  }, [talukas, grievances]);

  const filteredGrievances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return grievances.filter((g) => {
      if (statusFilter !== "ALL" && g.status !== statusFilter) return false;
      if (departmentFilter !== "ALL" && g.department_id !== departmentFilter)
        return false;
      if (talukaFilter !== "ALL" && g.taluka !== talukaFilter) return false;
      if (clusterFilter && g.incident_id !== clusterFilter) return false;
      if (sensitiveOnly && !g.sensitive) return false;
      if (slaAlertsOnly && !g.escalation_alert_sent) return false;
      if (q) {
        const haystack = [
          g.ticket_id,
          g.incident_id,
          g.citizen_name,
          g.category,
          g.category_id,
          g.department_name,
          g.taluka,
          g.description,
          g.raw_input,
          g.policy_gate_reason,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    grievances,
    statusFilter,
    departmentFilter,
    talukaFilter,
    clusterFilter,
    searchQuery,
    sensitiveOnly,
    slaAlertsOnly,
  ]);

  const duplicateGroups = useMemo(() => {
    return (observability?.incident_clusters || []).filter(
      (c) => (c.ticket_count || 1) > 1
    );
  }, [observability]);

  const slaAlertItems = useMemo(() => {
    const escalationAuditMap = new Map();
    (observability?.audit_logs || []).forEach((a) => {
      if (
        a.action_type === "PREEMPTIVE_SLA_ESCALATION" &&
        a.ticket_id &&
        !escalationAuditMap.has(a.ticket_id)
      ) {
        escalationAuditMap.set(a.ticket_id, a.reasoning);
      }
    });
    return grievances
      .filter((g) => g.escalation_alert_sent)
      .map((g) => ({
        ticket: g,
        alertText:
          escalationAuditMap.get(g.ticket_id) ||
          `Pre-emptive SLA breach risk at ${Math.round(
            (g.predicted_breach_risk || 0) * 100
          )}% (deadline ${String(g.sla_deadline || "").slice(0, 10) || "TBD"}).`,
      }));
  }, [grievances, observability]);

  const recurringHotspots = useMemo(
    () => observability?.recurring_hotspots || [],
    [observability]
  );

  const bottlenecks = useMemo(
    () => observability?.bottlenecks || [],
    [observability]
  );

  const hotspotAnalysis = useMemo(
    () => observability?.hotspot_analysis || { single_event_bursts: [], recurring_root_causes: [] },
    [observability]
  );

  const handleActivatePolicyPack = async (packName) => {
    if (policyBusy) return;
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicyFeedback(null);
    try {
      const res = await api.activatePolicy({ pack_name: packName });
      setPolicyFeedback(res);
      await Promise.all([loadGovernanceState(), onDataChanged()]);
    } catch (err) {
      setPolicyError(err.data || { detail: err.message });
      await loadGovernanceState();
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleCustomCsvActivate = async (e) => {
    e.preventDefault();
    if (policyBusy) return;
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicyFeedback(null);
    try {
      const res = await api.activatePolicy({
        version_id: customVersionId.trim() || "V5-CUSTOM",
        ...customCsvs,
      });
      setPolicyFeedback(res);
      setShowCustomCsvUpload(false);
      await Promise.all([loadGovernanceState(), onDataChanged()]);
    } catch (err) {
      setPolicyError(err.data || { detail: err.message });
      await loadGovernanceState();
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleEvaluatePolicyCases = async () => {
    if (policyBusy) return;
    setPolicyBusy(true);
    setPolicyError(null);
    try {
      const ver = policyState?.active_version || "V1";
      const dDate = String(clockState?.effective_now || "2026-12-29").slice(0, 10);
      const res = await api.evaluatePolicyCases({
        version_pack: ver,
        limit: 25,
        demo_date: dDate,
      });
      setCaseEvalResult(res);
    } catch (err) {
      setPolicyError(err.data || { detail: err.message });
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleClockControl = async (action, hours = 0, isoOrDate = "") => {
    if (clockBusy) return;
    setClockBusy(true);
    try {
      const res = await api.controlClock({
        action,
        hours,
        iso_or_date: isoOrDate || undefined,
      });
      setClockState(res.clock);
      setClockTickSummary(res.tick_result);
      await Promise.all([onDataChanged(), selectedTicket ? loadDrawerDetails(selectedTicket.ticket_id) : Promise.resolve()]);
    } finally {
      setClockBusy(false);
    }
  };

  const handleManualSchedulerTick = async () => {
    if (clockBusy) return;
    setClockBusy(true);
    try {
      const res = await api.runSchedulerTick();
      setClockTickSummary(res);
      await Promise.all([loadGovernanceState(), onDataChanged(), selectedTicket ? loadDrawerDetails(selectedTicket.ticket_id) : Promise.resolve()]);
    } finally {
      setClockBusy(false);
    }
  };

  const handleApproveInspection = async (item) => {
    const key = `${item.taluka}-${item.locality}-${item.domain_key}`;
    if (approvingInspectionKey) return;
    setApprovingInspectionKey(key);
    try {
      const citedIds = (item.cited_cases || [])
        .map((c) => c.case_id || c.ticket_id)
        .filter(Boolean);
      const res = await api.approveHotspotInspection({
        taluka: item.taluka,
        locality: item.locality,
        domain_label: item.domain_label,
        cited_case_ids: citedIds,
        officer_name: user?.name || "District Duty Officer",
        notes: item.proposed_inspection,
      });
      setInspectionFeedback(
        `Preventive inspection work order ${res.work_order?.work_order_id} approved for ${item.locality}, ${item.taluka}.`
      );
      await onDataChanged();
    } finally {
      setApprovingInspectionKey(null);
    }
  };

  const handleCreatePresetTasks = async () => {
    if (!selectedTicket || taskBusy) return;
    setTaskBusy(true);
    setDrawerError("");
    try {
      const res = await api.createTicketTasks(selectedTicket.ticket_id, {
        preset: "burst_pipe_multi_team",
        officer_name: user?.name || "District Duty Officer",
      });
      if (res.ticket) setSelectedTicket(res.ticket);
      setActionFeedback({
        title: `Created ${res.created_tasks?.length || 3} linked tasks`,
        detail: "Water & Electricity can start immediately; Road Repair stays BLOCKED until Water Pipe Fix completes.",
      });
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Failed to create tasks.");
    } finally {
      setTaskBusy(false);
    }
  };

  const handleCreateCustomTask = async (e) => {
    e.preventDefault();
    if (!selectedTicket || taskBusy || !newTaskTitle.trim()) return;
    setTaskBusy(true);
    setDrawerError("");
    try {
      const res = await api.createTicketTasks(selectedTicket.ticket_id, {
        tasks: [
          {
            key: `custom_${Date.now()}`,
            title: newTaskTitle.trim(),
            owner_department_id: newTaskDeptId,
            depends_on_task_id: newTaskDependsOn || undefined,
            deadline_hours: 48,
          },
        ],
        officer_name: user?.name || "District Duty Officer",
      });
      if (res.ticket) setSelectedTicket(res.ticket);
      setNewTaskTitle("");
      setNewTaskDependsOn("");
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Failed to create linked task.");
    } finally {
      setTaskBusy(false);
    }
  };

  const handleUpdateTaskStatus = async (taskId, nextStatus) => {
    if (!selectedTicket || taskBusy) return;
    setTaskBusy(true);
    setDrawerError("");
    try {
      const res = await api.updateTaskStatus(taskId, {
        status: nextStatus,
        notes: `Marked ${nextStatus} by ${user?.name || "Duty Officer"}.`,
        officer_name: user?.name || "District Duty Officer",
      });
      if (res.ticket) setSelectedTicket(res.ticket);
      if (res.unblocked_task_ids?.length > 0) {
        setActionFeedback({
          title: `Task ${taskId} COMPLETED`,
          detail: `Unblocked dependent task(s): ${res.unblocked_task_ids.join(", ")} -> READY`,
        });
      }
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Task transition failed.");
    } finally {
      setTaskBusy(false);
    }
  };

  const handleTransferTaskSubmit = async (task) => {
    if (!selectedTicket || taskBusy) return;
    const draft = transferDrafts[task.task_id] || {};
    const targetDept = draft.to_department_id || (task.owner_department_id === "D001" ? "D002" : "D001");
    setTaskBusy(true);
    setDrawerError("");
    try {
      const res = await api.transferTask(task.task_id, {
        to_department_id: targetDept,
        reason: draft.reason?.trim() || "Jurisdiction / field handover check",
        progress_made: Boolean(draft.progress_made),
        officer_name: user?.name || "District Duty Officer",
      });
      if (res.ticket) setSelectedTicket(res.ticket);
      setActionFeedback({
        title: res.loop_stopped
          ? "No-Progress Loop Stopped — Escalated to Senior Officer"
          : `Transferred task to ${targetDept}`,
        detail: res.message,
      });
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Transfer failed.");
    } finally {
      setTaskBusy(false);
    }
  };

  const handleSubmitRepairEvidence = async (e) => {
    e.preventDefault();
    if (!selectedTicket || submittingRepair) return;
    if (!repairAfterImg?.base64 && !repairNote.trim()) {
      setDrawerError("Upload an after-repair photo or enter a field inspection note.");
      return;
    }
    setSubmittingRepair(true);
    setDrawerError("");
    try {
      const res = await api.submitRepair(selectedTicket.ticket_id, {
        after_image_base64: repairAfterImg?.base64 || undefined,
        after_mime_type: repairAfterImg?.type || undefined,
        before_image_base64: repairBeforeImg?.base64 || undefined,
        before_mime_type: repairBeforeImg?.type || undefined,
        officer_note: repairNote.trim(),
        officer_name: user?.name || "District Duty Officer",
        human_verified_override: humanSignedOff,
      });
      setRepairReport(res.verification);
      if (res.ticket) setSelectedTicket(res.ticket);
      setActionFeedback({
        title: `Repair Evidence Checked (${res.verification?.decision})`,
        detail:
          res.incomplete_tasks_blocking_closure?.length > 0
            ? `Verification recorded, but closure remains locked until tasks complete: ${res.incomplete_tasks_blocking_closure.join(", ")}`
            : res.verification?.what_changed,
      });
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Repair verification failed.");
    } finally {
      setSubmittingRepair(false);
    }
  };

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
    setDrawerError("");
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
        human_verified_override: humanSignedOff,
      });
      setSelectedTicket(res.ticket);
      setResolutionNote("");
      const emailInfo = res.notifications?.email;
      const smsInfo = res.notifications?.sms;
      setActionFeedback({
        title: `Status updated to ${res.ticket.status}`,
        detail: [
          emailInfo
            ? `Email (${emailInfo.channel}): ${emailInfo.to}`
            : null,
          smsInfo ? `SMS (${smsInfo.channel}): ${smsInfo.to}` : null,
        ]
          .filter(Boolean)
          .join(" • "),
      });
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Failed to update ticket status.");
    } finally {
      setUpdating(false);
    }
  };

  const handleReassignTicket = async (e) => {
    e.preventDefault();
    if (!selectedTicket || reassigning) return;
    setReassigning(true);
    setDrawerError("");
    try {
      const res = await api.reassignGrievance(selectedTicket.ticket_id, {
        department_id: reassignDeptId || undefined,
        assignee: reassignAssignee.trim() || undefined,
        officer_name: user?.name || "District Duty Officer",
        notes: "Updated department/assignee from Officer Command Centre.",
      });
      setSelectedTicket(res.ticket);
      setReassignDeptId(res.ticket.department_id || "");
      setReassignAssignee(res.ticket.assignee || "");
      setActionFeedback({
        title: "Department & assignee updated",
        detail: `${res.ticket.department_name || res.ticket.department_id} • ${
          res.ticket.assignee
        }`,
      });
      await onDataChanged();
    } catch (err) {
      setDrawerError(err.message || "Failed to reassign ticket.");
    } finally {
      setReassigning(false);
    }
  };

  const handleDispatchWorkOrder = async (e) => {
    e.preventDefault();
    if (
      !selectedTicket ||
      dispatchingWorkOrder ||
      workOrderInstructions.trim().length < 3
    )
      return;
    setDispatchingWorkOrder(true);
    setDrawerError("");
    try {
      const res = await api.createWorkOrder({
        ticket_id: selectedTicket.ticket_id,
        department_id: reassignDeptId || selectedTicket.department_id,
        instructions: workOrderInstructions.trim(),
        priority: workOrderPriority,
        officer_name: user?.name || "District Duty Officer",
      });
      setWorkOrderInstructions("");
      setActionFeedback({
        title: `Work order ${res.work_order?.work_order_id} dispatched`,
        detail: `${res.work_order?.department_name} (${res.work_order?.priority}) — synthetic receipt logged.`,
      });
      await onDataChanged();
    } catch (err) {
      setDrawerError(err.message || "Failed to dispatch work order.");
    } finally {
      setDispatchingWorkOrder(false);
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
          title="Resolved Grievances"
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

      {/* Extensions 01 & 07: Live Policy Packs, Atomic Rollback & Simulated Clock Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-slate-50/80 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
              <Settings className="w-4 h-4 text-indigo-600" />
              Policy &amp; Simulation Workbench
            </span>
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold">
              Active Policy: {policyState?.active_version || observability?.active_policy_version || "V1"}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 font-mono text-[11px]">
              Clock: {String(clockState?.effective_now || "").slice(0, 16).replace("T", " ") || "Live"}
              {clockState?.is_simulated ? " (SIMULATED)" : " (REAL)"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={clockBusy}
              onClick={() => handleClockControl("advance", 24)}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[11px] font-semibold text-slate-700 disabled:opacity-50"
            >
              +24h Clock
            </button>
            <button
              type="button"
              disabled={clockBusy}
              onClick={handleManualSchedulerTick}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-300 hover:bg-amber-100 text-[11px] font-semibold text-amber-900 disabled:opacity-50"
            >
              <Play className="w-3 h-3" />
              Run Escalation &amp; Silence Tick
            </button>
            <button
              type="button"
              onClick={() => setShowWorkbench((v) => !v)}
              className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold"
            >
              {showWorkbench ? "Hide Policy & Clock Lab" : "Open Policy & Clock Lab"}
            </button>
          </div>
        </div>

        {clockTickSummary && (
          <div className="px-4 py-2 bg-amber-50/70 border-b border-amber-100 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Escalation / Silence Tick @ {String(clockTickSummary.effective_now || "").slice(0, 19)}:</strong>{" "}
              Escalations Fired={clockTickSummary.escalations_fired?.length || 0} (
              {(clockTickSummary.escalations_fired || []).map((e) => `${e.ticket_id}:${e.trigger}`).join(", ") || "none"}) •{" "}
              Reminders Sent={clockTickSummary.reminders_sent?.length || 0} •{" "}
              Urgent Silent Flagged={clockTickSummary.urgent_silent_flagged?.length || 0} •{" "}
              Silence Never Auto-Closes={String(clockTickSummary.silence_never_counts_as_agreement ?? true)}
            </span>
            <button
              type="button"
              onClick={() => setClockTickSummary(null)}
              className="text-amber-700 hover:underline font-semibold"
            >
              Dismiss
            </button>
          </div>
        )}

        {showWorkbench && (
          <div className="p-4 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("policy")}
                  className={`px-3 py-1.5 rounded-lg font-semibold ${
                    workbenchTab === "policy"
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Live Policy Packs (V1–V4 &amp; Invalid Tests)
                </button>
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("clock")}
                  className={`px-3 py-1.5 rounded-lg font-semibold ${
                    workbenchTab === "clock"
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Simulated Clock Controls
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                Hot-swap policy packs with zero restart • Invalid CSVs roll back atomically
              </span>
            </div>

            {workbenchTab === "policy" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="font-bold text-slate-800">
                      1. Activate Valid Policy Version (Live Hot-Swap)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {["V1", "V2", "V3", "V4"].map((ver) => {
                        const isCur = policyState?.active_version === ver;
                        return (
                          <button
                            key={ver}
                            type="button"
                            disabled={policyBusy}
                            onClick={() => handleActivatePolicyPack(ver)}
                            className={`px-3 py-1.5 rounded-lg font-bold border transition disabled:opacity-50 ${
                              isCur
                                ? "bg-indigo-600 text-white border-indigo-600"
                                : "bg-white text-slate-800 border-slate-300 hover:bg-indigo-50"
                            }`}
                          >
                            {isCur ? `Active: ${ver}` : `Activate ${ver}`}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        disabled={policyBusy}
                        onClick={handleEvaluatePolicyCases}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
                      >
                        Run policy_cases.csv Check
                      </button>
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-rose-50/50 border border-rose-200 space-y-2">
                    <div className="font-bold text-rose-900">
                      2. Test Invalid CSV Atomic Rejection (Rollback Guard)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { pack: "invalid_V3/duplicate_id.csv", label: "duplicate_id.csv (row 52)" },
                        { pack: "invalid_V3/unknown_department.csv", label: "unknown_department.csv (row 9)" },
                        { pack: "invalid_V3/unknown_field.csv", label: "unknown_field.csv (row 8)" },
                        { pack: "invalid_V3/unsafe_closure.csv", label: "unsafe_closure.csv (row 18)" },
                      ].map((item) => (
                        <button
                          key={item.pack}
                          type="button"
                          disabled={policyBusy}
                          onClick={() => handleActivatePolicyPack(item.pack)}
                          className="px-2.5 py-1 rounded-lg bg-white border border-rose-300 hover:bg-rose-100 text-rose-900 text-[11px] font-semibold disabled:opacity-50"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCustomCsvUpload((v) => !v)}
                    className="text-indigo-700 font-semibold hover:underline"
                  >
                    {showCustomCsvUpload ? "Hide Custom 4-CSV Upload" : "+ Upload Custom 4-File Policy Bundle"}
                  </button>
                </div>

                {showCustomCsvUpload && (
                  <form
                    onSubmit={handleCustomCsvActivate}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={customVersionId}
                        onChange={(e) => setCustomVersionId(e.target.value)}
                        placeholder="Version ID e.g. V5"
                        className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {[
                        { key: "department_csv", label: "department_directory.csv" },
                        { key: "category_csv", label: "grievance_category_master.csv" },
                        { key: "fields_csv", label: "fields.csv" },
                        { key: "local_rules_csv", label: "local_rules.csv" },
                      ].map((item) => (
                        <label
                          key={item.key}
                          className="block p-2 rounded-lg bg-white border border-slate-200 cursor-pointer"
                        >
                          <div className="font-mono text-[10px] font-bold text-slate-700 mb-1">
                            {item.label}
                          </div>
                          <input
                            type="file"
                            accept=".csv,text/csv"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const text = await file.text();
                              setCustomCsvs((prev) => ({ ...prev, [item.key]: text }));
                            }}
                            className="w-full text-[10px]"
                          />
                          {customCsvs[item.key] && (
                            <span className="text-[10px] text-emerald-700 font-semibold">
                              Loaded ({customCsvs[item.key].split("\n").length} lines)
                            </span>
                          )}
                        </label>
                      ))}
                    </div>
                    <button
                      type="submit"
                      disabled={
                        policyBusy ||
                        !customCsvs.department_csv ||
                        !customCsvs.category_csv ||
                        !customCsvs.fields_csv ||
                        !customCsvs.local_rules_csv
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold disabled:opacity-50"
                    >
                      Validate &amp; Hot-Swap Bundle
                    </button>
                  </form>
                )}

                {policyError && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-rose-600" />
                      Validation Failed — Atomic Rollback Preserved Active Version: {policyError.active_version || policyState?.active_version}
                    </div>
                    {policyError.error ? (
                      <div className="text-[11px] font-mono bg-white p-2 rounded border border-rose-200">
                        File: {policyError.error.file_name} • Row: {policyError.error.row_num} • Key: {policyError.error.key} • Cause: {policyError.error.cause}
                        <div className="mt-0.5 text-rose-800">{policyError.error.message}</div>
                      </div>
                    ) : (
                      <div>{policyError.detail}</div>
                    )}
                  </div>
                )}

                {policyFeedback && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 space-y-1">
                    <div className="font-bold">
                      Policy {policyFeedback.active_version}{" "}
                      {policyFeedback.idempotent
                        ? "Already Active (Idempotent Replay — 0 Duplicate Records)"
                        : "Activated Live"}
                    </div>
                    <div className="text-[11px]">
                      {policyFeedback.idempotent && policyFeedback.message ? (
                        policyFeedback.message
                      ) : (
                        <>
                          Departments: {policyFeedback.summary?.departments ?? "—"} • Categories:{" "}
                          {policyFeedback.summary?.categories ?? "—"} • Fields:{" "}
                          {policyFeedback.summary?.fields ?? "—"} • Local Rules:{" "}
                          {policyFeedback.summary?.local_rules ?? "—"} • Re-evaluated Open Tickets:{" "}
                          {policyFeedback.re_evaluated_count ?? 0}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {caseEvalResult?.ok && (
                  <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-1.5">
                    <div className="font-bold text-indigo-900">
                      Evaluated {caseEvalResult.count} policy_cases.csv rows under {caseEvalResult.active_version}
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {(caseEvalResult.results || []).map((r) => (
                        <div
                          key={r.test_id}
                          className="p-1.5 rounded bg-white border border-indigo-100 text-[11px] flex flex-wrap items-center justify-between gap-2"
                        >
                          <span className="font-mono font-bold text-indigo-700">
                            {r.test_id} ({r.category_id} • {r.taluka})
                          </span>
                          <span>
                            Dept={r.effective_department_id} • SLA={r.effective_sla_days}d (due {r.due_date}) • {r.evidence_mode} • Missing=[{r.missing_or_invalid_fields?.join(", ") || "none"}]
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {policyState?.version_logs?.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-bold text-slate-700">Recent Policy Version Audit Log</div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {policyState.version_logs.slice(0, 8).map((lg) => (
                        <div
                          key={lg.id}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            <strong className={lg.status === "REJECTED" ? "text-rose-700" : "text-emerald-700"}>
                              [{lg.status}]
                            </strong>{" "}
                            {lg.source_label || lg.version_id} ({lg.action})
                          </span>
                          <span className="text-slate-500">
                            {lg.error_row ? `Row ${lg.error_row}: ${lg.error_cause}` : String(lg.timestamp || "").slice(0, 19).replace("T", " ")}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {workbenchTab === "clock" && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 6)}
                    className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 font-semibold"
                  >
                    +6 Hours
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 24)}
                    className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 font-semibold"
                  >
                    +24 Hours
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 48)}
                    className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 font-semibold"
                  >
                    +48 Hours
                  </button>
                  <input
                    type="text"
                    value={customClockDate}
                    onChange={(e) => setCustomClockDate(e.target.value)}
                    placeholder="YYYY-MM-DD or ISO"
                    className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-mono"
                  />
                  <button
                    type="button"
                    disabled={clockBusy || !customClockDate.trim()}
                    onClick={() => handleClockControl("set", 0, customClockDate.trim())}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold"
                  >
                    Set Clock Date
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("reset")}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-white font-semibold"
                  >
                    Reset to Real Time
                  </button>
                </div>
                <p className="text-[11px] text-slate-600">
                  Advancing the simulated clock automatically runs the escalation &amp; silence scheduler across all disputed tickets, silent drafts, and overdue deadlines without losing original <code>created_at</code>.
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Generated SLA Breach & Escalation Alerts Strip */}
      {slaAlertItems.length > 0 && (
        <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-900">
              <AlertOctagon className="w-4 h-4 text-rose-600" />
              Generated SLA Breach &amp; Escalation Alerts ({slaAlertItems.length})
            </div>
            <button
              type="button"
              onClick={() => setSlaAlertsOnly((v) => !v)}
              className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-white border border-rose-300 text-rose-800 hover:bg-rose-100"
            >
              {slaAlertsOnly ? "Show All Tickets" : "Filter Queue to SLA Alerts"}
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {slaAlertItems.map(({ ticket, alertText }) => (
              <button
                key={ticket.ticket_id}
                type="button"
                onClick={() => openTicketDrawer(ticket)}
                className="text-left bg-white rounded-xl border border-rose-200 hover:border-rose-400 p-3 text-xs space-y-1 transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-indigo-700">
                    {ticket.ticket_id} • {ticket.department_name || ticket.department_id}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[10px]">
                    {Math.round((ticket.predicted_breach_risk || 0) * 100)}% Risk
                  </span>
                </div>
                <p className="text-slate-700">{alertText}</p>
              </button>
            ))}
          </div>
        </div>
      )}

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
                  <button
                    type="button"
                    onClick={() =>
                      setClusterFilter((prev) =>
                        prev === grp.incident_id ? "" : grp.incident_id
                      )
                    }
                    className={`block ml-auto px-2.5 py-1 rounded-lg border text-[11px] font-medium ${
                      clusterFilter === grp.incident_id
                        ? "bg-amber-600 text-white border-amber-600"
                        : "bg-white text-amber-900 border-amber-300 hover:bg-amber-50"
                    }`}
                  >
                    {clusterFilter === grp.incident_id
                      ? "Showing Group"
                      : "Filter Queue"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Agent 05 Supervisor Insights: Recurring Hotspots & Department Bottlenecks */}
      {(recurringHotspots.length > 0 || bottlenecks.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {recurringHotspots.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-orange-500" />
                  Recurring Systemic Hotspots ({recurringHotspots.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Agent 05 Predictive Scan
                </span>
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {recurringHotspots.map((hs) => (
                  <div
                    key={hs.incident_id}
                    className="p-2.5 rounded-xl border border-orange-200 bg-orange-50/50 text-xs flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-indigo-700">
                        {hs.incident_id} • {hs.taluka}
                      </div>
                      <p className="text-slate-800 font-medium truncate">
                        {hs.root_summary}
                      </p>
                      <p className="text-[11px] text-orange-800 mt-0.5">
                        {hs.alert}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setClusterFilter((prev) =>
                          prev === hs.incident_id ? "" : hs.incident_id
                        )
                      }
                      className="shrink-0 px-2 py-1 rounded-lg bg-white border border-orange-300 text-orange-900 font-semibold text-[11px] hover:bg-orange-100"
                    >
                      {clusterFilter === hs.incident_id ? "Clear" : "Inspect"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {bottlenecks.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Briefcase className="w-4 h-4 text-indigo-600" />
                  Department Workload &amp; Bottlenecks
                </h3>
                <span className="text-[11px] text-slate-500">
                  Click dept to filter queue
                </span>
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {bottlenecks.map((b) => (
                  <button
                    key={b.department_id}
                    type="button"
                    onClick={() =>
                      setDepartmentFilter((prev) =>
                        prev === b.department_id ? "ALL" : b.department_id
                      )
                    }
                    className={`w-full text-left p-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 transition ${
                      departmentFilter === b.department_id
                        ? "border-indigo-400 bg-indigo-50"
                        : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">
                        {b.department_id} • {b.department_name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Active: {b.active_tickets} • Human Review Backlog:{" "}
                        {b.human_review_backlog}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded-full font-bold text-[11px] ${
                        b.at_risk_tickets > 0
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-700"
                      }`}
                    >
                      {b.at_risk_tickets} at risk
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Extension 06: Single-Event Bursts vs Recurring Area Root Causes */}
      {(hotspotAnalysis.single_event_bursts?.length > 0 || hotspotAnalysis.recurring_root_causes?.length > 0) && (
        <div className="space-y-3">
          {inspectionFeedback && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2">
              <span>{inspectionFeedback}</span>
              <button
                type="button"
                onClick={() => setInspectionFeedback(null)}
                className="font-semibold text-emerald-700 hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-amber-600" />
                  Single-Event Report Bursts ({hotspotAnalysis.single_event_bursts?.length || 0})
                </h3>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  Clustered Active Event (Not Systemic Root Cause)
                </span>
              </div>
              {hotspotAnalysis.single_event_bursts?.length > 0 ? (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {hotspotAnalysis.single_event_bursts.map((b) => (
                    <div
                      key={b.incident_id}
                      className="p-2.5 rounded-xl border border-amber-200 bg-amber-50/40 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-indigo-700">
                          {b.incident_id} • {b.taluka} ({b.report_count} reports in {b.span_hours}h)
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px]">
                          Priority {b.holistic_priority_score}
                        </span>
                      </div>
                      <p className="text-slate-700">{b.interpretation}</p>
                      <div className="text-[10px] font-mono text-slate-500">
                        Cited IDs: {(b.cited_case_ids || []).join(", ")}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No active 72h report bursts right now.</p>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-rose-600" />
                  Recurring Area Root-Cause Proposals ({hotspotAnalysis.recurring_root_causes?.length || 0})
                </h3>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200">
                  Separated Over Months After Prior Fixes
                </span>
              </div>
              {hotspotAnalysis.recurring_root_causes?.length > 0 ? (
                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {hotspotAnalysis.recurring_root_causes.map((rc) => {
                    const inspKey = `${rc.taluka}-${rc.locality}-${rc.domain_key}`;
                    return (
                      <div
                        key={inspKey}
                        className="p-3 rounded-xl border border-rose-200 bg-rose-50/40 text-xs space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-bold text-slate-900">
                              {rc.locality}, {rc.taluka} — {rc.domain_label}
                            </div>
                            <div className="text-[11px] text-slate-600">
                              {rc.total_incidents} incidents across {rc.distinct_months} months ({rc.earliest_date} to {rc.latest_date}) • {rc.prior_repaired_count} prior repair(s)
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={approvingInspectionKey === inspKey}
                            onClick={() => handleApproveInspection(rc)}
                            className="shrink-0 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold disabled:opacity-50"
                          >
                            {approvingInspectionKey === inspKey ? "Approving..." : "Approve Inspection"}
                          </button>
                        </div>
                        <p className="text-slate-800">
                          <strong>Possible Root Cause:</strong> {rc.possible_root_cause}
                        </p>
                        <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                          {rc.uncertainty_note}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {(rc.cited_cases || []).slice(0, 5).map((c) => {
                            const cid = c.case_id || c.ticket_id;
                            return (
                              <span
                                key={cid}
                                className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-slate-700"
                              >
                                {cid} ({c.submitted_date}, {c.status})
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No multi-month recurring area patterns detected yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Triage Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Officer Triage Queue ({filteredGrievances.length})
              </h2>
              <p className="text-xs text-slate-500">
                Click any grievance row to inspect Policy Gate reasoning, past precedents, and take action
              </p>
            </div>
            {clusterFilter && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-semibold">
                Cluster: {clusterFilter}
                <button
                  type="button"
                  onClick={() => setClusterFilter("")}
                  className="hover:text-rose-600"
                  aria-label="Clear cluster filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ticket ID, summary, category, citizen, policy reason..."
                aria-label="Search grievances"
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={sensitiveOnly}
                onChange={(e) => setSensitiveOnly(e.target.checked)}
                className="rounded border-slate-300 text-rose-600"
              />
              Sensitive Only
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={slaAlertsOnly}
                onChange={(e) => setSlaAlertsOnly(e.target.checked)}
                className="rounded border-slate-300 text-amber-600"
              />
              SLA Alerts Only
            </label>
            <select
              aria-label="Filter by Taluka"
              value={talukaFilter}
              onChange={(e) => setTalukaFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
            >
              <option value="ALL">All Talukas</option>
              {talukaOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Department"
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white max-w-[210px]"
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
              <option value="Closed">Closed</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Ticket &amp; Citizen</th>
                <th className="px-4 py-3 text-left">Category &amp; Dept</th>
                <th className="px-4 py-3 text-left">Sentiment &amp; Policy Gate</th>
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
                    colSpan={7}
                    className="px-4 py-10 text-center text-slate-500 text-sm"
                  >
                    No grievances match the current filters.
                  </td>
                </tr>
              ) : (
                filteredGrievances.map((g) => (
                  <tr
                    key={g.ticket_id}
                    onClick={() => openTicketDrawer(g)}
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

                    <td className="px-4 py-3.5 align-top max-w-[230px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${getSentimentStyle(
                            g.sentiment
                          )}`}
                        >
                          {g.sentiment || "NEUTRAL"}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-700">
                          Conf: {Math.round((g.confidence || 0) * 100)}%
                        </span>
                      </div>
                      <p
                        title={g.policy_gate_reason || ""}
                        className="text-[11px] text-slate-500 truncate mt-1"
                      >
                        {g.policy_gate_reason || "Standard policy routing"}
                      </p>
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

                    <td className="px-4 py-3.5 align-top space-y-1">
                      <StatusPill status={g.status} />
                      <div className="text-[10px] font-semibold text-slate-500">
                        L{g.escalation_level || 1} • {g.policy_version || "V1"}
                      </div>
                      {g.human_intervention_required && (
                        <div className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                          Intervention Req
                        </div>
                      )}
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
      {selectedTicket && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs">
          <div className="w-full max-w-2xl bg-white h-full shadow-2xl overflow-y-auto p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-indigo-700">
                    {selectedTicket.ticket_id}
                  </span>
                  <StatusPill status={selectedTicket.status} />
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-[10px] font-bold text-indigo-800">
                    Policy {selectedTicket.policy_version || "V1"} • Level {selectedTicket.escalation_level || 1}
                  </span>
                  {selectedTicket.human_intervention_required && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 border border-rose-300 text-[10px] font-bold text-rose-800">
                      Human Intervention Required
                    </span>
                  )}
                </div>
                <h3 className="text-lg font-semibold text-slate-900 mt-1">
                  AI Explainability &amp; Governance Drawer
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Citizen: {selectedTicket.citizen_name} | Contact:{" "}
                  {selectedTicket.citizen_contact}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Escalation Owner: <strong>{selectedTicket.escalation_owner || selectedTicket.assignee}</strong> • Created: {String(selectedTicket.created_at || "").slice(0, 16)} • Level Deadline: {String(selectedTicket.level_deadline_at || selectedTicket.sla_deadline || "").slice(0, 16)}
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

            {Array.isArray(selectedTicket.security_flags) && selectedTicket.security_flags.length > 0 && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>Prompt Injection / Spoofing Guardrail Triggered:</strong>{" "}
                  Blocked untrusted instructions (
                  {selectedTicket.security_flags
                    .map((f) => (typeof f === "string" ? f : f.code || f.reason || "BLOCKED"))
                    .join(", ")}
                  ) while preserving the citizen&apos;s civic issue.
                </div>
              </div>
            )}

            {/* Policy Gate & Schema Explanation */}
            <section className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-600" />
                Policy Gate &amp; Active Schema ({selectedTicket.policy_version || "V1"})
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
                  <strong>Evidence Mode:</strong> {selectedTicket.evidence_mode || "officer_note"} |{" "}
                  <strong>Escalation Schedule:</strong> {selectedTicket.escalation_hours || "24|12"}h
                </p>
                {selectedTicket.missing_fields?.length > 0 && (
                  <p className="text-amber-800 font-semibold">
                    Missing Dynamic Fields: {selectedTicket.missing_fields.map((m) => m.field_id).join(", ")}
                  </p>
                )}
              </div>
            </section>

            {/* Extension 03: Linked Multi-Department Tasks DAG & Loop Guard */}
            <section className="space-y-2.5 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
                  Linked Multi-Department Tasks &amp; Hand-Off Loop Guard ({drawerTasks.length})
                </h4>
                <button
                  type="button"
                  disabled={taskBusy}
                  onClick={handleCreatePresetTasks}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold disabled:opacity-50"
                >
                  + Burst-Pipe 3-Dept Demo Tasks
                </button>
              </div>

              {loadingDrawerExtras ? (
                <div className="text-xs text-slate-500">Loading tasks...</div>
              ) : drawerTasks.length === 0 ? (
                <div className="text-xs text-slate-500">
                  No linked sub-tasks yet. Create the Burst-Pipe 3-team dependency preset or add a custom task below.
                </div>
              ) : (
                <div className="space-y-2">
                  {drawerTasks.map((tk) => {
                    const tDraft = transferDrafts[tk.task_id] || {};
                    const nextDefaultDept = tk.owner_department_id === "D001" ? "D002" : "D001";
                    return (
                      <div
                        key={tk.task_id}
                        className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-900">{tk.title}</div>
                            <div className="text-[11px] text-slate-500">
                              <span className="font-mono">{tk.task_id}</span> • Owner: <strong>{tk.owner_department_id}</strong> ({tk.owner_department_name}) • Transfers: {tk.transfer_count}
                              {tk.depends_on_task_id && ` • Waits for ${tk.depends_on_task_id}`}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                              tk.status === "COMPLETED"
                                ? "bg-emerald-100 text-emerald-800"
                                : tk.status === "BLOCKED"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-indigo-100 text-indigo-800"
                            }`}
                          >
                            {tk.status}
                          </span>
                        </div>

                        {tk.transfer_locked && (
                          <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-800 font-semibold">
                            Hand-Off Loop Stopped — Escalated Responsibility: {tk.escalated_owner || "Senior District Grievance Officer"}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={taskBusy || tk.is_blocked || tk.status === "COMPLETED"}
                            onClick={() => handleUpdateTaskStatus(tk.task_id, "IN_PROGRESS")}
                            className="px-2 py-1 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold disabled:opacity-40"
                          >
                            Start
                          </button>
                          <button
                            type="button"
                            disabled={taskBusy || tk.is_blocked || tk.status === "COMPLETED"}
                            onClick={() => handleUpdateTaskStatus(tk.task_id, "COMPLETED")}
                            className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-40"
                          >
                            Complete Task
                          </button>
                        </div>

                        {tk.status !== "COMPLETED" && (
                          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                            <select
                              value={tDraft.to_department_id || nextDefaultDept}
                              disabled={tk.transfer_locked}
                              onChange={(e) =>
                                setTransferDrafts((prev) => ({
                                  ...prev,
                                  [tk.task_id]: { ...tDraft, to_department_id: e.target.value },
                                }))
                              }
                              className="border border-slate-300 rounded px-2 py-1 text-[11px] bg-white disabled:opacity-50"
                            >
                              {departmentOptions.map((d) => (
                                <option key={d.department_id} value={d.department_id}>
                                  To {d.department_id} ({d.department_name})
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              disabled={tk.transfer_locked}
                              value={tDraft.reason || ""}
                              onChange={(e) =>
                                setTransferDrafts((prev) => ({
                                  ...prev,
                                  [tk.task_id]: { ...tDraft, reason: e.target.value },
                                }))
                              }
                              placeholder="Transfer reason..."
                              className="flex-1 min-w-[120px] border border-slate-300 rounded px-2 py-1 text-[11px] disabled:opacity-50"
                            />
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-700">
                              <input
                                type="checkbox"
                                disabled={tk.transfer_locked}
                                checked={Boolean(tDraft.progress_made)}
                                onChange={(e) =>
                                  setTransferDrafts((prev) => ({
                                    ...prev,
                                    [tk.task_id]: { ...tDraft, progress_made: e.target.checked },
                                  }))
                                }
                              />
                              Progress made
                            </label>
                            <button
                              type="button"
                              disabled={taskBusy || tk.transfer_locked}
                              onClick={() => handleTransferTaskSubmit(tk)}
                              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-semibold disabled:opacity-40"
                            >
                              Transfer
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <form onSubmit={handleCreateCustomTask} className="pt-2 border-t border-slate-200 flex flex-wrap gap-1.5 text-xs">
                <input
                  type="text"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Add custom linked sub-task title..."
                  className="flex-1 min-w-[160px] border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                />
                <select
                  value={newTaskDeptId}
                  onChange={(e) => setNewTaskDeptId(e.target.value)}
                  className="border border-slate-300 rounded-lg px-2 py-1.5 bg-white"
                >
                  {departmentOptions.map((d) => (
                    <option key={d.department_id} value={d.department_id}>
                      {d.department_id}
                    </option>
                  ))}
                </select>
                {drawerTasks.length > 0 && (
                  <select
                    value={newTaskDependsOn}
                    onChange={(e) => setNewTaskDependsOn(e.target.value)}
                    className="border border-slate-300 rounded-lg px-2 py-1.5 bg-white"
                  >
                    <option value="">No dependency</option>
                    {drawerTasks.map((t) => (
                      <option key={t.task_id} value={t.task_id}>
                        After {t.task_id}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="submit"
                  disabled={taskBusy || !newTaskTitle.trim()}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 text-white font-semibold disabled:opacity-50"
                >
                  Add Task
                </button>
              </form>

              {drawerTransfers.length > 0 && (
                <div className="pt-2 space-y-1 text-[11px]">
                  <div className="font-bold text-slate-600">Department Hand-Off History</div>
                  {drawerTransfers.map((tr) => (
                    <div
                      key={tr.id}
                      className={`px-2 py-1 rounded border ${
                        tr.blocked_loop
                          ? "bg-rose-50 border-rose-200 text-rose-900 font-semibold"
                          : "bg-white border-slate-200 text-slate-700"
                      }`}
                    >
                      {tr.from_department_id} &rarr; {tr.to_department_id} | Progress={String(tr.progress_made)} | {tr.reason} {tr.blocked_loop ? "[LOOP BLOCKED]" : ""}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Extension 04: Field Repair Evidence Anti-Spoofing Verification */}
            <section className="space-y-2.5 p-4 rounded-xl bg-amber-50/50 border border-amber-200">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950 flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-amber-700" />
                  Field Repair Verification &amp; Anti-Spoofing ({selectedTicket.evidence_mode || "officer_note"})
                </h4>
              </div>

              <form onSubmit={handleSubmitRepairEvidence} className="space-y-2 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="p-2.5 rounded-lg bg-white border border-amber-200 cursor-pointer block">
                    <div className="font-semibold text-slate-700 mb-1">
                      After-Repair Photo (Required in before_after mode)
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setRepairAfterImg(await readImageAsBase64(f));
                      }}
                      className="w-full text-[11px]"
                    />
                    {repairAfterImg && (
                      <div className="mt-1 text-[10px] text-emerald-700 font-semibold">
                        Loaded: {repairAfterImg.name}
                      </div>
                    )}
                  </label>
                  <label className="p-2.5 rounded-lg bg-white border border-amber-200 cursor-pointer block">
                    <div className="font-semibold text-slate-700 mb-1">
                      Before Photo Reference (Optional Override)
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setRepairBeforeImg(await readImageAsBase64(f));
                      }}
                      className="w-full text-[11px]"
                    />
                    {repairBeforeImg && (
                      <div className="mt-1 text-[10px] text-emerald-700 font-semibold">
                        Loaded: {repairBeforeImg.name}
                      </div>
                    )}
                  </label>
                </div>
                <input
                  type="text"
                  value={repairNote}
                  onChange={(e) => setRepairNote(e.target.value)}
                  placeholder="Field officer repair inspection note..."
                  className="w-full border border-amber-200 rounded-lg px-2.5 py-1.5 bg-white"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-amber-900">
                    Policy: AI alone never proves repair; missing EXIF metadata asks for review without accusing fraud.
                  </span>
                  <button
                    type="submit"
                    disabled={submittingRepair}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-50"
                  >
                    {submittingRepair ? "Checking Forensics..." : "Run Repair Evidence Check"}
                  </button>
                </div>
              </form>

              {repairReport && (
                <div className="p-3 rounded-xl bg-white border border-amber-200 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      Forensic Decision: {repairReport.decision}
                    </span>
                    <span className="text-[11px] text-slate-600">
                      {repairReport.what_changed}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                    <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200">
                      <div className="font-bold text-emerald-800 mb-1">
                        Matched ({repairReport.matched?.length || 0})
                      </div>
                      {(repairReport.matched || []).map((m, i) => (
                        <div key={i} className="text-emerald-900">• {m}</div>
                      ))}
                    </div>
                    <div className="p-2 rounded-lg bg-rose-50 border border-rose-200">
                      <div className="font-bold text-rose-800 mb-1">
                        Suspicious ({repairReport.suspicious?.length || 0})
                      </div>
                      {(repairReport.suspicious || []).map((s, i) => (
                        <div key={i} className="text-rose-900">• {s}</div>
                      ))}
                    </div>
                    <div className="p-2 rounded-lg bg-amber-50 border border-amber-200">
                      <div className="font-bold text-amber-800 mb-1">
                        Uncertain ({repairReport.uncertain?.length || 0})
                      </div>
                      {(repairReport.uncertain || []).map((u, i) => (
                        <div key={i} className="text-amber-900">• {u}</div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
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

            {/* Officer Human Action, Reassignment & Field Work-Order */}
            {actionFeedback && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                <div className="font-bold">{actionFeedback.title}</div>
                {actionFeedback.detail && (
                  <div className="mt-0.5 text-emerald-800">
                    {actionFeedback.detail}
                  </div>
                )}
              </div>
            )}
            {drawerError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                {drawerError}
              </div>
            )}

            <section className="space-y-2 p-4 rounded-xl bg-indigo-50/60 border border-indigo-200">
              <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-800">
                Human Officer Review &amp; Resolution (Notifies Citizen via Email &amp; SMS)
              </h4>
              {selectedTicket.has_incomplete_tasks && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 font-semibold">
                  Closure Locked: Complete all linked department tasks above before resolving this grievance.
                </div>
              )}
              <textarea
                rows={2}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder="Enter field inspection notes or official resolution message..."
                className="w-full text-xs border border-indigo-200 rounded-lg p-2.5 bg-white"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={humanSignedOff}
                    onChange={(e) => setHumanSignedOff(e.target.checked)}
                    className="rounded border-indigo-300 text-indigo-600"
                  />
                  Human Reviewer Sign-Off Override
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleOfficerResolve("In Progress")}
                    className="px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    {updating ? "Updating..." : "Mark In Progress"}
                  </button>
                  <button
                    type="button"
                    disabled={updating || Boolean(selectedTicket.has_incomplete_tasks)}
                    onClick={() => handleOfficerResolve("Resolved")}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {updating ? "Saving..." : "Approve & Resolve Ticket"}
                  </button>
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <form
                onSubmit={handleReassignTicket}
                className="space-y-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200"
              >
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5 text-indigo-600" />
                  Reassign Dept / Assignee
                </h4>
                <select
                  aria-label="Reassign department"
                  value={reassignDeptId}
                  onChange={(e) => setReassignDeptId(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                >
                  {departmentOptions.map((d) => (
                    <option key={d.department_id} value={d.department_id}>
                      {d.department_id} • {d.department_name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={reassignAssignee}
                  onChange={(e) => setReassignAssignee(e.target.value)}
                  placeholder="Assignee officer / unit role"
                  className="w-full text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                />
                <button
                  type="submit"
                  disabled={reassigning}
                  className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {reassigning ? "Reassigning..." : "Save Reassignment"}
                </button>
              </form>

              <form
                onSubmit={handleDispatchWorkOrder}
                className="space-y-2 p-3.5 rounded-xl bg-amber-50/60 border border-amber-200"
              >
                <h4 className="text-xs font-bold uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
                  <ClipboardList className="w-3.5 h-3.5 text-amber-700" />
                  Dispatch Field Work-Order
                </h4>
                <select
                  aria-label="Work order priority"
                  value={workOrderPriority}
                  onChange={(e) => setWorkOrderPriority(e.target.value)}
                  className="w-full text-xs border border-amber-200 rounded-lg px-2.5 py-1.5 bg-white"
                >
                  <option value="CRITICAL">CRITICAL Priority</option>
                  <option value="HIGH">HIGH Priority</option>
                  <option value="MEDIUM">MEDIUM Priority</option>
                </select>
                <input
                  type="text"
                  required
                  value={workOrderInstructions}
                  onChange={(e) => setWorkOrderInstructions(e.target.value)}
                  placeholder="Field crew action instructions..."
                  className="w-full text-xs border border-amber-200 rounded-lg px-2.5 py-1.5 bg-white"
                />
                <button
                  type="submit"
                  disabled={
                    dispatchingWorkOrder ||
                    workOrderInstructions.trim().length < 3
                  }
                  className="w-full py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {dispatchingWorkOrder
                    ? "Dispatching..."
                    : "Dispatch Work Order"}
                </button>
              </form>
            </div>

            {/* Extension 07: Unified Audit, Policy, Transfer & Escalation Timeline */}
            <section className="space-y-2 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <History className="w-4 h-4 text-indigo-600" />
                Unified Ticket Timeline ({selectedTicket.ticket_id})
              </h4>
              {drawerTimeline?.audit_timeline?.length > 0 ? (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1 text-xs">
                  {drawerTimeline.audit_timeline.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-2 rounded-lg bg-white border border-slate-200 space-y-0.5"
                    >
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-bold text-indigo-700">{ev.action_type}</span>
                        <span className="text-slate-400">
                          {ev.actor} • {String(ev.timestamp || "").slice(0, 19).replace("T", " ")}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-700">{ev.reasoning}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No timeline events recorded yet.</p>
              )}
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

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
    return { dot: "bg-[#b91c1c]", text: "text-[#991b1b]" };
  }
  if (["NEGATIVE", "FRUSTRATED", "CONCERNED"].some((k) => s.includes(k))) {
    return { dot: "bg-[#b45309]", text: "text-[#b45309]" };
  }
  return { dot: "bg-[#b9c6db]", text: "text-[#0d2429]" };
}

function deriveApprovalInfo(g) {
  const explicit = String(g?.approval_status || "").toUpperCase();
  if (explicit === "NOT_APPROVED") {
    return { code: "NOT_APPROVED", label: g?.approval_label || "Not Approved", dot: "#b91c1c", textClass: "text-[#991b1b]", bgClass: "bg-[#fdeaea] border-[#f2b8b5]" };
  }
  if (explicit === "PENDING_APPROVAL") {
    return { code: "PENDING_APPROVAL", label: g?.approval_label || "Pending Approval", dot: "#b45309", textClass: "text-[#9a3412]", bgClass: "bg-[#fceee6] border-[#f2b59b]" };
  }
  if (explicit === "APPROVED") {
    return { code: "APPROVED", label: g?.approval_label || "Approved", dot: "#15803d", textClass: "text-[#15803d]", bgClass: "bg-[#edf6d4] border-[#b9d95e]" };
  }
  const s = String(g?.status || "").toLowerCase();
  if (["not approved", "rejected", "declined"].includes(s)) {
    return { code: "NOT_APPROVED", label: "Not Approved", dot: "#b91c1c", textClass: "text-[#991b1b]", bgClass: "bg-[#fdeaea] border-[#f2b8b5]" };
  }
  if (["human review required", "disputed_reopened"].includes(s) || Boolean(g?.human_intervention_required)) {
    return { code: "PENDING_APPROVAL", label: "Pending Approval", dot: "#b45309", textClass: "text-[#9a3412]", bgClass: "bg-[#fceee6] border-[#f2b59b]" };
  }
  return { code: "APPROVED", label: s === "in progress" ? "Approved (In Progress)" : "Approved", dot: "#15803d", textClass: "text-[#15803d]", bgClass: "bg-[#edf6d4] border-[#b9d95e]" };
}

function isTerminalTicket(g) {
  const s = String(g?.status || "").trim().toLowerCase();
  return ["resolved", "closed", "not approved", "rejected", "declined", "auto_resolved"].includes(s);
}

function hasActiveSlaAlert(g) {
  return Boolean(g?.escalation_alert_sent) && !isTerminalTicket(g);
}

function ApprovalBadge({ grievance }) {
  const info = deriveApprovalInfo(grievance);
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border font-mono text-[10.5px] font-bold ${info.bgClass} ${info.textClass}`}>
      <span
        className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: info.dot }}
      />
      <span>{info.label}</span>
    </span>
  );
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
  const officerDeptId = user?.department_id || null;
  const officerDeptName = user?.department_name || officerDeptId;

  const [statusFilter, setStatusFilter] = useState("ALL");
  const [departmentFilter, setDepartmentFilter] = useState("ALL");
  const [scopeMode, setScopeMode] = useState("ALL"); // "ALL" | "DIRECT" | "MULTI"
  const [talukaFilter, setTalukaFilter] = useState("ALL");
  const [clusterFilter, setClusterFilter] = useState("");
  const [groupByIncident, setGroupByIncident] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [slaAlertsOnly, setSlaAlertsOnly] = useState(false);
  const triageTableRef = useRef(null);

  const [selectedTicket, setSelectedTicket] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");
  const [humanSignedOff, setHumanSignedOff] = useState(false);
  const [reassignDeptId, setReassignDeptId] = useState("");
  const [reassignAssignee, setReassignAssignee] = useState("");
  const [slaDaysInput, setSlaDaysInput] = useState("5");
  const [slaDaysReason, setSlaDaysReason] = useState("");
  const [updatingSlaDays, setUpdatingSlaDays] = useState(false);
  const [workOrderPriority, setWorkOrderPriority] = useState("HIGH");
  const [workOrderInstructions, setWorkOrderInstructions] = useState("");

  const [updating, setUpdating] = useState(false);
  const [reassigning, setReassigning] = useState(false);
  const [dispatchingWorkOrder, setDispatchingWorkOrder] = useState(false);
  const [actionFeedback, setActionFeedback] = useState(null);
  const [drawerError, setDrawerError] = useState("");
  const [confirmingClusterId, setConfirmingClusterId] = useState(null);
  const [clusterActionNote, setClusterActionNote] = useState("");
  const [clusterHumanOverride, setClusterHumanOverride] = useState(false);
  const [updatingCluster, setUpdatingCluster] = useState(false);
  const [clusterActionFeedback, setClusterActionFeedback] = useState(null);

  // Officer Console top-level aligned section tabs
  const [activeSectionTab, setActiveSectionTab] = useState("triage"); // "triage" | "sla" | "duplicates" | "hotspots" | "governance"

  // Governance Workbench: Extensions 01 & 07 (Policy Packs + Simulated Clock)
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

  // Mock Grievance History (800-case RAG & Duration corpus explorer)
  const [historyData, setHistoryData] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyActorFilter, setHistoryActorFilter] = useState("ALL");
  const [historyTalukaFilter, setHistoryTalukaFilter] = useState("");
  const [historyQuery, setHistoryQuery] = useState("");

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

  const loadHistoricalCorpus = useCallback(
    async ({
      q = historyQuery,
      taluka = historyTalukaFilter,
      resolution_actor = historyActorFilter,
    } = {}) => {
      setHistoryLoading(true);
      try {
        const res = await api.grievanceHistory({
          q: q.trim() || undefined,
          taluka: taluka || undefined,
          resolution_actor: resolution_actor !== "ALL" ? resolution_actor : undefined,
          limit: 25,
        });
        setHistoryData(res);
      } catch {
        // Keep last loaded data on transient failure
      } finally {
        setHistoryLoading(false);
      }
    },
    [historyQuery, historyTalukaFilter, historyActorFilter]
  );

  useEffect(() => {
    loadGovernanceState();
  }, [loadGovernanceState]);

  useEffect(() => {
    if (activeSectionTab === "governance" && workbenchTab === "history") {
      loadHistoricalCorpus();
    }
  }, [activeSectionTab, workbenchTab, loadHistoricalCorpus]);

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
    setSlaDaysInput(String(ticket.sla_days || 5));
    setSlaDaysReason("");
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
    const autoResolved = grievances.filter((g) => {
      const s = String(g.status || "").trim().toLowerCase();
      return s === "resolved" || s === "closed" || s === "auto_resolved";
    }).length;
    const approvedCount = grievances.filter(
      (g) => deriveApprovalInfo(g).code === "APPROVED"
    ).length;
    const approvedInProgress = Math.max(0, approvedCount - autoResolved);
    const notApprovedCount = grievances.filter(
      (g) => deriveApprovalInfo(g).code === "NOT_APPROVED"
    ).length;
    const humanReview = grievances.filter(
      (g) => deriveApprovalInfo(g).code === "PENDING_APPROVAL"
    ).length;
    const openCasesCount = grievances.filter((g) => !isTerminalTicket(g)).length;
    const slaAlerts = grievances.filter((g) => hasActiveSlaAlert(g)).length;
    return {
      total,
      autoResolved,
      approvedCount,
      approvedInProgress,
      notApprovedCount,
      humanReview,
      openCasesCount,
      slaAlerts,
    };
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

  useEffect(() => {
    setDepartmentFilter("ALL");
    setScopeMode("ALL");
  }, [officerDeptId]);

  const scopeSummary = useMemo(() => {
    const multiCount = grievances.filter((g) => Boolean(g.is_multi_department)).length;
    const directCount = officerDeptId
      ? grievances.filter((g) => g.department_id === officerDeptId).length
      : grievances.length;
    return { total: grievances.length, directCount, multiCount };
  }, [grievances, officerDeptId]);

  const filteredGrievances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return grievances.filter((g) => {
      if (statusFilter !== "ALL") {
        if (statusFilter === "APPROVAL:APPROVED" || statusFilter === "APPROVAL:NOT_APPROVED" || statusFilter === "APPROVAL:PENDING_APPROVAL") {
          const targetCode = statusFilter.split(":")[1];
          if (deriveApprovalInfo(g).code !== targetCode) return false;
        } else if (g.status !== statusFilter) {
          return false;
        }
      }
      if (scopeMode === "MULTI" && !g.is_multi_department) return false;
      if (scopeMode === "DIRECT") {
        if (officerDeptId) {
          if (g.department_id !== officerDeptId || g.is_multi_department) return false;
        } else if (g.is_multi_department) {
          return false;
        }
      }
      if (departmentFilter !== "ALL") {
        const matchesPrimary = g.department_id === departmentFilter;
        const matchesInvolved = (g.involved_departments || []).some(
          (d) => d.department_id === departmentFilter
        );
        if (!matchesPrimary && !matchesInvolved) return false;
      }
      if (talukaFilter !== "ALL" && g.taluka !== talukaFilter) return false;
      if (clusterFilter && g.incident_id !== clusterFilter) return false;
      if (sensitiveOnly && !g.sensitive) return false;
      if (slaAlertsOnly && !hasActiveSlaAlert(g)) return false;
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
    scopeMode,
    officerDeptId,
    searchQuery,
    sensitiveOnly,
    slaAlertsOnly,
  ]);

  const duplicateGroups = useMemo(() => {
    const ticketsByIncident = new Map();
    grievances.forEach((g) => {
      if (!g.incident_id) return;
      if (!ticketsByIncident.has(g.incident_id)) {
        ticketsByIncident.set(g.incident_id, []);
      }
      ticketsByIncident.get(g.incident_id).push(g);
    });

    const seen = new Set();
    const groups = [];
    (observability?.incident_clusters || []).forEach((c) => {
      const linked = ticketsByIncident.get(c.incident_id) || [];
      const totalCount = Math.max(
        c.ticket_count || 0,
        linked.length,
        Array.isArray(c.ticket_ids) ? c.ticket_ids.length : 0
      );
      if (totalCount > 1) {
        seen.add(c.incident_id);
        groups.push({
          ...c,
          ticket_count: totalCount,
          tickets: linked,
          ticket_ids:
            linked.length > 0
              ? linked.map((t) => t.ticket_id)
              : Array.isArray(c.ticket_ids)
                ? c.ticket_ids
                : [],
        });
      }
    });

    ticketsByIncident.forEach((linked, incId) => {
      if (!seen.has(incId) && linked.length > 1) {
        const first = linked[0];
        groups.push({
          incident_id: incId,
          root_summary: first.description || first.raw_input || "Clustered civic incident",
          taluka: first.taluka || "Nanded",
          category_id: first.category_id,
          ticket_count: linked.length,
          holistic_priority_score: first.holistic_priority_score || 0,
          status: "OPEN",
          tickets: linked,
          ticket_ids: linked.map((t) => t.ticket_id),
        });
      }
    });

    return groups.sort(
      (a, b) =>
        (b.holistic_priority_score || 0) - (a.holistic_priority_score || 0) ||
        (b.ticket_count || 0) - (a.ticket_count || 0)
    );
  }, [observability, grievances]);

  const selectedDuplicateGroup = useMemo(
    () => duplicateGroups.find((g) => g.incident_id === clusterFilter) || null,
    [duplicateGroups, clusterFilter]
  );

  const clusterMetaByIncident = useMemo(() => {
    const mp = new Map();
    (observability?.incident_clusters || []).forEach((c) => {
      if (c.incident_id) mp.set(c.incident_id, c);
    });
    duplicateGroups.forEach((g) => {
      if (g.incident_id) mp.set(g.incident_id, g);
    });
    return mp;
  }, [observability, duplicateGroups]);

  const groupedFilteredSections = useMemo(() => {
    if (!groupByIncident && !clusterFilter) return [];
    const bucketMap = new Map();
    filteredGrievances.forEach((g) => {
      const key = g.incident_id || `SOLO-${g.ticket_id}`;
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          key,
          incidentId: g.incident_id || null,
          meta: g.incident_id ? clusterMetaByIncident.get(g.incident_id) || null : null,
          tickets: [],
        });
      }
      bucketMap.get(key).tickets.push(g);
    });
    return Array.from(bucketMap.values()).sort((a, b) => {
      const aCount = a.tickets.length;
      const bCount = b.tickets.length;
      if (bCount !== aCount) return bCount - aCount;
      const aPrio = a.meta?.holistic_priority_score ?? a.tickets[0]?.holistic_priority_score ?? 0;
      const bPrio = b.meta?.holistic_priority_score ?? b.tickets[0]?.holistic_priority_score ?? 0;
      return bPrio - aPrio;
    });
  }, [filteredGrievances, groupByIncident, clusterFilter, clusterMetaByIncident]);

  const handleToggleDuplicateGroup = useCallback((incidentId) => {
    setClusterFilter((prev) => {
      const next = prev === incidentId ? "" : incidentId;
      if (next) {
        setGroupByIncident(true);
      }
      return next;
    });
  }, []);

  const slaAlertItems = useMemo(() => {
    const escalationAuditMap = new Map();
    (observability?.audit_logs || []).forEach((a) => {
      if (
        (a.action_type === "PREEMPTIVE_SLA_ESCALATION" ||
          a.action_type === "PREEMPTIVE_SLA_SCAN_ALERT") &&
        a.ticket_id &&
        !escalationAuditMap.has(a.ticket_id)
      ) {
        escalationAuditMap.set(a.ticket_id, a.reasoning);
      }
    });
    return grievances
      .filter((g) => hasActiveSlaAlert(g))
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

  const handleClusterStatusUpdate = async (incidentId, newStatus) => {
    if (!incidentId || updatingCluster) return;
    setUpdatingCluster(true);
    setClusterActionFeedback(null);
    try {
      const note =
        clusterActionNote.trim() ||
        (newStatus === "Resolved"
          ? "Root incident resolved by authorized officer across linked reports."
          : `Incident cluster marked ${newStatus} by officer.`);
      const res = await api.updateIncidentClusterStatus(incidentId, {
        status: newStatus,
        resolution_text: newStatus === "Resolved" ? note : undefined,
        officer_name: user?.name || "District Duty Officer",
        notes: note,
        human_verified_override: clusterHumanOverride,
      });
      setClusterActionNote("");
      setClusterActionFeedback(res);
      await onDataChanged();
    } catch (err) {
      setClusterActionFeedback({
        error: err.message || "Failed to update incident cluster.",
      });
    } finally {
      setUpdatingCluster(false);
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
            : newStatus === "Not Approved"
            ? resolutionNote.trim()
            : undefined,
        officer_name: user?.name || "District Duty Officer",
        notes:
          resolutionNote.trim() ||
          (newStatus === "Approved"
            ? "Complaint approved by officer for department execution."
            : `Officer transitioned ticket to ${newStatus}.`),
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

  const handleUpdateSlaDays = async (e) => {
    e.preventDefault();
    if (!selectedTicket || updatingSlaDays) return;
    const parsedDays = parseInt(slaDaysInput, 10);
    if (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 90) {
      setDrawerError("SLA resolution days must be a whole number between 1 and 90.");
      return;
    }
    setUpdatingSlaDays(true);
    setDrawerError("");
    try {
      const res = await api.updateGrievanceSlaDays(selectedTicket.ticket_id, {
        sla_days: parsedDays,
        reason: slaDaysReason.trim(),
        officer_name: user?.name || "Department Duty Officer",
      });
      setSelectedTicket(res.ticket);
      setSlaDaysInput(String(res.ticket.sla_days || parsedDays));
      setSlaDaysReason("");
      const emailInfo = res.notifications?.email;
      const smsInfo = res.notifications?.sms;
      setActionFeedback({
        title: `SLA timeline updated: ${res.previous_sla_days}d -> ${res.new_sla_days}d (Email & complaint chat updated)`,
        detail: [
          emailInfo ? `Email (${emailInfo.channel}): ${emailInfo.to}` : null,
          smsInfo ? `SMS (${smsInfo.channel}): ${smsInfo.to}` : null,
        ]
          .filter(Boolean)
          .join(" • "),
      });
      await Promise.all([loadDrawerDetails(selectedTicket.ticket_id), onDataChanged()]);
    } catch (err) {
      setDrawerError(err.message || "Failed to update complaint SLA days.");
    } finally {
      setUpdatingSlaDays(false);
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

  const renderTriageRow = (g) => {
    const sent = getSentimentStyle(g.sentiment);
    return (
      <tr
        key={g.ticket_id}
        onClick={() => openTicketDrawer(g)}
        className="hover:bg-[#edf0e9] cursor-pointer transition"
      >
        <td className="px-4 py-3.5 align-top">
          <div className="font-mono text-xs text-[#28645b]">{g.ticket_id}</div>
          <div className="mt-1 flex items-center gap-1.5 font-mono text-xs">
            {g.identity_hiding ? (
              <span className="v-chip">
                <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
                <Lock className="w-3 h-3 text-[#b91c1c]" />
                <span className="text-[#991b1b]">{g.citizen_name}</span>
              </span>
            ) : (
              <span className="text-[#0d2429]">{g.citizen_name || "Anonymous"}</span>
            )}
          </div>
          {g.sensitive && (
            <span className="mt-1.5 v-chip">
              <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
              <span className="text-[#991b1b]">SENSITIVE</span>
            </span>
          )}
        </td>

        <td className="px-4 py-3.5 align-top max-w-xs">
          <div className="font-mono text-[#0d2429] text-xs">
            {g.category_id} • {g.category || "Unmapped"}
          </div>
          <div className="text-xs text-[#647478] truncate mt-0.5">
            {g.description || g.raw_input}
          </div>
          <div className="font-mono text-[11px] text-[#647478] mt-0.5">
            {g.department_name} ({g.taluka || "N/A"})
          </div>
          {g.is_multi_department && (
            <div className="mt-1 inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded-full bg-[#ddd9f4] border border-[#c4bee8] text-[#0d2429] font-mono text-[10px] font-bold">
              <span>MULTI-DEPT:</span>
              <span>
                {(g.involved_departments || []).map((d) => d.department_id).join(" · ")}
              </span>
            </div>
          )}
        </td>

        <td className="px-4 py-3.5 align-top max-w-[230px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="v-chip">
              <span className={`w-1.5 h-1.5 rounded-full ${sent.dot}`} />
              <span className={sent.text}>{g.sentiment || "NEUTRAL"}</span>
            </span>
            <span className="font-mono text-[11px] text-[#0d2429]">
              {Math.round((g.confidence || 0) * 100)}%
            </span>
          </div>
          <p
            title={g.policy_gate_reason || ""}
            className="font-mono text-[11px] text-[#647478] truncate mt-1.5"
          >
            {g.policy_gate_reason || "Standard policy routing"}
          </p>
        </td>

        <td className="px-4 py-3.5 align-top">
          <div className="font-mono text-xs text-[#0d2429]">{g.incident_id || "—"}</div>
          <span className="v-chip mt-1">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                (g.incident_ticket_count || 1) > 1 ? "bg-[#28645b]" : "bg-[#b9c6db]"
              }`}
            />
            <span>{g.incident_ticket_count || 1} LINKED</span>
          </span>
        </td>

        <td className="px-4 py-3.5 align-top font-mono">
          <div className="text-sm font-semibold text-[#0d2429]">
            {g.holistic_priority_score ?? "—"}
          </div>
          <span className="text-[11px] text-[#647478]">URG: {g.urgency}</span>
        </td>

        <td className="px-4 py-3.5 align-top font-mono">
          <div className="flex items-center gap-2">
            <div className="w-16 h-1.5 bg-[#dfe3dc] rounded-sm overflow-hidden">
              <div
                className={`h-full rounded-sm ${
                  hasActiveSlaAlert(g) ? "bg-[#b45309]" : "bg-[#15803d]"
                }`}
                style={{
                  width: `${Math.min(100, Math.round((g.predicted_breach_risk || 0) * 100))}%`,
                }}
              />
            </div>
            <span className="text-xs text-[#0d2429]">
              {Math.round((g.predicted_breach_risk || 0) * 100)}%
            </span>
          </div>
          {hasActiveSlaAlert(g) && (
            <span className="mt-1.5 v-chip">
              <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
              <span className="text-[#b45309]">BREACH ALERT</span>
            </span>
          )}
        </td>

        <td className="px-4 py-3.5 align-top space-y-1.5">
          <div>
            <ApprovalBadge grievance={g} />
          </div>
          <StatusPill status={g.status} />
          <div className="font-mono text-[10px] text-[#647478]">
            L{g.escalation_level || 1} • {g.policy_version || "V1"}
          </div>
          {g.human_intervention_required && (
            <div className="v-chip">
              <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
              <span className="text-[#991b1b]">INTERVENTION REQ</span>
            </div>
          )}
        </td>
      </tr>
    );
  };

  const activePolicyVersion =
    policyState?.active_version || observability?.active_policy_version || "V1";
  const hotspotBadgeCount =
    recurringHotspots.length +
    bottlenecks.length +
    (hotspotAnalysis.recurring_root_causes?.length || 0);
  const sectionTabs = [
    {
      id: "triage",
      label: "Triage Queue",
      badge: `${filteredGrievances.length}`,
      desc: "Inspect complaints, approve/decline & run task actions",
      icon: ClipboardList,
    },
    {
      id: "sla",
      label: "SLA Breach Alerts",
      badge: `${slaAlertItems.length}`,
      desc: "Early p75/p80 warnings before SLA deadline expires",
      icon: AlertOctagon,
    },
    {
      id: "duplicates",
      label: "Duplicate Groups",
      badge: `${duplicateGroups.length}`,
      desc: "Group related reports while preserving each citizen ID",
      icon: Layers,
    },
    {
      id: "hotspots",
      label: "Hotspots & Backlogs",
      badge: `${hotspotBadgeCount}`,
      desc: "Recurring root causes, dept bottlenecks & inspections",
      icon: Flame,
    },
    {
      id: "governance",
      label: "Policy & Clock Lab",
      badge: activePolicyVersion,
      desc: "Live V1–V4 policy hot-swap, rollback & simulated clock",
      icon: Settings,
    },
  ];
  const hasActiveQueueFilters = Boolean(
    searchQuery.trim() ||
      sensitiveOnly ||
      slaAlertsOnly ||
      groupByIncident ||
      clusterFilter ||
      talukaFilter !== "ALL" ||
      departmentFilter !== "ALL" ||
      statusFilter !== "ALL"
  );
  const resetQueueFilters = () => {
    setSearchQuery("");
    setSensitiveOnly(false);
    setSlaAlertsOnly(false);
    setGroupByIncident(false);
    setClusterFilter("");
    setTalukaFilter("ALL");
    setDepartmentFilter("ALL");
    setStatusFilter("ALL");
  };

  return (
    <div className="space-y-5">
      {/* Department Portal Scope Banner */}
      <div className="card-paper p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full bg-[#0d2429] text-[#d8f27b] font-mono text-[11px] font-bold">
              {officerDeptId ? `DEPT PORTAL • ${officerDeptId}` : "DISTRICT COORDINATOR • ALL DEPTS"}
            </span>
            <h2 className="text-sm sm:text-base font-extrabold text-[#0d2429]">
              {officerDeptId
                ? `${officerDeptName} Queue`
                : "Cross-Department Oversight Workbench"}
            </h2>
            <span className="v-chip">
              <span className="w-1.5 h-1.5 rounded-full bg-[#15803d]" />
              <span className="text-[#0d2429]">POLICY {activePolicyVersion}</span>
            </span>
            <span className="v-chip">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  clockState?.is_simulated ? "bg-[#28645b]" : "bg-[#15803d]"
                }`}
              />
              <span>
                {clockState?.is_simulated
                  ? `SIM CLOCK ${String(clockState?.effective_now || "").slice(0, 10)}`
                  : "LIVE CLOCK"}
              </span>
            </span>
          </div>
          <p className="text-xs text-[#647478]">
            {officerDeptId
              ? `Showing grievances routed to ${officerDeptId} (${scopeSummary.directCount} direct) plus coordinated multi-department complaints involving ${officerDeptId} subtasks (${scopeSummary.multiCount} multi-dept).`
              : "Full district visibility across all departments, multi-department task DAGs, and live policy packs."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "ALL", label: `All Visible (${scopeSummary.total})` },
            {
              id: "DIRECT",
              label: officerDeptId ? `Direct ${officerDeptId} Only` : "Single-Dept",
            },
            { id: "MULTI", label: `Multi-Dept (${scopeSummary.multiCount})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setScopeMode(item.id)}
              className={`rounded-full px-3 py-1.5 text-[11px] font-extrabold border transition ${
                scopeMode === item.id
                  ? "bg-[#0d2429] text-white border-[#0d2429]"
                  : "bg-[#f7f6f1] text-[#647478] border-[#dfe3dc] hover:border-[#0d2429] hover:text-[#0d2429]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total Grievances"
          value={kpis.total}
          unit="cases"
          icon={<Layers className="w-4 h-4 text-[#28645b]" />}
          sub={`${kpis.openCasesCount} open • ${kpis.autoResolved} closed • ${kpis.notApprovedCount} declined`}
          onClick={() => {
            resetQueueFilters();
            setActiveSectionTab("triage");
          }}
        />
        <KpiCard
          title="Approved / Resolved"
          value={kpis.approvedCount}
          unit="approved"
          icon={<CheckCircle2 className="w-4 h-4 text-[#15803d]" />}
          sub={`${kpis.autoResolved} resolved/closed • ${kpis.approvedInProgress} in progress`}
          onClick={() => {
            setStatusFilter("APPROVAL:APPROVED");
            setActiveSectionTab("triage");
          }}
        />
        <KpiCard
          title="Pending Officer Approval"
          value={kpis.humanReview}
          unit="held"
          icon={<ShieldAlert className="w-4 h-4 text-[#b91c1c]" />}
          sub="Needs human approval decision"
          onClick={() => {
            setStatusFilter("APPROVAL:PENDING_APPROVAL");
            setActiveSectionTab("triage");
          }}
        />
        <KpiCard
          title="Open-Case SLA Alerts"
          value={kpis.slaAlerts}
          unit="alerts"
          icon={<AlertOctagon className="w-4 h-4 text-[#b45309]" />}
          sub={`Of ${kpis.openCasesCount} open cases (cleared on close)`}
          onClick={() => setActiveSectionTab("sla")}
        />
      </div>

      {/* Aligned Feature Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Officer Console Sections"
        className="card-paper p-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 bg-white"
      >
        {sectionTabs.map((tab) => {
          const IconComp = tab.icon;
          const isActive = activeSectionTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveSectionTab(tab.id)}
              className={`flex flex-col justify-between text-left p-3.5 rounded-2xl border transition h-full ${
                isActive
                  ? "bg-[#0d2429] text-white border-[#0d2429] shadow-sm"
                  : "bg-[#f7f6f1] text-[#0d2429] border-[#dfe3dc] hover:bg-[#edf0e9] hover:border-[#28645b]/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold tracking-tight">
                  <IconComp
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? "text-[#d8f27b]" : "text-[#28645b]"
                    }`}
                  />
                  <span>{tab.label}</span>
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full font-mono text-[10.5px] font-bold shrink-0 ${
                    isActive
                      ? "bg-[#d8f27b] text-[#0d2429]"
                      : "bg-white border border-[#dfe3dc] text-[#0d2429]"
                  }`}
                >
                  {tab.badge}
                </span>
              </div>
              <p
                className={`mt-1.5 text-[11px] leading-snug ${
                  isActive ? "text-white/80" : "text-[#647478]"
                }`}
              >
                {tab.desc}
              </p>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Officer Triage Queue */}
      {activeSectionTab === "triage" && (
      <div ref={triageTableRef} className="card-paper overflow-hidden">
        <div className="px-5 py-4 border-b border-[#dfe3dc] flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-medium text-[#0d2429] tracking-tight">
                Officer Triage Queue <span className="font-mono text-[#28645b]">({filteredGrievances.length})</span>
              </h2>
              <p className="font-mono text-xs text-[#647478]">
                Click any row to inspect Policy Gate reasoning, photo evidence, RAG precedents &amp; approve/decline cases
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {clusterFilter && (
                <span className="v-chip">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                  <span className="text-[#0d2429]">CLUSTER: {clusterFilter}</span>
                  <button
                    type="button"
                    onClick={() => setClusterFilter("")}
                    className="text-[#647478] hover:text-[#0d2429] ml-1"
                    aria-label="Clear cluster filter"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {hasActiveQueueFilters && (
                <button
                  type="button"
                  onClick={resetQueueFilters}
                  className="btn-pill btn-ghost px-3 py-1 font-mono text-[11px]"
                >
                  <X className="w-3 h-3" />
                  <span>Clear Filters</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
            <div className="relative md:col-span-5">
              <Search className="w-3.5 h-3.5 text-[#647478] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ticket ID, summary, category, citizen..."
                aria-label="Search grievances"
                className="w-full h-9 pl-8 pr-3 rounded-xl text-xs font-mono border border-[#dfe3dc] bg-[#f7f6f1] text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
              />
            </div>
            <select
              aria-label="Filter by Taluka"
              value={talukaFilter}
              onChange={(e) => setTalukaFilter(e.target.value)}
              className="md:col-span-2 h-9 rounded-xl text-xs font-mono border border-[#dfe3dc] px-2.5 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
              className="md:col-span-3 h-9 rounded-xl text-xs font-mono border border-[#dfe3dc] px-2.5 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
              className="md:col-span-2 h-9 rounded-xl text-xs font-mono border border-[#dfe3dc] px-2.5 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
            >
              <option value="ALL">All Statuses</option>
              <option value="APPROVAL:PENDING_APPROVAL">Pending Approval (Held)</option>
              <option value="APPROVAL:APPROVED">Approved Complaints</option>
              <option value="APPROVAL:NOT_APPROVED">Not Approved / Declined</option>
              <option value="Approved">Approved (Open)</option>
              <option value="Not Approved">Not Approved</option>
              <option value="Human Review Required">Human Review Required</option>
              <option value="DISPUTED_REOPENED">DISPUTED_REOPENED</option>
              <option value="In Progress">In Progress</option>
              <option value="Resolved">Resolved</option>
              <option value="Closed">Closed</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSensitiveOnly((v) => !v)}
              className={`rounded-full px-3 py-1 font-mono text-[11px] border transition ${
                sensitiveOnly
                  ? "bg-[#0d2429] text-white border-[#0d2429]"
                  : "bg-[#f7f6f1] text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
              }`}
            >
              {sensitiveOnly ? "✓ Sensitive Only" : "Sensitive Only"}
            </button>
            <button
              type="button"
              onClick={() => setSlaAlertsOnly((v) => !v)}
              className={`rounded-full px-3 py-1 font-mono text-[11px] border transition ${
                slaAlertsOnly
                  ? "bg-[#0d2429] text-white border-[#0d2429]"
                  : "bg-[#f7f6f1] text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
              }`}
            >
              {slaAlertsOnly ? "✓ SLA Alerts Only" : "SLA Alerts Only"}
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !(groupByIncident || Boolean(clusterFilter));
                setGroupByIncident(next);
                if (!next && clusterFilter) setClusterFilter("");
              }}
              className={`rounded-full px-3 py-1 font-mono text-[11px] border transition ${
                groupByIncident || Boolean(clusterFilter)
                  ? "bg-[#0d2429] text-[#d8f27b] border-[#0d2429]"
                  : "bg-[#f7f6f1] text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
              }`}
            >
              {groupByIncident || Boolean(clusterFilter)
                ? "✓ Grouped by Incident"
                : "Group by Incident"}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-[#dfe3dc] text-sm">
            <thead className="bg-[#f7f6f1] font-mono text-[11px] uppercase tracking-wider text-[#647478]">
              <tr>
                <th className="px-4 py-3 text-left font-normal">Ticket &amp; Citizen</th>
                <th className="px-4 py-3 text-left font-normal">Category &amp; Dept</th>
                <th className="px-4 py-3 text-left font-normal">Sentiment &amp; Policy Gate</th>
                <th className="px-4 py-3 text-left font-normal">Incident Cluster</th>
                <th className="px-4 py-3 text-left font-normal">Priority</th>
                <th className="px-4 py-3 text-left font-normal">SLA Risk</th>
                <th className="px-4 py-3 text-left font-normal">Approval &amp; Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dfe3dc] bg-white">
              {filteredGrievances.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center font-mono text-[#647478] text-xs"
                  >
                    No grievances match the current filters.
                  </td>
                </tr>
              ) : (groupByIncident || clusterFilter) ? (
                groupedFilteredSections.map((section) => {
                  const firstTicket = section.tickets[0];
                  const secHeader = (
                    <tr
                      key={`grp-${section.key}`}
                      className="bg-[#edf0e9]/85 border-t border-b border-[#dfe3dc]"
                    >
                      <td colSpan={7} className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                          <div className="flex flex-wrap items-center gap-2">
                            <Layers className="w-3.5 h-3.5 text-[#28645b]" />
                            <span className="font-bold text-[#28645b]">
                              {section.incidentId || "UNCLUSTERED"}
                            </span>
                            <span className="v-chip">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                              <span>{section.tickets.length} TICKET{section.tickets.length === 1 ? "" : "S"} IN GROUP</span>
                            </span>
                            <span className="text-[#0d2429] font-sans font-medium truncate max-w-md">
                              {section.meta?.root_summary || firstTicket?.description || ""}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[#647478]">
                              {section.meta?.taluka || firstTicket?.taluka || "N/A"} •{" "}
                              {section.meta?.category_id || firstTicket?.category_id} • Priority{" "}
                              <strong className="text-[#0d2429]">
                                {section.meta?.holistic_priority_score ?? firstTicket?.holistic_priority_score ?? "—"}
                              </strong>
                            </span>
                            {section.meta?.status === "CONFIRMED" || section.meta?.status === "RESOLVED" ? (
                              <span className="v-chip">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#15803d]" />
                                <span className="text-[#15803d]">{section.meta.status}</span>
                              </span>
                            ) : (
                              section.incidentId &&
                              section.tickets.length > 1 && (
                                <button
                                  type="button"
                                  disabled={confirmingClusterId === section.incidentId}
                                  onClick={() => handleConfirmCluster(section.incidentId)}
                                  className="btn-pill btn-dark px-2.5 py-0.5 text-[10.5px] disabled:opacity-40"
                                >
                                  {confirmingClusterId === section.incidentId
                                    ? "CONFIRMING..."
                                    : "CONFIRM GROUP"}
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                  const secRows = section.tickets.map(renderTriageRow);
                  return [secHeader, ...secRows];
                })
              ) : (
                filteredGrievances.map(renderTriageRow)
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-2.5 border-t border-[#dfe3dc] bg-[#f7f6f1] font-mono text-[11px] text-[#647478]">
          Note: SLA deadlines, risk scores, AI summaries, RAG precedents, and photo assessments are synthetic hackathon demo values &amp; advisory recommendations.
        </div>
      </div>
      )}

      {/* TAB 2: Generated SLA Breach & Escalation Alerts */}
      {activeSectionTab === "sla" && (
        <div className="card-paper p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dfe3dc] pb-3">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-[#0d2429]">
                <AlertOctagon className="w-4 h-4 text-[#b45309]" />
                Generated SLA Breach &amp; Escalation Alerts ({slaAlertItems.length})
              </div>
              <p className="text-xs text-[#647478] mt-0.5">
                Active open cases projected to exceed 75% of department SLA based on 80th-percentile historical resolution durations (cleared on resolution/closure). Click an alert to inspect.
              </p>
            </div>
            {slaAlertItems.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSlaAlertsOnly(true);
                  setActiveSectionTab("triage");
                }}
                className="btn-pill btn-dark text-[11px] font-mono px-3 py-1.5"
              >
                Open in Triage Queue
              </button>
            )}
          </div>
          {slaAlertItems.length === 0 ? (
            <p className="font-mono text-xs text-[#647478] py-4">
              No active pre-emptive SLA breach alerts right now.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {slaAlertItems.map(({ ticket, alertText }) => (
                <button
                  key={ticket.ticket_id}
                  type="button"
                  onClick={() => openTicketDrawer(ticket)}
                  className="text-left bg-[#f7f6f1] border border-[#dfe3dc] hover:border-[#28645b] p-3.5 text-xs space-y-1.5 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[#28645b] font-semibold">
                      {ticket.ticket_id} • {ticket.department_name || ticket.department_id}
                    </span>
                    <span className="v-chip">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                      <span className="text-[#b45309]">
                        {Math.round((ticket.predicted_breach_risk || 0) * 100)}% RISK
                      </span>
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[#0d2429]">{alertText}</p>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Duplicate Incident Groups */}
      {activeSectionTab === "duplicates" && (
        <div className="card-paper p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dfe3dc] pb-3">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-[#0d2429]">
                <Layers className="w-4 h-4 text-[#28645b]" />
                AI-Suggested Duplicate Incident Groups ({duplicateGroups.length})
              </div>
              <p className="text-xs text-[#647478] mt-0.5">
                Clusters similar open tickets in the same taluka &amp; category within 72h while preserving every citizen&apos;s individual Ticket ID. Click any group to view them grouped together.
              </p>
            </div>
          </div>
          {duplicateGroups.length === 0 ? (
            <p className="font-mono text-xs text-[#647478] py-4">
              No duplicate incident clusters detected yet. Multiple citizen reports for the same issue within 72 hours will automatically appear here.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {duplicateGroups.map((grp) => {
                  const isSelectedGroup = clusterFilter === grp.incident_id;
                  return (
                    <div
                      key={grp.incident_id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleToggleDuplicateGroup(grp.incident_id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleToggleDuplicateGroup(grp.incident_id);
                        }
                      }}
                      className={`text-left p-3.5 text-xs space-y-2.5 border transition cursor-pointer ${
                        isSelectedGroup
                          ? "bg-[#edf0e9] border-[#28645b] ring-1 ring-[#28645b]/30"
                          : "bg-[#f7f6f1] border-[#dfe3dc] hover:border-[#28645b]/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <span className="font-mono text-[#28645b] font-semibold">
                            {grp.incident_id}
                          </span>
                          <p className="text-[#0d2429] font-medium mt-0.5">
                            {grp.root_summary}
                          </p>
                          <p className="font-mono text-[11px] text-[#647478] mt-0.5">
                            {grp.taluka} • {grp.category_id}
                          </p>
                        </div>
                        <div
                          className="text-right shrink-0 space-y-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="v-chip">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                            <span className="text-[#0d2429]">{grp.ticket_count} TICKETS</span>
                          </span>
                          <div className="font-mono text-[11px] text-[#647478]">
                            PRIORITY:{" "}
                            <strong className="text-[#0d2429]">
                              {grp.holistic_priority_score}
                            </strong>
                          </div>
                          {grp.status === "CONFIRMED" || grp.status === "RESOLVED" ? (
                            <span className="v-chip">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#15803d]" />
                              <span className="text-[#15803d]">{grp.status}</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={confirmingClusterId === grp.incident_id}
                              onClick={() => handleConfirmCluster(grp.incident_id)}
                              className="block ml-auto btn-pill btn-dark px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                            >
                              {confirmingClusterId === grp.incident_id
                                ? "CONFIRMING..."
                                : "CONFIRM GROUP"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleDuplicateGroup(grp.incident_id)}
                            className={`block ml-auto rounded-full px-3 py-1 border font-bold text-[11px] ${
                              isSelectedGroup
                                ? "bg-[#28645b] text-white border-[#28645b]"
                                : "bg-white text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                            }`}
                          >
                            {isSelectedGroup ? "GROUPED (SHOWING)" : "GROUP TICKETS"}
                          </button>
                        </div>
                      </div>

                      {/* Related Ticket IDs inside this group */}
                      <div
                        className="pt-2 border-t border-[#dfe3dc] space-y-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="font-mono text-[10px] uppercase tracking-wider text-[#647478]">
                          Tickets in Related Group ({grp.tickets?.length || grp.ticket_ids?.length || 0}):
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {grp.tickets && grp.tickets.length > 0
                            ? grp.tickets.map((t) => (
                                <button
                                  key={t.ticket_id}
                                  type="button"
                                  onClick={() => openTicketDrawer(t)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-[#dfe3dc] hover:border-[#28645b] font-mono text-[10.5px] text-[#0d2429] transition"
                                  title={`${t.ticket_id}: ${t.description || t.raw_input || ""}`}
                                >
                                  <span className="text-[#28645b] font-semibold">
                                    {t.ticket_id}
                                  </span>
                                  <span className="text-[#647478]">• {t.status}</span>
                                </button>
                              ))
                            : (grp.ticket_ids || []).map((tid) => (
                                <span
                                  key={tid}
                                  className="inline-flex items-center px-2.5 py-1 rounded-full bg-white border border-[#dfe3dc] font-mono text-[10.5px] text-[#28645b]"
                                >
                                  {tid}
                                </span>
                              ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Expanded Grouped View when clicking any duplicate incident group */}
              {selectedDuplicateGroup && (
                <div className="border border-[#28645b]/50 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dfe3dc] pb-2.5">
                    <div className="space-y-0.5">
                      <div className="font-mono text-xs font-bold text-[#28645b] flex items-center gap-2">
                        <Layers className="w-4 h-4" />
                        <span>
                          GROUPED CLUSTER: {selectedDuplicateGroup.incident_id} (
                          {selectedDuplicateGroup.tickets.length} Related Tickets)
                        </span>
                      </div>
                      <p className="text-xs text-[#0d2429]">
                        {selectedDuplicateGroup.root_summary} • {selectedDuplicateGroup.taluka} •{" "}
                        {selectedDuplicateGroup.category_id} • Priority{" "}
                        <strong>{selectedDuplicateGroup.holistic_priority_score}</strong>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveSectionTab("triage")}
                        className="btn-pill btn-dark px-3 py-1 font-mono text-[11px]"
                      >
                        Open in Triage Queue
                      </button>
                      <button
                        type="button"
                        onClick={() => setClusterFilter("")}
                        className="btn-pill btn-ghost px-3 py-1 font-mono text-[11px]"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Ungroup / Show All</span>
                      </button>
                    </div>
                  </div>

                  {selectedDuplicateGroup.tickets.length === 0 ? (
                    <p className="font-mono text-xs text-[#647478]">
                      No tickets visible under current scope for this group.
                    </p>
                  ) : (
                    <>
                      <div className="p-3 border border-[#dfe3dc] bg-[#f7f6f1] space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#28645b]">
                            Group Action • Update All Linked Tickets &amp; Notify Each Citizen
                          </span>
                          <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#647478] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={clusterHumanOverride}
                              onChange={(e) => setClusterHumanOverride(e.target.checked)}
                              className="rounded border-[#dfe3dc]"
                            />
                            <span>Human Sign-Off Override</span>
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={clusterActionNote}
                            onChange={(e) => setClusterActionNote(e.target.value)}
                            placeholder="Resolution / status note sent individually to every citizen in this group..."
                            className="flex-1 min-w-[220px] bg-white rounded-xl border border-[#dfe3dc] px-3 py-1.5 text-xs text-[#0d2429] placeholder:text-[#647478]/65 focus:outline-none focus:border-[#28645b]"
                          />
                          <button
                            type="button"
                            disabled={updatingCluster}
                            onClick={() =>
                              handleClusterStatusUpdate(
                                selectedDuplicateGroup.incident_id,
                                "Approved"
                              )
                            }
                            className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
                          >
                            Approve Group
                          </button>
                          <button
                            type="button"
                            disabled={updatingCluster}
                            onClick={() =>
                              handleClusterStatusUpdate(
                                selectedDuplicateGroup.incident_id,
                                "In Progress"
                              )
                            }
                            className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
                          >
                            Mark In Progress
                          </button>
                          <button
                            type="button"
                            disabled={updatingCluster}
                            onClick={() =>
                              handleClusterStatusUpdate(
                                selectedDuplicateGroup.incident_id,
                                "Resolved"
                              )
                            }
                            className="btn-pill btn-dark px-3.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
                          >
                            {updatingCluster
                              ? "Updating..."
                              : "Resolve All & Notify Every Citizen"}
                          </button>
                        </div>
                        {clusterActionFeedback &&
                          (clusterActionFeedback.error ? (
                            <p className="font-mono text-[11px] text-[#991b1b]">
                              {clusterActionFeedback.error}
                            </p>
                          ) : (
                            <div className="font-mono text-[11px] space-y-1 text-[#0d2429]">
                              <div className="text-[#15803d] font-semibold">
                                Updated {clusterActionFeedback.updated_count}/
                                {clusterActionFeedback.total_linked} ticket(s) in{" "}
                                {clusterActionFeedback.incident_id} (Cluster:{" "}
                                {clusterActionFeedback.cluster_status})
                                {clusterActionFeedback.updated_tickets?.length > 0
                                  ? ` — Individual Email & SMS sent for ${clusterActionFeedback.updated_tickets
                                      .map((u) => u.ticket_id)
                                      .join(", ")}`
                                  : ""}
                              </div>
                              {Array.isArray(clusterActionFeedback.skipped_tickets) &&
                                clusterActionFeedback.skipped_tickets.length > 0 && (
                                  <div className="text-[#b45309]">
                                    Skipped ({clusterActionFeedback.skipped_tickets.length}):{" "}
                                    {clusterActionFeedback.skipped_tickets
                                      .map((s) => `${s.ticket_id} (${s.reason})`)
                                      .join(" • ")}
                                  </div>
                                )}
                            </div>
                          ))}
                      </div>

                      <div className="divide-y divide-[#dfe3dc] border border-[#dfe3dc] bg-[#f7f6f1]">
                        {selectedDuplicateGroup.tickets.map((t) => (
                          <button
                            key={t.ticket_id}
                            type="button"
                            onClick={() => openTicketDrawer(t)}
                            className="w-full text-left p-3 hover:bg-[#edf0e9] transition flex flex-wrap items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 font-mono">
                                <span className="text-[#28645b] font-bold">
                                  {t.ticket_id}
                                </span>
                                <span className="text-[#647478]">•</span>
                                <span className="text-[#0d2429]">
                                  {t.identity_hiding ? t.citizen_name : t.citizen_name || "Anonymous"}
                                </span>
                                <span className="text-[#647478]">
                                  • {String(t.created_at || "").slice(0, 10) || "Recent"}
                                </span>
                              </div>
                              <p className="text-[#0d2429] truncate">
                                {t.description || t.raw_input}
                              </p>
                              <div className="font-mono text-[11px] text-[#647478] truncate">
                                {t.location || t.taluka || "N/A"} • {t.department_name || t.department_id}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <ApprovalBadge grievance={t} />
                              <StatusPill status={t.status} />
                              <span className="v-chip">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                                <span>{Math.round((t.predicted_breach_risk || 0) * 100)}% SLA</span>
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 4: Hotspots, Root Causes & Department Bottlenecks */}
      {activeSectionTab === "hotspots" && (
        <div className="space-y-4">
          {recurringHotspots.length === 0 &&
          bottlenecks.length === 0 &&
          !(hotspotAnalysis.single_event_bursts?.length > 0) &&
          !(hotspotAnalysis.recurring_root_causes?.length > 0) ? (
            <div className="card-paper p-5">
              <p className="font-mono text-xs text-[#647478]">
                No systemic hotspots, bottlenecks, or recurring root-cause patterns detected yet.
              </p>
            </div>
          ) : (
            <>
              {(recurringHotspots.length > 0 || bottlenecks.length > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {recurringHotspots.length > 0 && (
                    <div className="card-paper p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                          <Flame className="w-4 h-4 text-[#0d2429]" />
                          Recurring Systemic Hotspots ({recurringHotspots.length})
                        </h3>
                        <span className="font-mono text-[11px] text-[#647478]">
                          Agent 05 Predictive Scan
                        </span>
                      </div>
                      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                        {recurringHotspots.map((hs) => (
                          <div
                            key={hs.incident_id}
                            className="p-2.5 border border-[#dfe3dc] bg-[#f7f6f1] text-xs flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-[#28645b]">
                                {hs.incident_id} • {hs.taluka}
                              </div>
                              <p className="text-[#0d2429] font-medium truncate">
                                {hs.root_summary}
                              </p>
                              <p className="font-mono text-[11px] text-[#647478] mt-0.5">
                                {hs.alert}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setClusterFilter(hs.incident_id);
                                setGroupByIncident(true);
                                setActiveSectionTab("triage");
                              }}
                              className="shrink-0 btn-pill btn-ghost px-2.5 py-1 font-mono text-[11px]"
                            >
                              INSPECT IN QUEUE
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {bottlenecks.length > 0 && (
                    <div className="card-paper p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                          <Briefcase className="w-4 h-4 text-[#28645b]" />
                          Department Workload &amp; Bottlenecks
                        </h3>
                        <span className="font-mono text-[11px] text-[#647478]">
                          Click dept to open filtered queue
                        </span>
                      </div>
                      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                        {bottlenecks.map((b) => (
                          <button
                            key={b.department_id}
                            type="button"
                            onClick={() => {
                              setDepartmentFilter(b.department_id);
                              setActiveSectionTab("triage");
                            }}
                            className={`w-full text-left p-2.5 border text-xs flex items-center justify-between gap-3 transition ${
                              departmentFilter === b.department_id
                                ? "border-[#28645b] bg-[#edf0e9]"
                                : "border-[#dfe3dc] bg-[#f7f6f1] hover:bg-[#edf0e9]"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[#0d2429] truncate">
                                <span className="font-mono text-[#28645b]">{b.department_id}</span> • {b.department_name}
                              </div>
                              <div className="font-mono text-[11px] text-[#647478]">
                                ACTIVE: {b.active_tickets} • REVIEW BACKLOG: {b.human_review_backlog}
                              </div>
                            </div>
                            <span className="v-chip shrink-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  b.at_risk_tickets > 0 ? "bg-[#b45309]" : "bg-[#15803d]"
                                }`}
                              />
                              <span className={b.at_risk_tickets > 0 ? "text-[#0d2429]" : "text-[#15803d]"}>
                                {b.at_risk_tickets} AT RISK
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {(hotspotAnalysis.single_event_bursts?.length > 0 ||
                hotspotAnalysis.recurring_root_causes?.length > 0) && (
                <div className="space-y-3">
                  {inspectionFeedback && (
                    <div className="p-3 bg-white border border-[#15803d]/40 font-mono text-xs text-[#15803d] flex items-center justify-between gap-2">
                      <span>{inspectionFeedback}</span>
                      <button
                        type="button"
                        onClick={() => setInspectionFeedback(null)}
                        className="text-[#647478] hover:text-[#0d2429] underline"
                      >
                        DISMISS
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="card-paper p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                          <Activity className="w-4 h-4 text-[#28645b]" />
                          Single-Event Report Bursts ({hotspotAnalysis.single_event_bursts?.length || 0})
                        </h3>
                        <span className="v-chip">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#b9c6db]" />
                          <span>CLUSTERED ACTIVE EVENT</span>
                        </span>
                      </div>
                      {hotspotAnalysis.single_event_bursts?.length > 0 ? (
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                          {hotspotAnalysis.single_event_bursts.map((b) => (
                            <div
                              key={b.incident_id}
                              className="p-2.5 border border-[#dfe3dc] bg-[#f7f6f1] text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono text-[#28645b]">
                                  {b.incident_id} • {b.taluka} ({b.report_count} reports in {b.span_hours}h)
                                </span>
                                <span className="v-chip">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                                  <span className="text-[#0d2429]">PRIORITY {b.holistic_priority_score}</span>
                                </span>
                              </div>
                              <p className="text-[#0d2429]">{b.interpretation}</p>
                              <div className="text-[10px] font-mono text-[#647478]">
                                CITED IDS: {(b.cited_case_ids || []).join(", ")}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="font-mono text-xs text-[#647478]">No active 72h report bursts right now.</p>
                      )}
                    </div>

                    <div className="card-paper p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                          <Flame className="w-4 h-4 text-[#b45309]" />
                          Recurring Area Root-Cause Proposals ({hotspotAnalysis.recurring_root_causes?.length || 0})
                        </h3>
                        <span className="v-chip">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                          <span>MULTI-MONTH AFTER REPAIR</span>
                        </span>
                      </div>
                      {hotspotAnalysis.recurring_root_causes?.length > 0 ? (
                        <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                          {hotspotAnalysis.recurring_root_causes.map((rc) => {
                            const inspKey = `${rc.taluka}-${rc.locality}-${rc.domain_key}`;
                            return (
                              <div
                                key={inspKey}
                                className="p-3 border border-[#dfe3dc] bg-[#f7f6f1] text-xs space-y-2"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="font-medium text-[#0d2429]">
                                      {rc.locality}, {rc.taluka} — {rc.domain_label}
                                    </div>
                                    <div className="font-mono text-[11px] text-[#647478]">
                                      {rc.total_incidents} INCIDENTS ACROSS {rc.distinct_months} MONTHS ({rc.earliest_date} TO {rc.latest_date}) • {rc.prior_repaired_count} PRIOR REPAIR(S)
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={approvingInspectionKey === inspKey}
                                    onClick={() => handleApproveInspection(rc)}
                                    className="shrink-0 btn-pill btn-dark px-2.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
                                  >
                                    {approvingInspectionKey === inspKey ? "APPROVING..." : "APPROVE INSPECTION"}
                                  </button>
                                </div>
                                <p className="text-[#0d2429]">
                                  <strong className="text-[#0d2429]">Possible Root Cause:</strong> {rc.possible_root_cause}
                                </p>
                                <p className="font-mono text-[11px] text-[#647478] bg-white border border-[#dfe3dc] px-2.5 py-1.5">
                                  {rc.uncertainty_note}
                                </p>
                                <div className="flex flex-wrap gap-1.5">
                                  {(rc.cited_cases || []).slice(0, 5).map((c) => {
                                    const cid = c.case_id || c.ticket_id;
                                    return (
                                      <span
                                        key={cid}
                                        className="px-2 py-0.5 bg-white border border-[#dfe3dc] font-mono text-[10px] text-[#0d2429]"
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
                        <p className="font-mono text-xs text-[#647478]">No multi-month recurring area patterns detected yet.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 5: Policy & Simulation Workbench (Extensions 01 & 07) */}
      {activeSectionTab === "governance" && (
      <div className="card-paper overflow-hidden">
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[#f7f6f1] border-b border-[#dfe3dc]">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#0d2429]">
              <Settings className="w-4 h-4 text-[#28645b]" />
              Policy &amp; Simulation Workbench
            </span>
            <span className="v-chip">
              <span className="w-1.5 h-1.5 rounded-full bg-[#15803d]" />
              <span className="text-[#0d2429]">
                POLICY {activePolicyVersion}
              </span>
            </span>
            <span className="v-chip">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  clockState?.is_simulated ? "bg-[#28645b]" : "bg-[#15803d]"
                }`}
              />
              <span>
                CLOCK {String(clockState?.effective_now || "").slice(0, 16).replace("T", " ") || "LIVE"}
                {clockState?.is_simulated ? " (SIM)" : " (REAL)"}
              </span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={clockBusy}
              onClick={() => handleClockControl("advance", 24)}
              className="btn-pill btn-ghost px-2.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
            >
              +24h Clock
            </button>
            <button
              type="button"
              disabled={clockBusy}
              onClick={handleManualSchedulerTick}
              className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
            >
              <Play className="w-3 h-3 text-[#d8f27b]" />
              Run Escalation &amp; Silence Tick
            </button>
          </div>
        </div>

        {clockTickSummary && (
          <div className="px-4 py-2.5 bg-[#edf0e9] border-b border-[#dfe3dc] font-mono text-[11px] text-[#0d2429] flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong className="text-[#28645b]">
                TICK @ {String(clockTickSummary.effective_now || "").slice(0, 19)}:
              </strong>{" "}
              Escalations Fired={clockTickSummary.escalations_fired?.length || 0} (
              {(clockTickSummary.escalations_fired || []).map((e) => `${e.ticket_id}:${e.trigger}`).join(", ") || "none"}) •{" "}
              Reminders={clockTickSummary.reminders_sent?.length || 0} •{" "}
              Urgent Silent={clockTickSummary.urgent_silent_flagged?.length || 0} •{" "}
              Silence Never Auto-Closes={String(clockTickSummary.silence_never_counts_as_agreement ?? true)}
            </span>
            <button
              type="button"
              onClick={() => setClockTickSummary(null)}
              className="text-[#647478] hover:text-[#0d2429] underline font-mono"
            >
              DISMISS
            </button>
          </div>
        )}

          <div className="p-4 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dfe3dc] pb-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("policy")}
                  className={`rounded-full px-3.5 py-1.5 font-bold text-[11px] border transition ${
                    workbenchTab === "policy"
                      ? "bg-[#0d2429] text-white border-[#0d2429]"
                      : "bg-[#f7f6f1] text-[#647478] border-[#dfe3dc] hover:text-[#0d2429]"
                  }`}
                >
                  Live Policy Packs (V1–V4 &amp; Invalid Tests)
                </button>
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("clock")}
                  className={`rounded-full px-3.5 py-1.5 font-bold text-[11px] border transition ${
                    workbenchTab === "clock"
                      ? "bg-[#0d2429] text-white border-[#0d2429]"
                      : "bg-[#f7f6f1] text-[#647478] border-[#dfe3dc] hover:text-[#0d2429]"
                  }`}
                >
                  Simulated Clock Controls
                </button>
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("history")}
                  className={`rounded-full px-3.5 py-1.5 font-bold text-[11px] border transition ${
                    workbenchTab === "history"
                      ? "bg-[#0d2429] text-white border-[#0d2429]"
                      : "bg-[#f7f6f1] text-[#647478] border-[#dfe3dc] hover:text-[#0d2429]"
                  }`}
                >
                  Historical Corpus ({historyData?.filtered_total || 800} Cases)
                </button>
              </div>
              <span className="font-mono text-[11px] text-[#647478]">
                Hot-swap policy packs with zero restart • Invalid CSVs roll back atomically
              </span>
            </div>

            {workbenchTab === "policy" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] space-y-2.5">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-[#0d2429]">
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
                            className={`rounded-full px-3.5 py-1.5 font-bold text-[11px] border transition disabled:opacity-40 ${
                              isCur
                                ? "bg-[#0d2429] text-[#d8f27b] border-[#0d2429]"
                                : "bg-white text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                            }`}
                          >
                            {isCur ? `ACTIVE: ${ver}` : `ACTIVATE ${ver}`}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        disabled={policyBusy}
                        onClick={handleEvaluatePolicyCases}
                        className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px] text-[#15803d] border-[#15803d]/40 disabled:opacity-40"
                      >
                        Run policy_cases.csv Check
                      </button>
                    </div>
                  </div>

                  <div className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] space-y-2.5">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-[#0d2429]">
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
                          className="btn-pill btn-ghost px-2.5 py-1.5 font-mono text-[11px] text-[#7f1d1d] border-[#f2b8b5] hover:border-[#b91c1c] disabled:opacity-40"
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
                    className="btn-pill btn-ghost px-2.5 py-1 font-mono text-[11px] text-[#28645b]"
                  >
                    {showCustomCsvUpload ? "Hide Custom 4-CSV Upload" : "+ Upload Custom 4-File Policy Bundle"}
                  </button>
                </div>

                {showCustomCsvUpload && (
                  <form
                    onSubmit={handleCustomCsvActivate}
                    className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={customVersionId}
                        onChange={(e) => setCustomVersionId(e.target.value)}
                        placeholder="Version ID e.g. V5"
                        className="border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] placeholder-[#647478]/60 font-mono focus:outline-none focus:border-[#28645b]"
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
                          className="block p-2.5 bg-white border border-[#dfe3dc] cursor-pointer hover:border-[#28645b]/50"
                        >
                          <div className="font-mono text-[10px] text-[#0d2429] mb-1">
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
                            className="w-full text-[10px] font-mono text-[#647478]"
                          />
                          {customCsvs[item.key] && (
                            <span className="font-mono text-[10px] text-[#15803d]">
                              LOADED ({customCsvs[item.key].split("\n").length} LINES)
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
                      className="btn-pill btn-dark px-3.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
                    >
                      Validate &amp; Hot-Swap Bundle
                    </button>
                  </form>
                )}

                {policyError && (
                  <div className="p-3.5 rounded-2xl bg-[#fdeaea] border border-[#f2b8b5] text-[#7f1d1d] space-y-1.5">
                    <div className="font-mono text-xs flex items-center gap-1.5 font-bold">
                      <AlertCircle className="w-4 h-4 text-[#b91c1c]" />
                      VALIDATION FAILED — ATOMIC ROLLBACK PRESERVED ACTIVE VERSION: {policyError.active_version || policyState?.active_version}
                    </div>
                    {policyError.error ? (
                      <div className="text-[11px] font-mono bg-white p-2.5 border border-[#dfe3dc] text-[#647478]">
                        FILE: {policyError.error.file_name} • ROW: {policyError.error.row_num} • KEY: {policyError.error.key} • CAUSE: {policyError.error.cause}
                        <div className="mt-1 text-[#0d2429]">{policyError.error.message}</div>
                      </div>
                    ) : (
                      <div className="font-mono text-[11px]">{policyError.detail}</div>
                    )}
                  </div>
                )}

                {policyFeedback && (
                  <div className="p-3 bg-[#f7f6f1] border border-[#15803d]/40 text-[#15803d] space-y-1">
                    <div className="font-mono text-xs uppercase">
                      Policy {policyFeedback.active_version}{" "}
                      {policyFeedback.idempotent
                        ? "Already Active (Idempotent Replay — 0 Duplicate Records)"
                        : "Activated Live"}
                    </div>
                    <div className="font-mono text-[11px] text-[#0d2429]">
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
                  <div className="p-3 bg-[#f7f6f1] border border-[#28645b]/40 space-y-2">
                    <div className="font-mono text-[11px] uppercase text-[#28645b]">
                      Evaluated {caseEvalResult.count} policy_cases.csv rows under {caseEvalResult.active_version}
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {(caseEvalResult.results || []).map((r) => (
                        <div
                          key={r.test_id}
                          className="p-2 bg-white border border-[#dfe3dc] font-mono text-[11px] flex flex-wrap items-center justify-between gap-2 text-[#0d2429]"
                        >
                          <span className="text-[#28645b]">
                            {r.test_id} ({r.category_id} • {r.taluka})
                          </span>
                          <span className="text-[#647478]">
                            Dept={r.effective_department_id} • SLA={r.effective_sla_days}d (due {r.due_date}) • {r.evidence_mode} • Missing=[{r.missing_or_invalid_fields?.join(", ") || "none"}]
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {policyState?.version_logs?.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-[#647478]">
                      Recent Policy Version Audit Log
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {policyState.version_logs.slice(0, 8).map((lg) => (
                        <div
                          key={lg.id}
                          className="px-2.5 py-1.5 bg-[#f7f6f1] border border-[#dfe3dc] font-mono text-[11px] flex flex-wrap items-center justify-between gap-2"
                        >
                          <span className="text-[#0d2429]">
                            <span className={lg.status === "REJECTED" ? "text-[#0d2429]" : "text-[#15803d]"}>
                              [{lg.status}]
                            </span>{" "}
                            {lg.source_label || lg.version_id} ({lg.action})
                          </span>
                          <span className="text-[#647478]">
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
              <div className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 6)}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px]"
                  >
                    +6 Hours
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 24)}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px]"
                  >
                    +24 Hours
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("advance", 48)}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px]"
                  >
                    +48 Hours
                  </button>
                  <input
                    type="text"
                    value={customClockDate}
                    onChange={(e) => setCustomClockDate(e.target.value)}
                    placeholder="YYYY-MM-DD or ISO"
                    className="border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] placeholder-[#647478]/60 font-mono focus:outline-none focus:border-[#28645b]"
                  />
                  <button
                    type="button"
                    disabled={clockBusy || !customClockDate.trim()}
                    onClick={() => handleClockControl("set", 0, customClockDate.trim())}
                    className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px]"
                  >
                    Set Clock Date
                  </button>
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => handleClockControl("reset")}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-[11px]"
                  >
                    Reset to Real Time
                  </button>
                </div>
                <p className="font-mono text-[11px] text-[#647478]">
                  Advancing the simulated clock automatically runs the escalation &amp; silence scheduler across all disputed tickets, silent drafts, and overdue deadlines without losing original <code>created_at</code>.
                </p>
              </div>
            )}

            {workbenchTab === "history" && (
              <div className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-mono text-[11px] uppercase tracking-wider text-[#0d2429] font-semibold">
                      Mock Grievance History Corpus (FAISS RAG + Predictive p80)
                    </div>
                    <p className="text-[11px] text-[#647478] mt-0.5">
                      Anonymised historical cases demonstrating <code>HUMAN_OFFICER</code> vs{" "}
                      <code>AI_SYSTEM_DEMO</code> resolution actor tagging, turnaround durations, and feedback.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      {
                        key: "ALL",
                        label: `ALL (${historyData?.filtered_total ?? 800})`,
                      },
                      {
                        key: "HUMAN_OFFICER",
                        label: `HUMAN_OFFICER (${historyData?.actor_breakdown?.HUMAN_OFFICER ?? "—"})`,
                      },
                      {
                        key: "AI_SYSTEM_DEMO",
                        label: `AI_SYSTEM_DEMO (${historyData?.actor_breakdown?.AI_SYSTEM_DEMO ?? "—"})`,
                      },
                      {
                        key: "NOT_RESOLVED",
                        label: `NOT_RESOLVED (${historyData?.actor_breakdown?.NOT_RESOLVED ?? "—"})`,
                      },
                    ].map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setHistoryActorFilter(opt.key)}
                        className={`rounded-full px-2.5 py-1 font-mono text-[10.5px] border transition ${
                          historyActorFilter === opt.key
                            ? "bg-[#0d2429] text-[#d8f27b] border-[#0d2429] font-bold"
                            : "bg-white text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={historyQuery}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        loadHistoricalCorpus();
                      }
                    }}
                    placeholder="Search GRV- ID, complaint text, or locality..."
                    className="flex-1 min-w-[200px] bg-white rounded-xl border border-[#dfe3dc] px-3 py-1.5 text-xs text-[#0d2429] placeholder:text-[#647478]/65 focus:outline-none focus:border-[#28645b]"
                  />
                  <select
                    aria-label="Filter history by taluka"
                    value={historyTalukaFilter}
                    onChange={(e) => setHistoryTalukaFilter(e.target.value)}
                    className="bg-white rounded-xl border border-[#dfe3dc] px-2.5 py-1.5 font-mono text-[11px] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
                  >
                    <option value="">All Talukas</option>
                    {talukas.map((tal) => (
                      <option key={tal} value={tal}>
                        {tal}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={historyLoading}
                    onClick={() => loadHistoricalCorpus()}
                    className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
                  >
                    {historyLoading ? "Loading..." : "Search Corpus"}
                  </button>
                </div>

                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {historyLoading && !historyData ? (
                    <p className="font-mono text-xs text-[#647478]">
                      Loading historical grievance records...
                    </p>
                  ) : (historyData?.history || []).length === 0 ? (
                    <p className="font-mono text-xs text-[#647478]">
                      No historical records matched the selected filter.
                    </p>
                  ) : (
                    (historyData?.history || []).map((rec) => {
                      const isAiActor = rec.resolution_actor === "AI_SYSTEM_DEMO";
                      const isHumanActor = rec.resolution_actor === "HUMAN_OFFICER";
                      return (
                        <div
                          key={rec.grievance_id}
                          className="p-3 bg-white border border-[#dfe3dc] text-xs space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 font-mono">
                              <span className="text-[#28645b] font-bold">
                                {rec.grievance_id}
                              </span>
                              <span className="text-[#647478]">
                                • {rec.category_id} • {rec.broad_location_locality || "N/A"},{" "}
                                {rec.broad_location_taluka || "Nanded"}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="v-chip">
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{
                                    backgroundColor: isAiActor
                                      ? "#28645b"
                                      : isHumanActor
                                      ? "#15803d"
                                      : "#647478",
                                  }}
                                />
                                <span className="text-[#0d2429]">
                                  {rec.resolution_actor || "UNKNOWN"}
                                </span>
                              </span>
                              {rec.duration_days !== null &&
                                rec.duration_days !== undefined && (
                                  <span className="v-chip">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                                    <span className="text-[#0d2429]">
                                      {rec.duration_days}d duration
                                    </span>
                                  </span>
                                )}
                              {rec.citizen_feedback &&
                                rec.citizen_feedback !== "Not yet provided" && (
                                  <span className="v-chip">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#b9c6db]" />
                                    <span className="text-[#0d2429]">
                                      {rec.citizen_feedback}
                                    </span>
                                  </span>
                                )}
                            </div>
                          </div>
                          <p className="text-[#0d2429]">{rec.complaint_text}</p>
                          {rec.resolution_text && (
                            <p className="font-mono text-[11px] text-[#15803d]">
                              <strong>RESOLUTION ({rec.submission_date} → {rec.resolution_date}):</strong>{" "}
                              {rec.resolution_text}
                            </p>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
      </div>
      )}

<<<<<<< HEAD
      {/* Duplicate Incident Groups & Alerts Strip */}
      {duplicateGroups.length > 0 && (
        <div className="card-paper p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-[#0d2429]">
              <Layers className="w-4 h-4 text-[#28645b]" />
              AI-Suggested Duplicate Incident Groups ({duplicateGroups.length})
            </div>
            <span className="font-mono text-[11px] text-[#647478]">
              Individual ticket IDs preserved • Confirm groups below
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {duplicateGroups.map((grp) => (
              <div
                key={grp.incident_id}
                className="bg-[#f7f6f1] border border-[#dfe3dc] p-3 text-xs flex items-start justify-between gap-3"
              >
                <div>
                  <span className="font-mono text-[#28645b]">
                    {grp.incident_id}
                  </span>
                  <p className="text-[#0d2429] font-medium mt-0.5">
                    {grp.root_summary}
                  </p>
                  <p className="font-mono text-[11px] text-[#647478] mt-0.5">
                    {grp.taluka} • {grp.category_id}
                  </p>
                </div>
                <div className="text-right shrink-0 space-y-1.5">
                  <span className="v-chip">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                    <span className="text-[#0d2429]">{grp.ticket_count} TICKETS</span>
                  </span>
                  <div className="font-mono text-[11px] text-[#647478]">
                    PRIORITY: <strong className="text-[#0d2429]">{grp.holistic_priority_score}</strong>
                  </div>
                  {grp.status === "CONFIRMED" ? (
                    <span className="v-chip">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#15803d]" />
                      <span className="text-[#15803d]">CONFIRMED</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={confirmingClusterId === grp.incident_id}
                      onClick={() => handleConfirmCluster(grp.incident_id)}
                      className="block ml-auto btn-pill btn-dark px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                    >
                      {confirmingClusterId === grp.incident_id
                        ? "CONFIRMING..."
                        : "CONFIRM GROUP"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setClusterFilter((prev) =>
                        prev === grp.incident_id ? "" : grp.incident_id
                      )
                    }
                    className={`block ml-auto rounded-full px-3 py-1 border font-bold text-[11px] ${
                      clusterFilter === grp.incident_id
                        ? "bg-[#28645b] text-white border-[#28645b]"
                        : "bg-white text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                    }`}
                  >
                    {clusterFilter === grp.incident_id
                      ? "SHOWING GROUP"
                      : "FILTER QUEUE"}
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
            <div className="card-paper p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-[#0d2429]" />
                  Recurring Systemic Hotspots ({recurringHotspots.length})
                </h3>
                <span className="font-mono text-[11px] text-[#647478]">
                  Agent 05 Predictive Scan
                </span>
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {recurringHotspots.map((hs) => (
                  <div
                    key={hs.incident_id}
                    className="p-2.5 border border-[#dfe3dc] bg-[#f7f6f1] text-xs flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[#28645b]">
                        {hs.incident_id} • {hs.taluka}
                      </div>
                      <p className="text-[#0d2429] font-medium truncate">
                        {hs.root_summary}
                      </p>
                      <p className="font-mono text-[11px] text-[#647478] mt-0.5">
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
                      className="shrink-0 btn-pill btn-ghost px-2.5 py-1 font-mono text-[11px]"
                    >
                      {clusterFilter === hs.incident_id ? "CLEAR" : "INSPECT"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {bottlenecks.length > 0 && (
            <div className="card-paper p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Briefcase className="w-4 h-4 text-[#28645b]" />
                  Department Workload &amp; Bottlenecks
                </h3>
                <span className="font-mono text-[11px] text-[#647478]">
                  Click dept to filter queue
                </span>
              </div>
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {bottlenecks.map((b) => (
                  <div
                    key={b.department_id}
                    className={`p-3 border text-xs space-y-2 transition ${
                      departmentFilter === b.department_id
                        ? "border-[#28645b] bg-[#edf0e9]"
                        : "border-[#dfe3dc] bg-[#f7f6f1]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setDepartmentFilter((prev) =>
                          prev === b.department_id ? "ALL" : b.department_id
                        )
                      }
                      className="w-full text-left flex items-start justify-between gap-3 hover:opacity-85"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#0d2429] truncate">
                          <span className="font-mono text-[#28645b]">{b.department_id}</span> • {b.department_name}
                        </div>
                        <div className="font-mono text-[11px] text-[#647478] mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5">
                          <span>ACTIVE: {b.active_tickets}</span>
                          <span>OVERDUE: {b.overdue_tickets ?? 0}</span>
                          <span>REVIEW: {b.human_review_backlog}</span>
                          <span>L2/L3: {b.escalated_l2_l3 ?? 0}</span>
                          <span>BLOCKED TASKS: {b.blocked_tasks ?? 0}</span>
                          <span>AVG AGE: {b.avg_age_hours ?? 0}h</span>
                        </div>
                      </div>
                      <span className="v-chip shrink-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            (b.overdue_tickets || 0) > 0
                              ? "bg-[#b91c1c]"
                              : b.at_risk_tickets > 0
                              ? "bg-[#b45309]"
                              : "bg-[#15803d]"
                          }`}
                        />
                        <span className={b.at_risk_tickets > 0 ? "text-[#0d2429]" : "text-[#15803d]"}>
                          {b.at_risk_tickets} AT RISK
                        </span>
                      </span>
                    </button>

                    {(b.top_bottleneck_talukas?.length > 0 || b.top_bottleneck_categories?.length > 0 || b.oldest_ticket_id) && (
                      <div className="pt-1.5 border-t border-[#dfe3dc]/80 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        {b.oldest_ticket_id && (
                          <span className="px-2 py-0.5 bg-white border border-[#dfe3dc] text-[#647478]">
                            OLDEST: {b.oldest_ticket_id} ({b.oldest_age_hours}h)
                          </span>
                        )}
                        {(b.top_bottleneck_talukas || []).map((tl) => (
                          <button
                            key={tl.taluka}
                            type="button"
                            onClick={() =>
                              setTalukaFilter((prev) => (prev === tl.taluka ? "ALL" : tl.taluka))
                            }
                            className={`px-2 py-0.5 border transition ${
                              talukaFilter === tl.taluka
                                ? "bg-[#28645b] text-white border-[#28645b]"
                                : "bg-white text-[#0d2429] border-[#dfe3dc] hover:border-[#28645b]"
                            }`}
                          >
                            {tl.taluka}: {tl.count} ({tl.at_risk} risk)
                          </button>
                        ))}
                        {(b.top_bottleneck_categories || []).map((ct) => (
                          <button
                            key={ct.category_id}
                            type="button"
                            onClick={() =>
                              setSearchQuery((prev) =>
                                prev === ct.category_id ? "" : ct.category_id
                              )
                            }
                            className={`px-2 py-0.5 border transition ${
                              searchQuery === ct.category_id
                                ? "bg-[#0d2429] text-white border-[#0d2429]"
                                : "bg-white text-[#28645b] border-[#dfe3dc] hover:border-[#28645b]"
                            }`}
                          >
                            {ct.category_id}: {ct.count}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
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
            <div className="p-3 bg-white border border-[#15803d]/40 font-mono text-xs text-[#15803d] flex items-center justify-between gap-2">
              <span>{inspectionFeedback}</span>
              <button
                type="button"
                onClick={() => setInspectionFeedback(null)}
                className="text-[#647478] hover:text-[#0d2429] underline"
              >
                DISMISS
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="card-paper p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-[#28645b]" />
                  Single-Event Report Bursts ({hotspotAnalysis.single_event_bursts?.length || 0})
                </h3>
                <span className="v-chip">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#b9c6db]" />
                  <span>CLUSTERED ACTIVE EVENT</span>
                </span>
              </div>
              {hotspotAnalysis.single_event_bursts?.length > 0 ? (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {hotspotAnalysis.single_event_bursts.map((b) => (
                    <div
                      key={b.incident_id}
                      className="p-2.5 border border-[#dfe3dc] bg-[#f7f6f1] text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[#28645b]">
                          {b.incident_id} • {b.taluka} ({b.report_count} reports in {b.span_hours}h)
                        </span>
                        <span className="v-chip">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                          <span className="text-[#0d2429]">PRIORITY {b.holistic_priority_score}</span>
                        </span>
                      </div>
                      <p className="text-[#0d2429]">{b.interpretation}</p>
                      <div className="text-[10px] font-mono text-[#647478]">
                        CITED IDS: {(b.cited_case_ids || []).join(", ")}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="font-mono text-xs text-[#647478]">No active 72h report bursts right now.</p>
              )}
            </div>

            <div className="card-paper p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-[#b45309]" />
                  Recurring Area Root-Cause Proposals ({hotspotAnalysis.recurring_root_causes?.length || 0})
                </h3>
                <span className="v-chip">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                  <span>MULTI-MONTH AFTER REPAIR</span>
                </span>
              </div>
              {hotspotAnalysis.recurring_root_causes?.length > 0 ? (
                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {hotspotAnalysis.recurring_root_causes.map((rc) => {
                    const inspKey = `${rc.taluka}-${rc.locality}-${rc.domain_key}`;
                    return (
                      <div
                        key={inspKey}
                        className="p-3 border border-[#dfe3dc] bg-[#f7f6f1] text-xs space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-medium text-[#0d2429]">
                              {rc.locality}, {rc.taluka} — {rc.domain_label}
                            </div>
                            <div className="font-mono text-[11px] text-[#647478]">
                              {rc.total_incidents} INCIDENTS ACROSS {rc.distinct_months} MONTHS ({rc.earliest_date} TO {rc.latest_date}) • {rc.prior_repaired_count} PRIOR REPAIR(S)
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={approvingInspectionKey === inspKey}
                            onClick={() => handleApproveInspection(rc)}
                            className="shrink-0 btn-pill btn-dark px-2.5 py-1.5 font-mono text-[11px] disabled:opacity-40"
                          >
                            {approvingInspectionKey === inspKey ? "APPROVING..." : "APPROVE INSPECTION"}
                          </button>
                        </div>
                        <p className="text-[#0d2429]">
                          <strong className="text-[#0d2429]">Possible Root Cause:</strong> {rc.possible_root_cause}
                        </p>
                        <p className="font-mono text-[11px] text-[#647478] bg-white border border-[#dfe3dc] px-2.5 py-1.5">
                          {rc.uncertainty_note}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {(rc.cited_cases || []).slice(0, 5).map((c) => {
                            const cid = c.case_id || c.ticket_id;
                            return (
                              <span
                                key={cid}
                                className="px-2 py-0.5 bg-white border border-[#dfe3dc] font-mono text-[10px] text-[#0d2429]"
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
                <p className="font-mono text-xs text-[#647478]">No multi-month recurring area patterns detected yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Triage Table */}
      <div className="card-paper overflow-hidden">
        <div className="px-5 py-4 border-b border-[#dfe3dc] flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-medium text-[#0d2429] tracking-tight">
                Officer Triage Queue <span className="font-mono text-[#28645b]">({filteredGrievances.length})</span>
              </h2>
              <p className="font-mono text-xs text-[#647478]">
                Click any grievance row to inspect Policy Gate reasoning, past precedents, and take action
              </p>
            </div>
            {clusterFilter && (
              <span className="v-chip">
                <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                <span className="text-[#0d2429]">CLUSTER: {clusterFilter}</span>
                <button
                  type="button"
                  onClick={() => setClusterFilter("")}
                  className="text-[#647478] hover:text-[#0d2429] ml-1"
                  aria-label="Clear cluster filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-[#647478] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ticket ID, summary, category, citizen, policy reason..."
                aria-label="Search grievances"
                className="w-full pl-8 pr-3 py-1.5 text-xs font-mono border border-[#dfe3dc] bg-[#f7f6f1] text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 font-mono text-xs text-[#0d2429] cursor-pointer">
              <input
                type="checkbox"
                checked={sensitiveOnly}
                onChange={(e) => setSensitiveOnly(e.target.checked)}
                className="accent-[#28645b]"
              />
              SENSITIVE ONLY
            </label>
            <label className="inline-flex items-center gap-1.5 font-mono text-xs text-[#0d2429] cursor-pointer">
              <input
                type="checkbox"
                checked={slaAlertsOnly}
                onChange={(e) => setSlaAlertsOnly(e.target.checked)}
                className="accent-[#28645b]"
              />
              SLA ALERTS ONLY
            </label>
            <select
              aria-label="Filter by Taluka"
              value={talukaFilter}
              onChange={(e) => setTalukaFilter(e.target.value)}
              className="text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
              className="text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-[#f7f6f1] text-[#0d2429] max-w-[210px] focus:outline-none focus:border-[#28645b]"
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
              className="text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-[#f7f6f1] text-[#0d2429] focus:outline-none focus:border-[#28645b]"
            >
              <option value="ALL">All Statuses</option>
              <option value="APPROVAL:PENDING_APPROVAL">Pending Approval (Held)</option>
              <option value="APPROVAL:APPROVED">Approved Complaints</option>
              <option value="APPROVAL:NOT_APPROVED">Not Approved / Declined</option>
              <option value="Approved">Approved (Open for Action)</option>
              <option value="Not Approved">Not Approved</option>
              <option value="Human Review Required">Human Review Required</option>
              <option value="DISPUTED_REOPENED">DISPUTED_REOPENED</option>
              <option value="In Progress">In Progress</option>
              <option value="Resolved">Resolved</option>
              <option value="Closed">Closed</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-[#dfe3dc] text-sm">
            <thead className="bg-[#f7f6f1] font-mono text-[11px] uppercase tracking-wider text-[#647478]">
              <tr>
                <th className="px-4 py-3 text-left font-normal">Ticket &amp; Citizen</th>
                <th className="px-4 py-3 text-left font-normal">Category &amp; Dept</th>
                <th className="px-4 py-3 text-left font-normal">Sentiment &amp; Policy Gate</th>
                <th className="px-4 py-3 text-left font-normal">Incident Cluster</th>
                <th className="px-4 py-3 text-left font-normal">Priority</th>
                <th className="px-4 py-3 text-left font-normal">SLA Risk</th>
                <th className="px-4 py-3 text-left font-normal">Approval &amp; Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dfe3dc] bg-white">
              {filteredGrievances.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center font-mono text-[#647478] text-xs"
                  >
                    No grievances match the current filters.
                  </td>
                </tr>
              ) : (
                filteredGrievances.map((g) => {
                  const sent = getSentimentStyle(g.sentiment);
                  return (
                    <tr
                      key={g.ticket_id}
                      onClick={() => openTicketDrawer(g)}
                      className="hover:bg-[#edf0e9] cursor-pointer transition"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-mono text-xs text-[#28645b]">
                          {g.ticket_id}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 font-mono text-xs">
                          {g.identity_hiding ? (
                            <span className="v-chip">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
                              <Lock className="w-3 h-3 text-[#b91c1c]" />
                              <span className="text-[#991b1b]">{g.citizen_name}</span>
                            </span>
                          ) : (
                            <span className="text-[#0d2429]">
                              {g.citizen_name || "Anonymous"}
                            </span>
                          )}
                        </div>
                        {g.sensitive && (
                          <span className="mt-1.5 v-chip">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
                            <span className="text-[#991b1b]">SENSITIVE</span>
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top max-w-xs">
                        <div className="font-mono text-[#0d2429] text-xs">
                          {g.category_id} • {g.category || "Unmapped"}
                        </div>
                        <div className="text-xs text-[#647478] truncate mt-0.5">
                          {g.description || g.raw_input}
                        </div>
                        <div className="font-mono text-[11px] text-[#647478] mt-0.5">
                          {g.department_name} ({g.taluka || "N/A"})
                        </div>
                        {g.is_multi_department && (
                          <div className="mt-1 inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded-full bg-[#ddd9f4] border border-[#c4bee8] text-[#0d2429] font-mono text-[10px] font-bold">
                            <span>MULTI-DEPT:</span>
                            <span>
                              {(g.involved_departments || []).map((d) => d.department_id).join(" · ")}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top max-w-[230px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="v-chip">
                            <span className={`w-1.5 h-1.5 rounded-full ${sent.dot}`} />
                            <span className={sent.text}>{g.sentiment || "NEUTRAL"}</span>
                          </span>
                          <span className="font-mono text-[11px] text-[#0d2429]">
                            {Math.round((g.confidence || 0) * 100)}%
                          </span>
                        </div>
                        <p
                          title={g.policy_gate_reason || ""}
                          className="font-mono text-[11px] text-[#647478] truncate mt-1.5"
                        >
                          {g.policy_gate_reason || "Standard policy routing"}
                        </p>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="font-mono text-xs text-[#0d2429]">
                          {g.incident_id || "—"}
                        </div>
                        <span className="v-chip mt-1">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              (g.incident_ticket_count || 1) > 1 ? "bg-[#28645b]" : "bg-[#b9c6db]"
                            }`}
                          />
                          <span>{g.incident_ticket_count || 1} LINKED</span>
                        </span>
                      </td>

                      <td className="px-4 py-3.5 align-top font-mono">
                        <div className="text-sm font-semibold text-[#0d2429]">
                          {g.holistic_priority_score ?? "—"}
                        </div>
                        <span className="text-[11px] text-[#647478]">
                          URG: {g.urgency}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 align-top font-mono">
                        <div className="flex items-center gap-2">
                          <div className="w-16 h-1.5 bg-[#dfe3dc] rounded-sm overflow-hidden">
                            <div
                              className={`h-full rounded-sm ${
                                g.escalation_alert_sent
                                  ? "bg-[#b45309]"
                                  : "bg-[#15803d]"
                              }`}
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round((g.predicted_breach_risk || 0) * 100)
                                )}%`,
                              }}
                            />
                          </div>
                          <span className="text-xs text-[#0d2429]">
                            {Math.round((g.predicted_breach_risk || 0) * 100)}%
                          </span>
                        </div>
                        {g.escalation_alert_sent && (
                          <span className="mt-1.5 v-chip">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                            <span className="text-[#b45309]">BREACH ALERT</span>
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top space-y-1.5">
                        <div>
                          <ApprovalBadge grievance={g} />
                        </div>
                        <StatusPill status={g.status} />
                        <div className="font-mono text-[10px] text-[#647478]">
                          L{g.escalation_level || 1} • {g.policy_version || "V1"}
                        </div>
                        {g.human_intervention_required && (
                          <div className="v-chip">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
                            <span className="text-[#991b1b]">INTERVENTION REQ</span>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-2.5 border-t border-[#dfe3dc] bg-[#f7f6f1] font-mono text-[11px] text-[#647478]">
          Note: SLA deadlines, risk scores, AI summaries, RAG precedents, and photo assessments are synthetic hackathon demo values &amp; advisory recommendations.
        </div>
      </div>

=======
>>>>>>> 7116d3e18b4ec758139e044766069de336085f47
      {/* Slide-Over Explainability Drawer */}
      {selectedTicket && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#071619]/60 backdrop-blur-xs">
          <div className="w-full max-w-2xl bg-[#f7f6f1] border-l border-[#dfe3dc] rounded-l-[28px] shadow-2xl h-full overflow-y-auto p-6 space-y-6 text-[#0d2429]">
            <div className="flex items-start justify-between gap-4 border-b border-[#dfe3dc] pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm text-[#28645b]">
                    {selectedTicket.ticket_id}
                  </span>
                  <StatusPill status={selectedTicket.status} />
                  <ApprovalBadge grievance={selectedTicket} />
                  <span className="v-chip">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                    <span className="text-[#0d2429]">
                      POLICY {selectedTicket.policy_version || "V1"} • L{selectedTicket.escalation_level || 1}
                    </span>
                  </span>
                  {selectedTicket.human_intervention_required && (
                    <span className="v-chip">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#b91c1c]" />
                      <span className="text-[#991b1b]">INTERVENTION REQ</span>
                    </span>
                  )}
                </div>
                <h3 className="text-lg font-medium text-[#0d2429] tracking-tight mt-2">
                  AI Explainability &amp; Governance Drawer
                </h3>
                <p className="font-mono text-xs text-[#647478] mt-0.5">
                  CITIZEN: {selectedTicket.citizen_name} | CONTACT: {selectedTicket.citizen_contact}
                </p>
                <p className="font-mono text-[11px] text-[#647478] mt-0.5">
                  OWNER: <strong className="text-[#0d2429]">{selectedTicket.escalation_owner || selectedTicket.assignee}</strong> • SLA: <strong className="text-[#0d2429]">{selectedTicket.sla_days || "—"}d</strong> • CREATED: {String(selectedTicket.created_at || "").slice(0, 16)} • DEADLINE: {String(selectedTicket.level_deadline_at || selectedTicket.sla_deadline || "").slice(0, 16)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="p-2 border border-[#dfe3dc] bg-[#f7f6f1] hover:bg-[#edf0e9] text-[#647478] hover:text-[#0d2429]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {Array.isArray(selectedTicket.security_flags) && selectedTicket.security_flags.length > 0 && (
              <div className="p-3.5 bg-[#fceee6] border border-[#b45309]/50 text-xs text-[#7c381f] flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[#b45309] shrink-0 mt-0.5" />
                <div className="font-mono text-[11px]">
                  <strong className="text-[#0d2429]">PROMPT INJECTION / SPOOFING GUARDRAIL TRIGGERED:</strong>{" "}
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
              <h4 className="font-mono text-xs uppercase tracking-wider text-[#647478] flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-[#b91c1c]" />
                Policy Gate &amp; Active Schema ({selectedTicket.policy_version || "V1"})
              </h4>
              <div className="p-3.5 bg-[#f7f6f1] border border-[#dfe3dc] font-mono text-xs text-[#0d2429] space-y-1.5">
                <p>
                  <strong className="text-[#0d2429]">Rule Applied:</strong>{" "}
                  {selectedTicket.policy_gate_reason || "Standard Policy Gate"}
                </p>
                <p>
                  <strong className="text-[#0d2429]">Assigned Dept:</strong>{" "}
                  {selectedTicket.department_name} •{" "}
                  <strong className="text-[#0d2429]">Assignee:</strong> {selectedTicket.assignee}
                </p>
                <p className="text-[#647478]">
                  Confidence: <span className="text-[#0d2429]">{((selectedTicket.confidence || 0) * 100).toFixed(0)}%</span> |{" "}
                  Evidence Mode: <span className="text-[#28645b]">{selectedTicket.evidence_mode || "officer_note"}</span> |{" "}
                  Escalation Schedule: <span className="text-[#0d2429]">{selectedTicket.escalation_hours || "24|12"}h</span>
                </p>
                {selectedTicket.missing_fields?.length > 0 && (
                  <p className="text-[#0d2429]">
                    MISSING DYNAMIC FIELDS: {selectedTicket.missing_fields.map((m) => m.field_id).join(", ")}
                  </p>
                )}
              </div>
            </section>

            {/* Citizen Attachments & Photo Verification Summary */}
            {Array.isArray(selectedTicket.attachments) && selectedTicket.attachments.length > 0 && (
              <section className="space-y-2">
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#647478] flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-[#28645b]" />
                  Citizen Evidence &amp; Photo Verification ({selectedTicket.attachments.length})
                </h4>
                <div className="p-3 bg-[#f7f6f1] border border-[#dfe3dc] space-y-1.5 text-xs font-mono">
                  {selectedTicket.attachments.map((att, idx) => (
                    <div
                      key={idx}
                      className="p-2 bg-white border border-[#dfe3dc] flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="text-[#0d2429] font-semibold">
                        {att.name || "attachment"}
                      </span>
                      <span className="text-[#647478] text-[11px]">
                        {att.note ? att.note : att.type || "uploaded"}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Extension 03: Linked Multi-Department Tasks DAG & Loop Guard */}
            <section className="space-y-3 p-4 bg-[#f7f6f1] border border-[#dfe3dc]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <ArrowRightLeft className="w-4 h-4 text-[#28645b]" />
                  Linked Multi-Dept Tasks &amp; Hand-Off Loop Guard ({drawerTasks.length})
                </h4>
                <button
                  type="button"
                  disabled={taskBusy}
                  onClick={handleCreatePresetTasks}
                  className="btn-pill btn-dark px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                >
                  + Burst-Pipe 3-Dept Demo Tasks
                </button>
              </div>

              {loadingDrawerExtras ? (
                <div className="font-mono text-xs text-[#647478]">Loading tasks...</div>
              ) : drawerTasks.length === 0 ? (
                <div className="font-mono text-xs text-[#647478]">
                  No linked sub-tasks yet. Create the Burst-Pipe 3-team dependency preset or add a custom task below.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {drawerTasks.map((tk) => {
                    const tDraft = transferDrafts[tk.task_id] || {};
                    const nextDefaultDept = tk.owner_department_id === "D001" ? "D002" : "D001";
                    const canActOnTask = !officerDeptId || tk.owner_department_id === officerDeptId;
                    const taskDot =
                      tk.status === "COMPLETED"
                        ? "bg-[#15803d]"
                        : tk.status === "BLOCKED"
                        ? "bg-[#b91c1c]"
                        : "bg-[#28645b]";
                    return (
                      <div
                        key={tk.task_id}
                        className={`p-3 rounded-xl bg-white border text-xs space-y-2 ${
                          officerDeptId && tk.owner_department_id === officerDeptId
                            ? "border-[#b9d95e] ring-1 ring-[#d8f27b]"
                            : "border-[#dfe3dc]"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-[#0d2429]">{tk.title}</span>
                              {officerDeptId && tk.owner_department_id === officerDeptId && (
                                <span className="px-2 py-0.5 rounded-full bg-[#edf6d4] border border-[#b9d95e] font-mono text-[10px] font-bold text-[#0d2429]">
                                  YOUR DEPT ({officerDeptId})
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-[#647478] mt-0.5">
                              <span className="text-[#28645b]">{tk.task_id}</span> • OWNER: <strong className="text-[#0d2429]">{tk.owner_department_id}</strong> ({tk.owner_department_name}) • TRANSFERS: {tk.transfer_count}
                              {tk.depends_on_task_id && ` • WAITS FOR ${tk.depends_on_task_id}`}
                            </div>
                          </div>
                          <span className="v-chip">
                            <span className={`w-1.5 h-1.5 rounded-full ${taskDot}`} />
                            <span className="text-[#0d2429]">{tk.status}</span>
                          </span>
                        </div>

                        {tk.transfer_locked && (
                          <div className="p-2 bg-[#fdeaea] border border-[#b91c1c]/50 font-mono text-[11px] text-[#991b1b]">
                            HAND-OFF LOOP STOPPED — ESCALATED RESPONSIBILITY: {tk.escalated_owner || "Senior District Grievance Officer"}
                          </div>
                        )}

                        {!canActOnTask && (
                          <div className="font-mono text-[10.5px] text-[#647478] bg-[#f7f6f1] px-2.5 py-1.5 rounded-lg border border-[#dfe3dc]">
                            Coordinated task owned by {tk.owner_department_name} ({tk.owner_department_id}). Only {tk.owner_department_id} or District Coordinator can execute or transfer this task.
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canActOnTask || taskBusy || tk.is_blocked || tk.status === "COMPLETED"}
                            onClick={() => handleUpdateTaskStatus(tk.task_id, "IN_PROGRESS")}
                            className="btn-pill btn-ghost px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                          >
                            START
                          </button>
                          <button
                            type="button"
                            disabled={!canActOnTask || taskBusy || tk.is_blocked || tk.status === "COMPLETED"}
                            onClick={() => handleUpdateTaskStatus(tk.task_id, "COMPLETED")}
                            className="btn-pill btn-dark px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                          >
                            COMPLETE TASK
                          </button>
                        </div>

                        {tk.status !== "COMPLETED" && canActOnTask && (
                          <div className="pt-2 border-t border-[#dfe3dc] flex flex-wrap items-center gap-1.5">
                            <select
                              value={tDraft.to_department_id || nextDefaultDept}
                              disabled={tk.transfer_locked}
                              onChange={(e) =>
                                setTransferDrafts((prev) => ({
                                  ...prev,
                                  [tk.task_id]: { ...tDraft, to_department_id: e.target.value },
                                }))
                              }
                              className="border border-[#dfe3dc] px-2 py-1 font-mono text-[11px] bg-[#f7f6f1] text-[#0d2429] disabled:opacity-40 focus:outline-none focus:border-[#28645b]"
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
                              className="flex-1 min-w-[120px] border border-[#dfe3dc] px-2 py-1 font-mono text-[11px] bg-[#f7f6f1] text-[#0d2429] placeholder-[#647478]/60 disabled:opacity-40 focus:outline-none focus:border-[#28645b]"
                            />
                            <label className="inline-flex items-center gap-1 font-mono text-[11px] text-[#0d2429]">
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
                                className="accent-[#15803d]"
                              />
                              PROGRESS MADE
                            </label>
                            <button
                              type="button"
                              disabled={taskBusy || tk.transfer_locked}
                              onClick={() => handleTransferTaskSubmit(tk)}
                              className="btn-pill btn-ghost px-2.5 py-1 font-mono text-[11px] disabled:opacity-40"
                            >
                              TRANSFER
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <form onSubmit={handleCreateCustomTask} className="pt-2.5 border-t border-[#dfe3dc] flex flex-wrap gap-1.5 text-xs">
                <input
                  type="text"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Add custom linked sub-task title..."
                  className="flex-1 min-w-[160px] border border-[#dfe3dc] px-2.5 py-1.5 font-mono bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                />
                <select
                  value={newTaskDeptId}
                  onChange={(e) => setNewTaskDeptId(e.target.value)}
                  className="border border-[#dfe3dc] px-2 py-1.5 font-mono bg-white text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
                    className="border border-[#dfe3dc] px-2 py-1.5 font-mono bg-white text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
                  className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
                >
                  ADD TASK
                </button>
              </form>

              {drawerTransfers.length > 0 && (
                <div className="pt-2 space-y-1 font-mono text-[11px]">
                  <div className="text-[#647478] uppercase tracking-wider">Department Hand-Off History</div>
                  {drawerTransfers.map((tr) => (
                    <div
                      key={tr.id}
                      className={`px-2.5 py-1.5 rounded-xl border ${
                        tr.blocked_loop
                          ? "bg-[#fdeaea] border-[#f2b8b5] text-[#7f1d1d]"
                          : "bg-white border-[#dfe3dc] text-[#0d2429]"
                      }`}
                    >
                      {tr.from_department_id} &rarr; {tr.to_department_id} | PROGRESS={String(tr.progress_made)} | {tr.reason} {tr.blocked_loop ? "[LOOP BLOCKED]" : ""}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Extension 04: Field Repair Evidence Anti-Spoofing Verification */}
            <section className="space-y-3 p-4 bg-[#f7f6f1] border border-[#dfe3dc]">
              <div className="flex items-center justify-between">
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-[#28645b]" />
                  Field Repair Verification &amp; Anti-Spoofing ({selectedTicket.evidence_mode || "officer_note"})
                </h4>
              </div>

              <form onSubmit={handleSubmitRepairEvidence} className="space-y-2.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="p-2.5 bg-white border border-[#dfe3dc] cursor-pointer block hover:border-[#28645b]/50">
                    <div className="font-mono text-[11px] text-[#0d2429] mb-1">
                      After-Repair Photo (Required in before_after)
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setRepairAfterImg(await readImageAsBase64(f));
                      }}
                      className="w-full font-mono text-[11px] text-[#647478]"
                    />
                    {repairAfterImg && (
                      <div className="mt-1 font-mono text-[10px] text-[#15803d]">
                        LOADED: {repairAfterImg.name}
                      </div>
                    )}
                  </label>
                  <label className="p-2.5 bg-white border border-[#dfe3dc] cursor-pointer block hover:border-[#28645b]/50">
                    <div className="font-mono text-[11px] text-[#0d2429] mb-1">
                      Before Photo Reference (Optional Override)
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setRepairBeforeImg(await readImageAsBase64(f));
                      }}
                      className="w-full font-mono text-[11px] text-[#647478]"
                    />
                    {repairBeforeImg && (
                      <div className="mt-1 font-mono text-[10px] text-[#15803d]">
                        LOADED: {repairBeforeImg.name}
                      </div>
                    )}
                  </label>
                </div>
                <input
                  type="text"
                  value={repairNote}
                  onChange={(e) => setRepairNote(e.target.value)}
                  placeholder="Field officer repair inspection note..."
                  className="w-full border border-[#dfe3dc] px-2.5 py-1.5 font-mono bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-[#647478]">
                    Policy: AI alone never proves repair; missing EXIF asks for review without accusing fraud.
                  </span>
                  <button
                    type="submit"
                    disabled={submittingRepair}
                    className="btn-pill btn-dark px-3 py-1.5 font-mono text-[11px] disabled:opacity-40"
                  >
                    {submittingRepair ? "CHECKING FORENSICS..." : "RUN REPAIR EVIDENCE CHECK"}
                  </button>
                </div>
              </form>

              {repairReport && (
                <div className="p-3 bg-white border border-[#dfe3dc] space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[#0d2429]">
                      FORENSIC DECISION: <span className="text-[#28645b]">{repairReport.decision}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[#647478]">
                      {repairReport.what_changed}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                    <div className="p-2.5 bg-[#f7f6f1] border border-[#15803d]/40">
                      <div className="text-[#15803d] mb-1">
                        MATCHED ({repairReport.matched?.length || 0})
                      </div>
                      {(repairReport.matched || []).map((m, i) => (
                        <div key={i} className="text-[#0d2429]">• {m}</div>
                      ))}
                    </div>
                    <div className="p-2.5 bg-[#fdeaea] border border-[#b91c1c]/45">
                      <div className="text-[#991b1b] mb-1">
                        SUSPICIOUS ({repairReport.suspicious?.length || 0})
                      </div>
                      {(repairReport.suspicious || []).map((s, i) => (
                        <div key={i} className="text-[#7f1d1d]">• {s}</div>
                      ))}
                    </div>
                    <div className="p-2.5 bg-[#f7f6f1] border border-[#dfe3dc]">
                      <div className="text-[#647478] mb-1">
                        UNCERTAIN ({repairReport.uncertain?.length || 0})
                      </div>
                      {(repairReport.uncertain || []).map((u, i) => (
                        <div key={i} className="text-[#647478]">• {u}</div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Top-3 Retrieved RAG Historical Precedents */}
            <section className="space-y-2">
              <h4 className="font-mono text-xs uppercase tracking-wider text-[#647478] flex items-center gap-1.5">
                <FileSearch className="w-4 h-4 text-[#28645b]" />
                Top-3 Retrieved RAG Historical Precedents (FAISS)
              </h4>
              {selectedTicket.retrieved_precedents?.length > 0 ? (
                <div className="space-y-2">
                  {selectedTicket.retrieved_precedents.map((p, idx) => {
                    const isAiActor = p.resolution_actor === "AI_SYSTEM_DEMO";
                    const isHumanActor = p.resolution_actor === "HUMAN_OFFICER";
                    return (
                      <div
                        key={idx}
                        className="p-3 border border-[#dfe3dc] bg-[#f7f6f1] text-xs space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-mono text-[#28645b]">
                            {p.grievance_id} ({p.category_id})
                            {(p.broad_location_locality || p.broad_location_taluka) && (
                              <span className="text-[#647478]">
                                {" "}
                                • {p.broad_location_locality || "N/A"},{" "}
                                {p.broad_location_taluka || "Nanded"}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {p.resolution_actor && (
                              <span className="v-chip">
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{
                                    backgroundColor: isAiActor
                                      ? "#28645b"
                                      : isHumanActor
                                      ? "#15803d"
                                      : "#647478",
                                  }}
                                />
                                <span className="text-[#0d2429]">
                                  {p.resolution_actor}
                                </span>
                              </span>
                            )}
                            {p.duration_days !== null &&
                              p.duration_days !== undefined && (
                                <span className="v-chip">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#b45309]" />
                                  <span className="text-[#0d2429]">
                                    {p.duration_days}d
                                  </span>
                                </span>
                              )}
                            {p.citizen_feedback &&
                              p.citizen_feedback !== "Not yet provided" && (
                                <span className="v-chip">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#b9c6db]" />
                                  <span className="text-[#0d2429]">
                                    {p.citizen_feedback}
                                  </span>
                                </span>
                              )}
                            <span className="v-chip">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#28645b]" />
                              <span className="text-[#0d2429]">
                                COSINE SIM: {(p.similarity_score * 100).toFixed(1)}%
                              </span>
                            </span>
                          </div>
                        </div>
                        <p className="text-[#0d2429]">{p.complaint_text}</p>
                        {p.resolution_text && (
                          <p className="font-mono text-[11px] text-[#15803d]">
                            <strong>PAST RESOLUTION:</strong> {p.resolution_text}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="font-mono text-xs text-[#647478]">
                  No historical precedents stored.
                </p>
              )}
            </section>

            {/* Officer Human Action, Reassignment & Field Work-Order */}
            {actionFeedback && (
              <div className="p-3 bg-[#f7f6f1] border border-[#15803d]/40 font-mono text-xs text-[#15803d]">
                <div>{actionFeedback.title}</div>
                {actionFeedback.detail && (
                  <div className="mt-0.5 text-[#0d2429]">
                    {actionFeedback.detail}
                  </div>
                )}
              </div>
            )}
            {drawerError && (
              <div className="p-3 bg-[#fdeaea] border border-[#b91c1c]/50 font-mono text-xs text-[#7f1d1d]">
                {drawerError}
              </div>
            )}

            <section className="space-y-3 p-4 bg-[#f7f6f1] border border-[#28645b]/40">
              <h4 className="font-mono text-xs uppercase tracking-wider text-[#28645b]">
                Human Officer Review &amp; Resolution (Notifies Citizen via Email &amp; SMS)
              </h4>
              {selectedTicket.has_incomplete_tasks && (
                <div className="p-2.5 bg-[#fceee6] border border-[#b45309]/50 font-mono text-xs text-[#7c381f]">
                  CLOSURE LOCKED: Complete all linked department tasks above before resolving this grievance.
                </div>
              )}
              <textarea
                rows={2}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder="Enter field inspection notes or official resolution message..."
                className="w-full text-xs font-mono border border-[#dfe3dc] p-2.5 bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
              />
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-mono text-xs text-[#0d2429] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={humanSignedOff}
                      onChange={(e) => setHumanSignedOff(e.target.checked)}
                      className="accent-[#15803d]"
                    />
                    HUMAN REVIEWER SIGN-OFF OVERRIDE
                  </label>
                  <ApprovalBadge grievance={selectedTicket} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleOfficerResolve("Approved")}
                    className="btn-pill btn-lime px-3.5 py-1.5 font-mono text-xs disabled:opacity-40"
                  >
                    {updating ? "SAVING..." : "APPROVE COMPLAINT"}
                  </button>
                  <button
                    type="button"
                    disabled={updating || resolutionNote.trim().length < 3}
                    title="Enter reason above before marking Not Approved"
                    onClick={() => handleOfficerResolve("Not Approved")}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-xs border-[#f2b8b5] text-[#991b1b] hover:border-[#b91c1c] disabled:opacity-40"
                  >
                    {updating ? "SAVING..." : "NOT APPROVED / DECLINE"}
                  </button>
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleOfficerResolve("In Progress")}
                    className="btn-pill btn-ghost px-3 py-1.5 font-mono text-xs disabled:opacity-40"
                  >
                    {updating ? "UPDATING..." : "MARK IN PROGRESS"}
                  </button>
                  <button
                    type="button"
                    disabled={updating || Boolean(selectedTicket.has_incomplete_tasks)}
                    onClick={() => handleOfficerResolve("Resolved")}
                    className="btn-pill btn-dark px-3.5 py-1.5 font-mono text-xs disabled:opacity-40"
                  >
                    {updating ? "SAVING..." : "APPROVE & RESOLVE TICKET"}
                  </button>
                </div>
              </div>
            </section>

            <form
              onSubmit={handleUpdateSlaDays}
              className="space-y-2.5 p-3.5 bg-[#f7f6f1] border border-[#28645b]/40"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#28645b] flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#28645b]" />
                  Department SLA Timeline (Days) — Emails &amp; Updates Citizen Chat
                </h4>
                <span className="font-mono text-[11px] text-[#647478]">
                  Current: <strong className="text-[#0d2429]">{selectedTicket.sla_days || "—"} day(s)</strong>
                  {selectedTicket.sla_days_override ? " (Dept Override)" : " (Policy Default)"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[130px_1fr_auto] gap-2 items-center">
                <input
                  type="number"
                  min={1}
                  max={90}
                  required
                  aria-label="SLA resolution days"
                  value={slaDaysInput}
                  onChange={(e) => setSlaDaysInput(e.target.value)}
                  className="text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] focus:outline-none focus:border-[#28645b]"
                />
                <input
                  type="text"
                  value={slaDaysReason}
                  onChange={(e) => setSlaDaysReason(e.target.value)}
                  placeholder="Reason for SLA day adjustment (sent in email & citizen chat)..."
                  className="text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                />
                <button
                  type="submit"
                  disabled={updatingSlaDays}
                  className="btn-pill btn-dark px-3.5 py-1.5 font-mono text-xs disabled:opacity-40 whitespace-nowrap"
                >
                  {updatingSlaDays ? "SAVING..." : "UPDATE SLA DAYS"}
                </button>
              </div>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <form
                onSubmit={handleReassignTicket}
                className="space-y-2.5 p-3.5 bg-[#f7f6f1] border border-[#dfe3dc]"
              >
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5 text-[#28645b]" />
                  Reassign Dept / Assignee
                </h4>
                <select
                  aria-label="Reassign department"
                  value={reassignDeptId}
                  onChange={(e) => setReassignDeptId(e.target.value)}
                  className="w-full text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
                  className="w-full text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                />
                <button
                  type="submit"
                  disabled={reassigning}
                  className="w-full btn-pill btn-ghost py-1.5 font-mono text-xs disabled:opacity-40"
                >
                  {reassigning ? "REASSIGNING..." : "SAVE REASSIGNMENT"}
                </button>
              </form>

              <form
                onSubmit={handleDispatchWorkOrder}
                className="space-y-2.5 p-3.5 bg-[#f7f6f1] border border-[#dfe3dc]"
              >
                <h4 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                  <ClipboardList className="w-3.5 h-3.5 text-[#28645b]" />
                  Dispatch Field Work-Order
                </h4>
                <select
                  aria-label="Work order priority"
                  value={workOrderPriority}
                  onChange={(e) => setWorkOrderPriority(e.target.value)}
                  className="w-full text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] focus:outline-none focus:border-[#28645b]"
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
                  className="w-full text-xs font-mono border border-[#dfe3dc] px-2.5 py-1.5 bg-white text-[#0d2429] placeholder-[#647478]/60 focus:outline-none focus:border-[#28645b]"
                />
                <button
                  type="submit"
                  disabled={
                    dispatchingWorkOrder ||
                    workOrderInstructions.trim().length < 3
                  }
                  className="w-full btn-pill btn-dark py-1.5 font-mono text-xs disabled:opacity-40"
                >
                  {dispatchingWorkOrder
                    ? "DISPATCHING..."
                    : "DISPATCH WORK ORDER"}
                </button>
              </form>
            </div>

            {/* Extension 07: Unified Audit, Policy, Transfer & Escalation Timeline */}
            <section className="space-y-2.5 p-4 bg-[#f7f6f1] border border-[#dfe3dc]">
              <h4 className="font-mono text-xs uppercase tracking-wider text-[#0d2429] flex items-center gap-1.5">
                <History className="w-4 h-4 text-[#28645b]" />
                Unified Ticket Timeline ({selectedTicket.ticket_id})
              </h4>
              {drawerTimeline?.audit_timeline?.length > 0 ? (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1 text-xs">
                  {drawerTimeline.audit_timeline.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-2.5 bg-white border border-[#dfe3dc] space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px]">
                        <span className="font-bold text-[#28645b]">{ev.action_type}</span>
                        <span className="text-[#647478]">
                          <strong className="text-[#0d2429]">{ev.actor}</strong>
                          {" • "}
                          {String(ev.timestamp || "").slice(0, 19).replace("T", " ")}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-[#647478]">
                        Model: {ev.model || "n/a"} • Conf:{" "}
                        {ev.confidence != null ? `${Math.round(ev.confidence * 100)}%` : "n/a"}
                      </div>
                      <p className="text-[11px] text-[#0d2429]">{ev.reasoning}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="font-mono text-xs text-[#647478]">No timeline events recorded yet.</p>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({ title, value, unit, icon, sub, onClick }) {
  const interactive = typeof onClick === "function";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!interactive}
      className={`card-paper p-5 flex flex-col justify-between gap-4 text-left w-full ${
        interactive
          ? "hover:border-[#28645b]/60 hover:bg-white cursor-pointer transition"
          : "cursor-default"
      }`}
    >
      <div className="flex items-center justify-between w-full">
        <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#647478]">
          {title}
        </span>
        <div className="p-2 rounded-xl border border-[#dfe3dc] bg-[#f7f6f1]">
          {icon}
        </div>
      </div>
      <div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-[38px] font-bold leading-none tracking-[-0.04em] text-[#0d2429]">
            {value}
          </span>
          {unit && (
            <span className="font-mono text-xs text-[#647478] uppercase">
              {unit}
            </span>
          )}
        </div>
        {sub && (
          <div className="text-[11px] text-[#647478] mt-1">{sub}</div>
        )}
      </div>
    </button>
  );
}

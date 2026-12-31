export const API_BASE =
  import.meta.env.VITE_API_BASE_URL !== undefined
    ? import.meta.env.VITE_API_BASE_URL
    : "";

function getStoredAuthToken() {
  try {
    const raw = localStorage.getItem("saahayak_auth");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.token || null;
  } catch {
    return null;
  }
}

async function request(path, options = {}) {
  const url = `${API_BASE}${path}`;
  const token = getStoredAuthToken();
  const baseHeaders = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: baseHeaders,
    });
  } catch (networkErr) {
    if (networkErr?.name === "AbortError" || options?.signal?.aborted) {
      throw networkErr;
    }
    await new Promise((r) => setTimeout(r, 600));
    try {
      res = await fetch(url, {
        ...options,
        headers: baseHeaders,
      });
    } catch {
      throw networkErr;
    }
  }

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    let data = null;
    try {
      data = await res.json();
      detail = data.detail || detail;
    } catch {
      // ignore parse errors
    }
    const err = new Error(detail);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return res.json();
}

export const api = {
  metadata: () => request("/api/metadata"),
  requestSignupOtp: (payload) =>
    request("/api/auth/signup/request-otp", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifySignupOtp: (payload) =>
    request("/api/auth/signup/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  signup: (payload) =>
    request("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  login: (payload) =>
    request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  forgotPassword: (payload) =>
    request("/api/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifyResetToken: (token) =>
    request(`/api/auth/reset-token/verify?token=${encodeURIComponent(token)}`),
  resetPassword: (payload) =>
    request("/api/auth/reset-password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  demoOfficers: () => request("/api/auth/demo-officers"),
  demoLogin: (role, departmentId = null) =>
    request("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ role, department_id: departmentId }),
    }),
  intakeDraft: (payload, options = {}) =>
    request("/api/intake/draft", {
      method: "POST",
      body: JSON.stringify(payload),
      ...options,
    }),
  reverseGeocode: (lat, lon, accuracy_m = null) =>
    request("/api/location/reverse-geocode", {
      method: "POST",
      body: JSON.stringify({ lat, lon, accuracy_m }),
    }),
  verifyImage: (payload) =>
    request("/api/intake/verify-image", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  synthesizeSpeech: (payload) =>
    request("/api/intake/tts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  confirmGrievance: (payload) =>
    request("/api/grievances/confirm", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submitFollowupAnswers: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/answers`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  ticketChatHistory: (ticketId) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/chat`),
  sendTicketChat: (ticketId, payload, options = {}) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/chat`, {
      method: "POST",
      body: JSON.stringify(payload),
      ...options,
    }),
  listGrievances: (params = {}) => {
    const search = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) search.set(k, v);
    });
    const qs = search.toString();
    return request(`/api/grievances${qs ? `?${qs}` : ""}`);
  },
  disputeGrievance: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/dispute`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  confirmResolution: (ticketId, payload = {}) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/confirm-resolution`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  officerAction: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/officer-action`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reassignGrievance: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/assign`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  updateGrievanceSlaDays: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/sla-days`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  createWorkOrder: (payload) =>
    request("/api/work-orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  confirmIncidentCluster: (incidentId, payload = {}) =>
    request(`/api/incidents/${encodeURIComponent(incidentId)}/confirm`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateIncidentClusterStatus: (incidentId, payload) =>
    request(`/api/incidents/${encodeURIComponent(incidentId)}/status`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  predictiveScan: () =>
    request("/api/predictive/scan", {
      method: "POST",
    }),
  observabilityTraces: (ticketId = "") =>
    request(
      `/api/observability/traces${
        ticketId ? `?ticket_id=${encodeURIComponent(ticketId)}` : ""
      }`
    ),
  ticketProgress: (ticketId) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/progress`),
  rebuildMemory: () =>
    request("/api/memory/rebuild", {
      method: "POST",
    }),
  // Extension 01: Policy packs & schema validation
  policyState: () => request("/api/policies/state"),
  activatePolicy: (payload) =>
    request("/api/policies/activate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  evaluatePolicyCases: (payload) =>
    request("/api/policies/evaluate-cases", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // Extension 03: Department Tasks & Hand-Off Loop Guard
  ticketTasks: (ticketId) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/tasks`),
  createTicketTasks: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/tasks`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTaskStatus: (taskId, payload) =>
    request(`/api/tasks/${encodeURIComponent(taskId)}/status`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  transferTask: (taskId, payload) =>
    request(`/api/tasks/${encodeURIComponent(taskId)}/transfer`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // Extension 04: Anti-Spoofing Repair Evidence Verification
  submitRepair: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/submit-repair`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // Extension 05: Draft Persistence & Scheduler Tick
  saveDraft: (payload, options = {}) =>
    request("/api/drafts", {
      method: "POST",
      body: JSON.stringify(payload),
      ...options,
    }),
  listDrafts: (userEmail = "") =>
    request(
      `/api/drafts${userEmail ? `?user_email=${encodeURIComponent(userEmail)}` : ""}`
    ),
  deleteDraft: (draftId) =>
    request(`/api/drafts/${encodeURIComponent(draftId)}`, {
      method: "DELETE",
    }),
  // Extension 06 & 07: Hotspots Approval, Clock & Unified Timeline
  approveHotspotInspection: (payload) =>
    request("/api/hotspots/approve-inspection", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getClock: () => request("/api/clock"),
  controlClock: (payload) =>
    request("/api/clock", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  runSchedulerTick: () =>
    request("/api/scheduler/tick", {
      method: "POST",
    }),
  ticketTimeline: (ticketId) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/timeline`),
  grievanceHistory: (params = {}) => {
    const search = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v).trim() !== "") {
        search.set(k, String(v));
      }
    });
    const qs = search.toString();
    return request(`/api/grievances/history${qs ? `?${qs}` : ""}`);
  },
};

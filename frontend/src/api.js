export const API_BASE =
  import.meta.env.VITE_API_BASE_URL !== undefined
    ? import.meta.env.VITE_API_BASE_URL
    : "";

async function request(path, options = {}) {
  const url = `${API_BASE}${path}`;
  let res;
  try {
    res = await fetch(url, {
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
  } catch (networkErr) {
    // Retry once briefly if backend just finished booting
    await new Promise((r) => setTimeout(r, 600));
    try {
      res = await fetch(url, {
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
        ...options,
      });
    } catch {
      throw networkErr;
    }
  }

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      detail = data.detail || detail;
    } catch {
      // ignore parse errors
    }
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  health: () => request("/api/health"),
  agents: () => request("/api/agents"),
  metadata: () => request("/api/metadata"),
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
  intakeDraft: (payload) =>
    request("/api/intake/draft", {
      method: "POST",
      body: JSON.stringify(payload),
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
};

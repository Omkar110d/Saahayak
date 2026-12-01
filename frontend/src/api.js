const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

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
  demoLogin: (role = "citizen") =>
    request("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ role }),
    }),
  intakeDraft: (payload) =>
    request("/api/intake/draft", {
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
  officerAction: (ticketId, payload) =>
    request(`/api/grievances/${encodeURIComponent(ticketId)}/officer-action`, {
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

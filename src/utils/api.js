// ─────────────────────────────────────────────────────────────
//  QuickDesk API Service Layer
//  Connects React to the QuickDesk FastAPI backend.
//  Authentication is sent in the Authorization header; provider secrets stay
//  on the server and are never included in the browser bundle.
// ─────────────────────────────────────────────────────────────

// Same-origin requests work from localhost, a phone using the PC's LAN address,
// and the production Nginx container without embedding a device-specific host.
const DEFAULT_API_BASE = "";
const API_BASE = (process.env.REACT_APP_API_URL || DEFAULT_API_BASE).replace(/\/$/, "");
const AUTH_KEY = "quickdesk_session";
const TOKEN_KEY = "auth_token";

// ── HELPERS ────────────────────────────────────────────────

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function getHeaders() {
  const token = getToken();
  return {
    "Content-Type": "application/json",
    ...(token ? { "Authorization": `Bearer ${token}` } : {}),
  };
}

export async function apiCall(method, path, body = null) {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: getHeaders(),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `API error ${res.status}`);
    }

    return await res.json();
  } catch (e) {
    console.error(`❌ API ${method} ${path} failed:`, e.message);
    throw e;
  }
}

// ── CHECK BACKEND ──────────────────────────────────────────

export async function checkBackend() {
  try {
    await getServiceHealth();
    return true;
  } catch {
    return false;
  }
}

export async function getServiceHealth() {
  const res = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return res.json();
}

// ── AUTH ───────────────────────────────────────────────────

export async function loginAPI(email, password) {
  const data = await apiCall("POST", "/api/auth/login", { email, password });
  if (data.access_token) {
    localStorage.setItem(TOKEN_KEY, data.access_token);
    const session = { ...data.user, loginTime: new Date().toISOString() };
    localStorage.setItem(AUTH_KEY, JSON.stringify(session));
    return session;
  }
  return null;
}

export async function logoutAPI(userId) {
  try {
    await apiCall("POST", "/api/auth/logout");
  } catch {}
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(AUTH_KEY);
}

// ── TICKETS ────────────────────────────────────────────────

export async function createTicketAPI(ticketData) {
  return await apiCall("POST", "/api/tickets", ticketData);
}

export async function getTicketsAPI() {
  return await apiCall("GET", "/api/tickets");
}

export async function getTicketAPI(ticketId) {
  return await apiCall("GET", `/api/tickets/${ticketId}`);
}

export async function downloadTicketAttachmentAPI(ticketId, attachment) {
  const token = getToken();
  const res = await fetch(`${API_BASE}/api/tickets/${ticketId}/attachments/${attachment.index}`, {
    headers: token ? { "Authorization": `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Attachment download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const contentType = attachment.contentType || blob.type || "";
  if (contentType.startsWith("image/") || contentType === "application/pdf") {
    const preview = window.open(url, "_blank", "noopener,noreferrer");
    if (preview) {
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = attachment.name || "attachment";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function updateTicketAPI(ticketId, update) {
  return await apiCall("PUT", `/api/tickets/${ticketId}`, update);
}

export async function getSimilarResolutionsAPI(ticket) {
  return await apiCall("POST", `/api/tickets/${ticket._id}/similar-resolutions`, {
    title: ticket.title,
    description: ticket.description || "",
    department: ticket.department || "IT",
    subcategory: ticket.subcategory || null,
    tags: ticket.tags || [],
  });
}

export async function submitSelfHelpFeedbackAPI(ticketId, helpful, note = null) {
  return await apiCall("POST", `/api/tickets/${ticketId}/self-help-feedback`, { helpful, note });
}

// ── COMMENTS ───────────────────────────────────────────────

export async function addCommentAPI(ticketId, content, type = "public") {
  return await apiCall("POST", `/api/tickets/${ticketId}/comments`, { content, type });
}

export async function getCommentsAPI(ticketId) {
  return await apiCall("GET", `/api/tickets/${ticketId}/comments`);
}

// ── NOTIFICATIONS ──────────────────────────────────────────

export async function getNotificationsAPI() {
  return await apiCall("GET", "/api/notifications");
}

// ── ADMIN ──────────────────────────────────────────────────

export async function getAdminDashboardAPI() {
  return await apiCall("GET", "/api/admin/dashboard");
}

export async function getReportMetricsAPI(start, end, bucket) {
  const params = new URLSearchParams({ start: start.toISOString(), end: end.toISOString(), bucket });
  return await apiCall("GET", `/api/admin/report-metrics?${params.toString()}`);
}

export async function getAuditLogsAPI() {
  return await apiCall("GET", "/api/admin/audit-logs");
}

// ── KNOWLEDGE BASE ─────────────────────────────────────────

export async function getKnowledgeBaseAPI() {
  return await apiCall("GET", "/api/knowledge-base");
}

export async function createKnowledgeArticleAPI(article) {
  return await apiCall("POST", "/api/knowledge-base", article);
}

export async function updateKnowledgeArticleAPI(articleId, article) {
  return await apiCall("PUT", `/api/knowledge-base/${articleId}`, article);
}

export async function deleteKnowledgeArticleAPI(articleId) {
  return await apiCall("DELETE", `/api/knowledge-base/${articleId}`);
}

export async function getSupportNotesAPI() {
  return await apiCall("GET", "/api/my-support-notes");
}

export async function createSupportNoteAPI(note) {
  return await apiCall("POST", "/api/my-support-notes", note);
}

export async function updateSupportNoteAPI(noteId, note) {
  return await apiCall("PUT", `/api/my-support-notes/${noteId}`, note);
}

export async function deleteSupportNoteAPI(noteId) {
  return await apiCall("DELETE", `/api/my-support-notes/${noteId}`);
}

export async function createAssetAPI(asset) {
  return await apiCall("POST", "/api/assets", asset);
}

export async function updateAssetAPI(assetId, asset) {
  return await apiCall("PUT", `/api/assets/${assetId}`, asset);
}

export async function deleteAssetAPI(assetId) {
  return await apiCall("DELETE", `/api/assets/${assetId}`);
}

export async function openAssetImageAPI(assetId) {
  const token = getToken();
  const res = await fetch(`${API_BASE}/api/assets/${assetId}/image`, { headers: token ? { "Authorization": `Bearer ${token}` } : {} });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Asset image failed (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  const preview = window.open(url, "_blank", "noopener,noreferrer");
  if (!preview) throw new Error("Allow pop-ups to open the asset image.");
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ── AI ASSISTANCE ──────────────────────────────────────────

export async function requestAI(mode, input) {
  const data = await apiCall("POST", "/api/ai/assist", { mode, input });
  return data.content || "";
}

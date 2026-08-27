// ─────────────────────────────────────────────────────────────
//  QuickDesk db.js — API-connected version
//  Uses the same-origin FastAPI route in every browser. The React development
//  server proxies that route to port 8000, while Nginx does the same in Docker.
//  This keeps phone and desktop clients on the shared MongoDB-backed API.
// ─────────────────────────────────────────────────────────────

const DEFAULT_API_BASE = "";
const API_BASE  = (process.env.REACT_APP_API_URL || DEFAULT_API_BASE).replace(/\/$/, "");
const DB_KEY    = "quickdesk_db";
const AUTH_KEY  = "quickdesk_session";
const TOKEN_KEY = "auth_token";
const DEMO_MODE = process.env.REACT_APP_ENABLE_DEMO_MODE === "true";

// ── BRAND CONSTANTS ────────────────────────────────────────
export const BRAND = {
  navy: "#172235", navyMid: "#1D2A40", navyLight: "#263650",
  teal: "#2F7D73", tealDark: "#24655E",
  slate: "#A7B0BA", slateDark: "var(--qd-muted)",
  white: "var(--qd-surface)", offWhite: "var(--qd-bg)",
  redAlert: "#C65353", amber: "#B98238",
  green: "#3F8068", purple: "#6E6A91",
  textPri: "var(--qd-ink)", textSec: "var(--qd-muted)",
};

export const STATUS_META = {
  "New":              { color: "#6E6A91", bg: "#F0EFF6", label: "New" },
  "Acknowledged":     { color: "#2F7D73", bg: "#EAF4F1", label: "Acknowledged" },
  "Assigned":         { color: "#9A6A2F", bg: "#F8F1E7", label: "Assigned" },
  "In Progress":      { color: "#47758E", bg: "#EAF1F5", label: "In Progress" },
  "Waiting for User": { color: "#687481", bg: "#EEF0F1", label: "Waiting" },
  "Resolved":         { color: "#3F8068", bg: "#EAF3EF", label: "Resolved" },
  "Closed":           { color: "#596674", bg: "#ECEFF1", label: "Closed" },
  "Reopened":         { color: "#A94444", bg: "#F8EDED", label: "Reopened" },
};

export const PRIORITY_META = {
  "Critical": { color: "#A94444", bg: "#F8EDED", icon: "●" },
  "High":     { color: "#9A6A2F", bg: "#F8F1E7", icon: "●" },
  "Medium":   { color: "#47758E", bg: "#EAF1F5", icon: "●" },
  "Low":      { color: "#3F8068", bg: "#EAF3EF", icon: "●" },
};

// ── UTILS ──────────────────────────────────────────────────
export function uid()      { return Math.random().toString(36).slice(2, 10); }
export function now()      { return new Date().toISOString(); }
export function fmtTime(d) { return new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); }
export function timeAgo(d) {
  const diff = Date.now() - new Date(d).getTime();
  if (diff < 60000)    return "just now";
  if (diff < 3600000)  return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

export function formatTicketReference(ticketOrId) {
  const ticket = typeof ticketOrId === "object" && ticketOrId !== null ? ticketOrId : { _id: ticketOrId };
  const number = Number(ticket.ticketNumber);
  if (Number.isInteger(number) && number > 0) return `Ticket #${String(number).padStart(6, "0")}`;
  const rawId = String(ticket._id || "");
  if (/^[a-f0-9]{24}$/i.test(rawId)) return "Ticket";
  const legacyNumber = rawId.match(/(\d+)$/)?.[1];
  return legacyNumber ? `Ticket #${legacyNumber.padStart(6, "0")}` : "Ticket";
}

// ── BACKEND CHECK ──────────────────────────────────────────
let backendAvailable = null;
let backendPersistent = null;

export async function checkBackend() {
  try {
    const res = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(3000) });
    backendAvailable = res.ok;
    const health = res.ok ? await res.json().catch(() => ({})) : {};
    backendPersistent = health.database === "connected";
    console.log(res.ok ? "✅ Backend connected" : "⚠️ Backend offline - using localStorage");
    return res.ok;
  } catch {
    backendAvailable = false;
    backendPersistent = false;
    console.log("⚠️ Backend offline - using localStorage fallback");
    return false;
  }
}

function getToken() { return localStorage.getItem(TOKEN_KEY); }

function apiErrorMessage(payload, status) {
  const detail = payload?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map(item => typeof item === "string" ? item : item?.msg)
      .filter(Boolean);
    if (messages.length) return messages.join(" ");
  }
  if (detail && typeof detail === "object") {
    if (typeof detail.message === "string") return detail.message;
    if (typeof detail.msg === "string") return detail.msg;
  }
  return `API error ${status}`;
}

async function apiCall(method, path, body = null) {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "Authorization": `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(apiErrorMessage(err, res.status));
  }
  return res.json();
}

// ── LOCAL DB (FALLBACK) ────────────────────────────────────
export function initDB() {
  if (localStorage.getItem(DB_KEY)) return;
  const db = {
    users: [
      { _id: "u1", name: "Admin User",   email: "admin@quickdesk.io", password: "admin123", role: "admin", department: "IT",      contact: "+94 77 123 4567", avatar: "AU", position: "IT Manager",       createdAt: now(), active: true },
      { _id: "u2", name: "Sarah Connor", email: "sarah@quickdesk.io", password: "user123",  role: "user",  department: "Finance", contact: "+94 77 987 6543", avatar: "SC", position: "Finance Analyst",   createdAt: now(), active: true },
      { _id: "u3", name: "James Perera", email: "james@quickdesk.io", password: "user123",  role: "user",  department: "HR",      contact: "+94 76 555 4321", avatar: "JP", position: "HR Coordinator",    createdAt: now(), active: true },
    ],
    departments: [
      { _id: "d1", name: "IT",          icon: "💻", color: "#6C63FF" },
      { _id: "d2", name: "HR",          icon: "👥", color: "#FF5B5B" },
      { _id: "d3", name: "Finance",     icon: "💰", color: "#FFB547" },
      { _id: "d4", name: "Procurement", icon: "📦", color: "#05CD99" },
      { _id: "d5", name: "Operations",  icon: "⚙️",  color: "#00C6AE" },
      { _id: "d6", name: "Facilities",  icon: "🏢", color: "#A3AED0" },
    ],
    tickets: [
      {
        _id: "TKT-000001", ticketNumber: 1, title: "VPN not connecting from home office",
        description: "Unable to connect to company VPN since this morning. Error code: 800.",
        department: "IT", subcategory: "Network", location: "Remote",
        assetName: "Dell Latitude 5520", assetId: "ASSET-1042",
        impactLevel: "High", contactMethod: "Email", isEmergency: false,
        status: "In Progress", priority: "High", aiConfidence: 0.91,
        submittedBy: "u2", assignedTo: "u1", assignedDept: "IT",
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        updatedAt: new Date(Date.now() - 3600000).toISOString(),
        slaDeadline: new Date(Date.now() + 86400000).toISOString(),
        sentiment: "Frustrated", estimatedResolution: "4 hours", tags: ["vpn","network"],
      },
      {
        _id: "TKT-000002", ticketNumber: 2, title: "Cannot access payroll system",
        description: "Payroll shows 403 Forbidden for all Finance staff. Month-end due today.",
        department: "IT", subcategory: "Software", location: "HQ Floor 3",
        assetName: "Payroll Portal", assetId: "SYS-PAY-01",
        impactLevel: "Critical", contactMethod: "Phone", isEmergency: true,
        status: "Assigned", priority: "Critical", aiConfidence: 0.97,
        submittedBy: "u2", assignedTo: "u1", assignedDept: "IT",
        createdAt: new Date(Date.now() - 3600000 * 5).toISOString(),
        updatedAt: new Date(Date.now() - 1800000).toISOString(),
        slaDeadline: new Date(Date.now() + 3600000 * 2).toISOString(),
        sentiment: "Urgent", estimatedResolution: "2 hours", tags: ["payroll","access"],
      },
      {
        _id: "TKT-000003", ticketNumber: 3, title: "Office printer not working - Floor 2",
        description: "HP printer on Floor 2 offline. Board meeting documents needed tomorrow.",
        department: "IT", subcategory: "Hardware", location: "HQ Floor 2",
        assetName: "HP LaserJet Pro M404", assetId: "PRT-F2-003",
        impactLevel: "Medium", contactMethod: "Email", isEmergency: false,
        status: "New", priority: "Medium", aiConfidence: 0.82,
        submittedBy: "u3", assignedTo: null, assignedDept: "IT",
        createdAt: new Date(Date.now() - 7200000).toISOString(),
        updatedAt: new Date(Date.now() - 7200000).toISOString(),
        slaDeadline: new Date(Date.now() + 86400000 * 2).toISOString(),
        sentiment: "Neutral", estimatedResolution: "1 day", tags: ["printer","hardware"],
      },
      {
        _id: "TKT-000004", ticketNumber: 4, title: "New employee laptop setup request",
        description: "New joiner Marcus Lee starting Monday. Need laptop with standard software.",
        department: "IT", subcategory: "Hardware", location: "HQ Floor 1",
        assetName: "New Asset Pending", assetId: "TBD",
        impactLevel: "Low", contactMethod: "Email", isEmergency: false,
        status: "Resolved", priority: "Low", aiConfidence: 0.75,
        submittedBy: "u3", assignedTo: "u1", assignedDept: "IT",
        createdAt: new Date(Date.now() - 86400000 * 5).toISOString(),
        updatedAt: new Date(Date.now() - 86400000).toISOString(),
        slaDeadline: new Date(Date.now() - 86400000 * 2).toISOString(),
        sentiment: "Neutral", estimatedResolution: "Resolved",
        resolution: "Laptop configured with Windows 11, Office 365, VPN client, security tools.",
        tags: ["onboarding","laptop"],
      },
    ],
    comments: [
      { _id: "c1", ticketId: "TKT-000001", authorId: "u1", authorName: "Admin User", content: "Investigating VPN server logs. Found auth timeout issues.", type: "internal", createdAt: new Date(Date.now() - 3600000 * 3).toISOString() },
      { _id: "c2", ticketId: "TKT-000001", authorId: "u1", authorName: "Admin User", content: "Hi Sarah, VPN cert wasn't pushed to clients. Please retry connecting.", type: "public", createdAt: new Date(Date.now() - 1800000).toISOString() },
    ],
    statusHistory: [
      { _id: "sh1", ticketId: "TKT-000001", from: "New", to: "Acknowledged", changedBy: "u1", note: "Auto-acknowledged", createdAt: new Date(Date.now() - 86400000 * 2).toISOString() },
      { _id: "sh2", ticketId: "TKT-000001", from: "Acknowledged", to: "In Progress", changedBy: "u1", note: "Started investigation", createdAt: new Date(Date.now() - 3600000 * 4).toISOString() },
    ],
    notifications: [
      { _id: "n1", userId: "u2", title: "Ticket Acknowledged", message: "Your ticket TKT-000001 has been received.", type: "info",     read: false, createdAt: new Date(Date.now() - 86400000 * 2).toISOString() },
      { _id: "n2", userId: "u2", title: "Ticket Updated",      message: "TKT-000001 is now In Progress.",         type: "update",   read: false, createdAt: new Date(Date.now() - 3600000).toISOString() },
      { _id: "n3", userId: "u2", title: "🚨 Emergency Ticket", message: "TKT-000002 flagged CRITICAL.",            type: "critical", read: true,  createdAt: new Date(Date.now() - 3600000 * 5).toISOString() },
    ],
    knowledgeBase: [
      { _id: "kb1", title: "VPN Troubleshooting Guide",  content: "Step 1: Check internet. Step 2: Restart VPN. Step 3: Clear cache. Step 4: Contact IT.", category: "Network",  tags: ["vpn","network"],        views: 142, helpfulCount: 38, createdAt: new Date(Date.now() - 86400000 * 30).toISOString() },
      { _id: "kb2", title: "Password Reset Procedure",    content: "Go to portal.quickdesk.io/reset. Enter corporate email. Link expires in 30 min.",      category: "Security", tags: ["password","access"],     views: 289, helpfulCount: 91, createdAt: new Date(Date.now() - 86400000 * 20).toISOString() },
      { _id: "kb3", title: "Printer Setup on Windows 11", content: "Settings > Bluetooth > Printers > Add device. Select printer. Install drivers.",         category: "Hardware", tags: ["printer","hardware"],    views: 67,  helpfulCount: 22, createdAt: new Date(Date.now() - 86400000 * 15).toISOString() },
    ],
    auditLogs: [],
    assets: [
      { _id: "a1", assetId: "ASSET-1042", name: "Dell Latitude 5520",    type: "Laptop",  assignedTo: "u2",  department: "Finance",    status: "In Use",            purchaseDate: "2023-01-15" },
      { _id: "a2", assetId: "PRT-F2-003", name: "HP LaserJet Pro M404", type: "Printer", assignedTo: null, department: "Operations",  status: "Under Maintenance", purchaseDate: "2022-06-10" },
    ],
    aiRecommendations: [],
    ticketCounter: 5,
  };
  localStorage.setItem(DB_KEY, JSON.stringify(db));
}

export function getDB() {
  try {
    const db = JSON.parse(localStorage.getItem(DB_KEY)) || {};
    return {
      users: [], departments: [], tickets: [], comments: [], statusHistory: [],
      notifications: [], knowledgeBase: [], auditLogs: [], assets: [],
      ...db,
    };
  } catch {
    localStorage.removeItem(DB_KEY);
    initDB();
    return JSON.parse(localStorage.getItem(DB_KEY)) || {};
  }
}
export function saveDB(db)   { localStorage.setItem(DB_KEY, JSON.stringify(db)); }

export async function syncBackendData(role = "user") {
  const token = getToken();
  if (backendAvailable === null) await checkBackend();
  if (!token || !backendAvailable || !backendPersistent) return false;

  const requests = {
    tickets: apiCall("GET", "/api/tickets"),
    notifications: apiCall("GET", "/api/notifications"),
    assets: apiCall("GET", "/api/assets"),
  };
  if (role === "admin") {
    requests.knowledge = apiCall("GET", "/api/knowledge-base");
    requests.audit = apiCall("GET", "/api/admin/audit-logs");
    requests.users = apiCall("GET", "/api/admin/users");
  }

  const names = Object.keys(requests);
  const results = await Promise.allSettled(Object.values(requests));
  const db = getDB();
  results.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const name = names[index];
    if (name === "tickets") db.tickets = result.value.tickets || [];
    if (name === "notifications") db.notifications = result.value.notifications || [];
    if (name === "knowledge") db.knowledgeBase = result.value.articles || [];
    if (name === "assets") db.assets = result.value.assets || [];
    if (name === "audit") db.auditLogs = result.value.logs || [];
    if (name === "users") db.users = result.value.users || [];
  });
  saveDB(db);
  return results.some(result => result.status === "fulfilled");
}

export async function updateTicketData(ticketId, changes, userId) {
  const isOnline = backendAvailable ?? await checkBackend();
  if (isOnline && getToken()) await apiCall("PUT", `/api/tickets/${ticketId}`, changes);

  const db = getDB();
  const idx = db.tickets.findIndex(ticket => ticket._id === ticketId);
  if (idx === -1) throw new Error("Ticket not found");
  const previous = db.tickets[idx];
  db.tickets[idx] = { ...previous, ...changes, updatedAt: now() };
  if (changes.status && changes.status !== previous.status) {
    db.statusHistory.push({
      _id: uid(), ticketId, from: previous.status, to: changes.status,
      changedBy: userId, note: `Status changed to ${changes.status}`, createdAt: now(),
    });
    db.notifications.push({
      _id: uid(), userId: previous.submittedBy, title: `Ticket ${changes.status}`,
      message: `Your ${formatTicketReference(previous)} is now ${changes.status}.`, type: "update", read: false, createdAt: now(),
    });
  }
  saveDB(db);
  return db.tickets[idx];
}

export async function loadTicketComments(ticketId) {
  if (backendAvailable === null) await checkBackend();
  if (!backendAvailable || !backendPersistent || !getToken()) return getDB().comments.filter(comment => comment.ticketId === ticketId);
  const data = await apiCall("GET", `/api/tickets/${ticketId}/comments`);
  const db = getDB();
  db.comments = [
    ...db.comments.filter(comment => comment.ticketId !== ticketId),
    ...(data.comments || []),
  ];
  saveDB(db);
  return data.comments || [];
}

export function addRequesterReplyNotification(db, ticketId, type, user) {
  if (type !== "public" || user?.role !== "admin") return null;
  const ticket = (db.tickets || []).find(item => item._id === ticketId);
  if (!ticket?.submittedBy || ticket.submittedBy === user._id) return null;
  const notification = {
    _id: uid(),
    userId: ticket.submittedBy,
    ticketId,
    title: `New reply on ${formatTicketReference(ticket)}`,
    message: "A service-desk administrator posted a public reply to your ticket.",
    type: "reply",
    read: false,
    createdAt: now(),
  };
  db.notifications = db.notifications || [];
  db.notifications.push(notification);
  return notification;
}

export async function addTicketComment(ticketId, content, type, user) {
  if (backendAvailable === null) await checkBackend();
  let created = null;
  if (backendAvailable && backendPersistent && getToken()) {
    const data = await apiCall("POST", `/api/tickets/${ticketId}/comments`, { content, type });
    created = data.comment;
  }
  if (!created) {
    if (!DEMO_MODE) throw new Error("QuickDesk API is unavailable");
    created = { _id: uid(), ticketId, authorId: user._id, authorName: user.name, content, type, createdAt: now() };
  }
  const db = getDB();
  db.comments = db.comments.filter(comment => comment._id !== created._id);
  db.comments.push(created);
  if (!backendPersistent) addRequesterReplyNotification(db, ticketId, type, user);
  db.auditLogs.unshift({ _id: uid(), userId: user._id, action: "COMMENT_ADDED", detail: `Comment on ${ticketId}`, createdAt: now() });
  saveDB(db);
  return created;
}

export async function markNotificationsRead(userId) {
  const db = getDB();
  const unread = db.notifications.filter(item => item.userId === userId && !item.read);
  if (backendAvailable === null) await checkBackend();
  if (backendAvailable && backendPersistent && getToken()) {
    await Promise.allSettled(unread.map(item => apiCall("PUT", `/api/notifications/${item._id}/read`)));
  }
  db.notifications.forEach(item => { if (item.userId === userId) item.read = true; });
  saveDB(db);
}

export async function updateProfileData(user, fields) {
  let updated = { ...user, ...fields };
  if (backendAvailable === null) await checkBackend();
  if (backendAvailable && backendPersistent && getToken()) {
    const data = await apiCall("PUT", "/api/profile", fields);
    updated = { ...updated, ...(data.user || {}) };
  } else if (!DEMO_MODE) {
    throw new Error("QuickDesk API is unavailable");
  }
  const db = getDB();
  const idx = db.users.findIndex(item => item._id === user._id);
  if (idx !== -1) db.users[idx] = { ...db.users[idx], ...updated };
  saveDB(db);
  localStorage.setItem(AUTH_KEY, JSON.stringify(updated));
  return updated;
}

export async function changePasswordData(user, currentPassword, newPassword) {
  if (backendAvailable === null) await checkBackend();
  if (backendAvailable && backendPersistent && getToken()) {
    return apiCall("PUT", "/api/profile/password", { currentPassword, newPassword });
  }
  if (!DEMO_MODE) throw new Error("QuickDesk API is unavailable");
  const db = getDB();
  const idx = db.users.findIndex(item => item._id === user._id);
  if (idx === -1 || db.users[idx].password !== currentPassword) throw new Error("Current password is incorrect");
  db.users[idx].password = newPassword;
  saveDB(db);
  return { status: "password updated" };
}

// ── AUTH (tries backend first, falls back to localStorage) ─
export async function login(email, password) {
  const isOnline = await checkBackend();

  if (isOnline) {
    try {
      const data = await apiCall("POST", "/api/auth/login", { email, password });
      if (data.access_token) {
        localStorage.setItem(TOKEN_KEY, data.access_token);
        const session = { ...data.user, loginTime: now() };
        localStorage.setItem(AUTH_KEY, JSON.stringify(session));
        console.log("✅ Logged in via API");
        return session;
      }
    } catch (e) {
      console.warn("API login failed, trying localStorage:", e.message);
      if (backendPersistent) return null;
    }
  }

  // Explicit development-only demo fallback. Production builds require the API.
  if (!isOnline && !DEMO_MODE) {
    throw new Error("QuickDesk server is unavailable. Check the network and try again.");
  }
  if (!DEMO_MODE) return null;
  const db = getDB();
  const user = db.users?.find(u => u.email === email && u.password === password);
  if (!user) return null;
  const session = { ...user, password: undefined, loginTime: now() };
  localStorage.setItem(AUTH_KEY, JSON.stringify(session));
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ _id: uid(), userId: user._id, action: "LOGIN", detail: `${user.name} logged in (offline)`, createdAt: now() });
  saveDB(db);
  console.log("✅ Logged in via localStorage (offline mode)");
  return session;
}

export async function logout(userId) {
  try {
    const token = getToken();
    if (token) await apiCall("POST", "/api/auth/logout");
  } catch {}
  const db = getDB();
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ _id: uid(), userId, action: "LOGOUT", detail: "User logged out", createdAt: now() });
  saveDB(db);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(AUTH_KEY);
}

export function loginSync(email, password) {
  if (!DEMO_MODE) return null;
  const db = getDB();
  const user = db.users?.find(u => u.email === email && u.password === password);
  if (!user) return null;
  const session = { ...user, password: undefined, loginTime: now() };
  localStorage.setItem(AUTH_KEY, JSON.stringify(session));
  return session;
}

export function getSession() {
  // A real QuickDesk session must have the API token that identifies the user
  // to MongoDB. Discard legacy phone/desktop demo sessions instead of allowing
  // them to create records that exist only in that browser.
  if (!DEMO_MODE && !getToken()) {
    localStorage.removeItem(AUTH_KEY);
    return null;
  }
  const s = localStorage.getItem(AUTH_KEY);
  return s ? JSON.parse(s) : null;
}

// ── TICKET CREATION (backend + localStorage) ───────────────
export async function createTicket(ticketData, userId) {
  const isOnline = backendAvailable ?? await checkBackend();

  if (isOnline) {
    try {
      const data = await apiCall("POST", "/api/tickets", ticketData);
      console.log("✅ Ticket created via API:", data.ticket?._id);
      // Also save to localStorage so UI sees it immediately
      const db = getDB();
      if (data.ticket) {
        db.tickets = db.tickets || [];
        db.tickets = db.tickets.filter(t => t._id !== data.ticket._id);
        db.tickets.unshift({ ...ticketData, ...data.ticket, submittedBy: userId });
        db.ticketCounter = (db.ticketCounter || 5) + 1;
        db.notifications = db.notifications || [];
        db.notifications.push({ _id: uid(), userId, title: "Ticket Submitted ✅", message: `${formatTicketReference(data.ticket)} has been received and analyzed.`, type: "info", read: false, createdAt: now() });
        saveDB(db);
      }
      return data;
    } catch (e) {
      console.warn("API ticket create failed, using localStorage:", e.message);
      if (backendPersistent) throw e;
    }
  }

  if (!DEMO_MODE) throw new Error("QuickDesk API is unavailable");

  // Development demo fallback with deterministic triage.
  const db = getDB();
  const id = `TKT-${String(db.ticketCounter || 5).padStart(6, "0")}`;
  const text = `${ticketData.title} ${ticketData.description}`.toLowerCase();
  const priority = ticketData.isEmergency || /outage|breach|ransomware|all users/.test(text)
    ? "Critical"
    : /unable|cannot|blocked|urgent|deadline|vpn/.test(text)
      ? "High"
      : ticketData.impactLevel || "Medium";
  const slaHours = { Critical: 4, High: 8, Medium: 48, Low: 96 }[priority] || 48;
  const ticket = {
    _id: id,
    ticketNumber: db.ticketCounter || 5,
    ...ticketData,
    status: "New",
    priority,
    aiConfidence: 0.68,
    sentiment: ["Critical", "High"].includes(priority) ? "Urgent" : "Neutral",
    estimatedResolution: priority === "Critical" ? "4 hours" : priority === "High" ? "8 hours" : "2 business days",
    tags: [priority.toLowerCase(), (ticketData.department || "IT").toLowerCase()],
    submittedBy: userId,
    assignedDept: ticketData.department,
    assignedTo: null,
    createdAt: now(),
    updatedAt: now(),
    slaDeadline: new Date(Date.now() + slaHours * 3600000).toISOString(),
  };
  db.tickets = db.tickets || [];
  db.tickets.unshift(ticket);
  db.ticketCounter = (db.ticketCounter || 5) + 1;
  db.notifications = db.notifications || [];
  db.notifications.push({ _id: uid(), userId, title: "Ticket Submitted ✅", message: `${formatTicketReference(ticket)} has been received.`, type: "info", read: false, createdAt: now() });
  db.statusHistory = db.statusHistory || [];
  db.statusHistory.push({ _id: uid(), ticketId: id, from: null, to: "New", changedBy: userId, note: "Ticket submitted in demo mode", createdAt: now() });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({ _id: uid(), userId, action: "TICKET_CREATED", detail: `Created ${id}: ${ticketData.title}`, createdAt: now() });
  saveDB(db);
  return { status: "created", ticket };
}

// ── GLOBAL STYLES ──────────────────────────────────────────
export function injectGlobalStyles() {
  if (document.getElementById("qd-global-styles")) return;
  const s = document.createElement("style");
  s.id = "qd-global-styles";
  s.textContent = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { color-scheme: light; --qd-bg: #F4F5F1; --qd-surface: #FFFFFF; --qd-line: #E2E5E1; --qd-ink: #202B38; --qd-muted: #687481; --qd-accent: #2F7D73; }
    :root[data-theme="dark"] { color-scheme: dark; --qd-bg: #0C1420; --qd-surface: #151F2E; --qd-line: #29374A; --qd-ink: #E8EEF5; --qd-muted: #9EACBB; --qd-accent: #72B8AC; }
    html { background: var(--qd-bg); }
    body { font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--qd-bg); color: var(--qd-ink); letter-spacing: -0.005em; transition: background-color .2s ease, color .2s ease; }
    ::selection { background: rgba(47,125,115,0.18); }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #C4CAC7; border: 2px solid transparent; background-clip: padding-box; border-radius: 999px; }
    input, textarea, select, button { font: inherit; }
    button { cursor: pointer; border: none; outline: none; transition: background-color .16s ease, border-color .16s ease, color .16s ease, transform .16s ease, box-shadow .16s ease; }
    button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 3px solid rgba(47,125,115,.18); outline-offset: 2px; }
    button:disabled { cursor: not-allowed; opacity: .58; transform: none !important; }
    .qd-card { background: rgba(255,255,255,.96); border-radius: 16px; box-shadow: 0 1px 2px rgba(23,34,53,.04), 0 10px 28px rgba(23,34,53,.045); border: 1px solid var(--qd-line); }
    .qd-badge { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 999px; font-size: 11px; line-height: 1.15; font-weight: 650; letter-spacing: .01em; }
    .qd-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 9px 16px; border-radius: 10px; font-size: 13px; font-weight: 650; }
    .qd-btn:hover { transform: translateY(-1px); }
    .qd-btn-primary { background: #2F7D73; color: white; box-shadow: 0 6px 16px rgba(47,125,115,.18); }
    .qd-btn-primary:hover { background: #286D65; box-shadow: 0 8px 20px rgba(47,125,115,.22); }
    .qd-btn-secondary { background: #EDF5F2; color: #24655E; border: 1px solid #CFE1DC; }
    .qd-btn-secondary:hover { background: #E4F0EC; }
    .qd-btn-ghost { background: #FFFFFF; color: #596674; border: 1px solid #DCE1DE; }
    .qd-btn-ghost:hover { background: #F7F8F5; border-color: #C9D0CC; }
    .qd-btn-danger { background: #FAEEEE; color: #A94444; border: 1px solid #ECCFCF; }
    .qd-input { width: 100%; min-height: 42px; padding: 10px 13px; border-radius: 10px; background: #FBFCFA; color: var(--qd-ink); border: 1px solid #D9DEDA; font-size: 14px; outline: none; }
    .qd-input:hover { border-color: #C5CCC8; }
    .qd-input:focus { background: white; border-color: #71A79F; box-shadow: 0 0 0 3px rgba(47,125,115,.09); }
    .qd-label { display: block; font-size: 11px; font-weight: 700; color: #66727F; margin-bottom: 7px; text-transform: uppercase; letter-spacing: .07em; }
    .qd-divider { height: 1px; background: var(--qd-line); margin: 18px 0; }
    .ticket-row { cursor: pointer; }
    .ticket-row:hover { background: #F6FAF8 !important; }
    .ticket-row td { border-bottom-color: #EDF0ED !important; }
    th { font-weight: 700 !important; color: #74808D !important; }
    .fade-in { animation: fadeIn .22s ease both; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.5} }
    .spinner { width: 19px; height: 19px; border: 2px solid rgba(47,125,115,.24); border-top-color: #2F7D73; border-radius: 50%; animation: spin .7s linear infinite; display: inline-block; }
    .ai-glow { background: linear-gradient(145deg, #F1F7F4, #F7F6FA); border: 1px solid #D8E5E1; }
    :root[data-theme="dark"] .qd-card { background: rgba(21,31,46,.97); border-color: var(--qd-line); box-shadow: 0 12px 34px rgba(0,0,0,.18); }
    :root[data-theme="dark"] .qd-login-page { background: radial-gradient(circle at 12% 10%, rgba(71,145,132,.13), transparent 30%), radial-gradient(circle at 92% 88%, rgba(110,106,145,.12), transparent 28%), var(--qd-bg) !important; }
    :root[data-theme="dark"] .qd-topbar { background: rgba(12,20,32,.9) !important; border-color: var(--qd-line) !important; }
    :root[data-theme="dark"] .qd-topbar button, :root[data-theme="dark"] .qd-theme-toggle { background: #182435 !important; border-color: #314155 !important; color: var(--qd-ink) !important; }
    :root[data-theme="dark"] .qd-login-shell, :root[data-theme="dark"] .qd-ticket-modal, :root[data-theme="dark"] .qd-account-menu { background: var(--qd-surface) !important; border-color: var(--qd-line) !important; }
    :root[data-theme="dark"] .qd-input, :root[data-theme="dark"] input, :root[data-theme="dark"] textarea, :root[data-theme="dark"] select { background: #101A28 !important; color: var(--qd-ink) !important; border-color: #314155 !important; }
    :root[data-theme="dark"] option { background: #101A28; color: var(--qd-ink); }
    :root[data-theme="dark"] .qd-btn-ghost { background: #182435; color: var(--qd-ink); border-color: #314155; }
    :root[data-theme="dark"] .qd-btn-secondary { background: #19302F; color: #9FD5CC; border-color: #31514D; }
    :root[data-theme="dark"] .ai-glow { background: linear-gradient(145deg, #142529, #1B2031); border-color: #2C4247; }
    :root[data-theme="dark"] .qd-similar-case { background: rgba(12,20,32,.76) !important; border-color: #304053 !important; }
    :root[data-theme="dark"] .qd-resolution-panel { background: linear-gradient(135deg, #102B2E, #1A2237) !important; border-color: #2D5B5B !important; }
    :root[data-theme="dark"] .qd-ai-pill { background: #202940 !important; color: #C9C3FF !important; border: 1px solid #3C4662 !important; }
    :root[data-theme="dark"] .qd-attachment-panel { background: #111C2B !important; border-color: #304053 !important; }
    :root[data-theme="dark"] .qd-attachment-item { background: #17302F !important; border-color: #315651 !important; color: #A9DDD4 !important; }
    :root[data-theme="dark"] .qd-ai-hero { background: linear-gradient(145deg, #151F2E, #17283A) !important; }
    :root[data-theme="dark"] .qd-ai-provider { background: #19302F !important; border-color: #31514D !important; color: #A9DDD4 !important; }
    :root[data-theme="dark"] .qd-ai-tabs { background: #111B29 !important; border-color: #2E3D50 !important; }
    :root[data-theme="dark"] .qd-ai-tab { color: var(--qd-muted) !important; }
    :root[data-theme="dark"] .qd-ai-tab.is-active { background: #1B2A3D !important; border-color: #3A4B60 !important; color: var(--qd-ink) !important; }
    :root[data-theme="dark"] .qd-ai-result-card { background: #101A28 !important; border-color: #304053 !important; }
    :root[data-theme="dark"] .qd-self-help-panel { background: linear-gradient(135deg, #102B2E, #1A2237) !important; border-color: #2D5B5B !important; }
    :root[data-theme="dark"] .qd-notification-card { background: #151F2E !important; border-color: #2D3C50 !important; }
    :root[data-theme="dark"] .qd-notification-info { box-shadow: inset 3px 0 #4E8E84, 0 12px 30px rgba(0,0,0,.14) !important; }
    :root[data-theme="dark"] .qd-notification-update { box-shadow: inset 3px 0 #547F98, 0 12px 30px rgba(0,0,0,.14) !important; }
    :root[data-theme="dark"] .qd-notification-critical { box-shadow: inset 3px 0 #B65D5D, 0 12px 30px rgba(0,0,0,.14) !important; }
    :root[data-theme="dark"] .qd-notification-success { box-shadow: inset 3px 0 #4D9278, 0 12px 30px rgba(0,0,0,.14) !important; }
    :root[data-theme="dark"] .qd-notification-icon { background: #101A28 !important; border-color: #314155 !important; }
    :root[data-theme="dark"] .qd-knowledge-editor, :root[data-theme="dark"] .qd-knowledge-card { background: #151F2E !important; border-color: #2D3C50 !important; }
    :root[data-theme="dark"] .qd-knowledge-tag { background: #17302F !important; color: #A9DDD4 !important; }
    :root[data-theme="dark"] .qd-notes-hero { background: linear-gradient(135deg, #102B2E, #1A2237) !important; }
    :root[data-theme="dark"] .qd-report-table thead tr { background: #111B29 !important; }
    :root[data-theme="dark"] .ticket-row:hover { background: #192638 !important; }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; } }
    @media (max-width: 900px) {
      .qd-sidebar { width: 72px !important; }
      .qd-sidebar .qd-nav-label, .qd-sidebar .qd-brand-copy, .qd-sidebar .qd-user-copy, .qd-sidebar .qd-collapse-copy { display: none !important; }
      .qd-sidebar .qd-nav-button { justify-content: center !important; padding: 11px !important; }
      .qd-topbar { left: 72px !important; padding: 0 18px !important; }
      .qd-main { margin-left: 72px !important; }
    }
    @media (max-width: 1180px) {
      .qd-topbar { padding-left: 18px !important; padding-right: 18px !important; }
      .qd-topbar-date, .qd-topbar-user-name, .qd-install-label { display: none !important; }
      .qd-install-button { width: 40px !important; padding: 0 !important; justify-content: center !important; }
      .qd-topbar-actions { gap: 7px !important; }
      .qd-topbar-title { max-width: min(300px, 42vw); }
      .qd-main { min-width: 0; overflow-x: clip; }
    }
    @media (max-width: 680px) {
      body { padding-bottom: env(safe-area-inset-bottom); }
      .qd-sidebar {
        width: 100% !important;
        min-height: 0 !important;
        height: calc(72px + env(safe-area-inset-bottom)) !important;
        inset: auto 0 0 0 !important;
        display: block !important;
        border-right: 0 !important;
        border-top: 1px solid rgba(255,255,255,.1) !important;
        box-shadow: 0 -10px 30px rgba(23,34,53,.16) !important;
      }
      .qd-sidebar > div:first-child, .qd-sidebar > div:last-child, .qd-sidebar > .qd-brand-copy { display: none !important; }
      .qd-sidebar nav {
        height: 100%;
        display: flex !important;
        align-items: stretch;
        gap: 2px;
        padding: 7px 6px calc(7px + env(safe-area-inset-bottom)) !important;
        overflow-x: auto !important;
        overflow-y: hidden !important;
        scrollbar-width: none;
      }
      .qd-sidebar nav::-webkit-scrollbar { display: none; }
      .qd-sidebar .qd-nav-button {
        width: auto !important;
        min-width: 54px !important;
        min-height: 56px !important;
        flex: 1 0 54px;
        margin: 0 !important;
        padding: 6px 5px !important;
        flex-direction: column;
        justify-content: center !important;
        gap: 2px !important;
        border-radius: 12px !important;
        text-align: center !important;
      }
      .qd-sidebar .qd-nav-label {
        display: block !important;
        width: 100%;
        max-width: 72px;
        overflow: hidden;
        color: inherit;
        font-size: 9px;
        font-weight: 650;
        line-height: 1.15;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .qd-sidebar .qd-nav-icon { width: 24px !important; height: 24px !important; font-size: 17px !important; }
      .qd-sidebar .qd-nav-active-indicator { left: 14px !important; right: 14px !important; top: -7px !important; bottom: auto !important; width: auto !important; height: 3px !important; border-radius: 0 0 4px 4px !important; }
      .qd-topbar { left: 0 !important; height: 64px !important; padding: 0 14px !important; }
      .qd-main { margin-left: 0 !important; padding-bottom: calc(86px + env(safe-area-inset-bottom)) !important; }
      .qd-main > div { padding: 16px 14px 24px !important; }
      .qd-topbar-date, .qd-topbar-user-name { display: none !important; }
      .qd-card { border-radius: 13px; }
      .qd-btn { min-height: 44px; }
      .qd-input, input, select, textarea { font-size: 16px !important; }
      .qd-login-shell { grid-template-columns: 1fr !important; min-height: auto !important; }
      .qd-login-brand-panel { display: none !important; }
      .qd-login-shell > section:last-child { padding: 30px 22px 26px !important; }
      table { min-width: 650px; }
      .qd-card:has(table) { overflow-x: auto !important; }
      table:has(.ticket-row) { display: block; min-width: 0 !important; }
      table:has(.ticket-row) thead { display: none; }
      table:has(.ticket-row) tbody { display: grid; gap: 9px; padding: 10px; }
      table:has(.ticket-row) .ticket-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 8px 12px;
        padding: 13px;
        background: #FBFCFA;
        border: 1px solid #E3E8E4 !important;
        border-radius: 12px;
      }
      :root[data-theme="dark"] table:has(.ticket-row) .ticket-row { background: #111C2B !important; border-color: #304053 !important; }
      table:has(.ticket-row) .ticket-row td { display: block; padding: 0 !important; border: 0 !important; max-width: none !important; }
      table:has(.ticket-row) .ticket-row td:nth-child(1) { grid-column: 1; grid-row: 1; }
      table:has(.ticket-row) .ticket-row td:nth-child(5) { grid-column: 2; grid-row: 1; text-align: right; }
      table:has(.ticket-row) .ticket-row td:nth-child(2) { grid-column: 1 / -1; grid-row: 2; }
      table:has(.ticket-row) .ticket-row td:nth-child(2) > div:first-child { white-space: normal !important; line-height: 1.4; }
      table:has(.ticket-row) .ticket-row td:nth-child(3) { grid-column: 1; grid-row: 3; }
      table:has(.ticket-row) .ticket-row td:nth-child(4) { grid-column: 2; grid-row: 3; text-align: right; }
      .qd-ticket-modal-backdrop { padding: 8px !important; align-items: flex-end !important; }
      .qd-ticket-modal { max-height: calc(100dvh - 16px) !important; border-radius: 18px 18px 10px 10px !important; }
      .qd-ticket-modal-header { padding: 16px !important; }
      .qd-ticket-modal-tabs { padding: 0 6px !important; overflow-x: auto; }
      .qd-ticket-modal-tabs button { min-height: 46px; padding: 8px 12px !important; white-space: nowrap; }
      .qd-ticket-modal-body { padding: 16px !important; padding-bottom: calc(20px + env(safe-area-inset-bottom)) !important; }
    }
    @media (max-width: 760px) {
      .qd-two-col { grid-template-columns: 1fr !important; }
      .qd-report-metrics { grid-template-columns: repeat(2, minmax(120px, 1fr)) !important; }
      .qd-report-hero { padding: 22px 20px !important; }
    }
    @media (max-width: 460px) {
      .qd-report-metrics { grid-template-columns: 1fr !important; }
      .qd-install-label { display: none !important; }
      .qd-install-button { padding: 0 10px !important; }
    }
    @media print {
      @page { size: A4 landscape; margin: 10mm; }
      body { background: white !important; color: #202B38 !important; }
      .qd-sidebar, .qd-topbar, .qd-no-print { display: none !important; }
      .qd-main { margin: 0 !important; padding: 0 !important; }
      .qd-main > div { max-width: none !important; padding: 0 !important; }
      .qd-report { animation: none !important; }
      .qd-report-hero { box-shadow: none !important; margin-bottom: 10px !important; padding: 16px 20px !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      .qd-report-title { display: block !important; margin: 0 0 10px; }
      .qd-report-title h1 { font-size: 18px; margin: 0 0 3px; }
      .qd-report-title p { font-size: 9px; color: #687481; }
      .qd-report-metrics { grid-template-columns: repeat(4, 1fr) !important; gap: 7px !important; margin-bottom: 10px !important; }
      .qd-report-charts { grid-template-columns: 1fr 1fr !important; gap: 8px !important; margin-bottom: 10px !important; }
      .qd-report .qd-card { box-shadow: none !important; border-color: #D8DEDA !important; break-inside: avoid; }
      .qd-report-table { min-width: 0 !important; table-layout: fixed; }
      .qd-report-table th, .qd-report-table td { padding: 5px 6px !important; overflow-wrap: anywhere; }
      .qd-report-ledger { break-inside: auto !important; }
      .qd-report-ledger tr { break-inside: avoid; }
      .qd-report-ledger thead { display: table-header-group; }
    }
  `;
  document.head.appendChild(s);
}

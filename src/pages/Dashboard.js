import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  getDB, saveDB, fmtTime, timeAgo, BRAND, STATUS_META, PRIORITY_META,
  createTicket, updateTicketData, loadTicketComments, addTicketComment,
  markNotificationsRead, updateProfileData, changePasswordData,
  formatTicketReference,
} from "../utils/db";
import {
  createAssetAPI, createKnowledgeArticleAPI, createSupportNoteAPI, deleteAssetAPI,
  deleteKnowledgeArticleAPI, deleteSupportNoteAPI, downloadTicketAttachmentAPI, getServiceHealth,
  getReportMetricsAPI, getSimilarResolutionsAPI, getSupportNotesAPI, openAssetImageAPI, requestAI,
  submitSelfHelpFeedbackAPI, updateAssetAPI, updateKnowledgeArticleAPI, updateSupportNoteAPI,
} from "../utils/api";

function localDateValue(date) {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function readableAiText(value) {
  return String(value || "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .trim();
}

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_ATTACHMENT_EXTENSIONS = /\.(pdf|png|jpe?g|docx?|txt)$/i;

function readTicketAttachment(file) {
  return new Promise((resolve, reject) => {
    if (!ALLOWED_ATTACHMENT_EXTENSIONS.test(file.name)) {
      reject(new Error(`${file.name}: choose a PDF, PNG, JPG, DOC, DOCX or TXT file.`));
      return;
    }
    if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) {
      reject(new Error(`${file.name}: the maximum attachment size is 5 MB.`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`${file.name}: the file could not be read.`));
    reader.onload = () => resolve({
      name: file.name,
      contentType: file.type || "application/octet-stream",
      size: file.size,
      dataBase64: String(reader.result || "").split(",").pop(),
    });
    reader.readAsDataURL(file);
  });
}

function readAssetImage(file) {
  return new Promise((resolve, reject) => {
    if (!/\.(png|jpe?g)$/i.test(file.name) || !["image/png", "image/jpeg"].includes(file.type)) {
      reject(new Error("Choose a PNG or JPG asset image."));
      return;
    }
    if (file.size < 1 || file.size > 2 * 1024 * 1024) {
      reject(new Error("The asset image must be 2 MB or smaller."));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, contentType: file.type, size: file.size, dataBase64: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(new Error("The asset image could not be read."));
    reader.readAsDataURL(file);
  });
}

export function getReportRange(period, reference = new Date(), customFrom = "", customTo = "") {
  const end = new Date(reference);
  let start = new Date(reference);
  if (period === "daily") start.setHours(0, 0, 0, 0);
  if (period === "weekly") {
    const dayFromMonday = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - dayFromMonday);
    start.setHours(0, 0, 0, 0);
  }
  if (period === "monthly") start = new Date(start.getFullYear(), start.getMonth(), 1);
  if (period === "yearly") start = new Date(start.getFullYear(), 0, 1);
  if (period === "custom") {
    start = customFrom ? new Date(`${customFrom}T00:00:00`) : new Date(0);
    const customEnd = customTo ? new Date(`${customTo}T23:59:59.999`) : end;
    return { start, end: customEnd };
  }
  return { start, end };
}

export function filterTicketsForReport(tickets, range) {
  return tickets.filter(ticket => {
    const created = new Date(ticket.createdAt);
    return !Number.isNaN(created.getTime()) && created >= range.start && created <= range.end;
  });
}

function formatReportDuration(minutes) {
  if (minutes == null) return "No data";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} h`;
  return `${(minutes / 1440).toFixed(1)} d`;
}

function exportTicketsCsv(tickets) {
  const columns = ["Ticket reference", "Title", "Department", "Priority", "Status", "Submitted", "SLA Deadline"];
  const escape = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = tickets.map(ticket => [
    formatTicketReference(ticket), ticket.title, ticket.assignedDept || ticket.department,
    ticket.priority, ticket.status, ticket.createdAt, ticket.slaDeadline,
  ]);
  const csv = [columns, ...rows].map(row => row.map(escape).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `quickdesk-tickets-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

// ── STAT CARD ──────────────────────────────────────────────
function StatCard({ label, value, icon, color, sub }) {
  return (
    <div className="qd-card" style={{ padding: "17px 18px", flex: 1, minWidth: 150, position: "relative", overflow: "hidden" }}>
      <div style={{ position: "absolute", inset: "0 auto 0 0", width: 3, background: color, opacity: .7 }} />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 680, color: BRAND.textSec, letterSpacing: ".02em" }}>{label}</div>
        <div style={{ width: 30, height: 30, borderRadius: 9, background: `${color}14`, color, display: "grid", placeItems: "center", fontSize: 14, fontWeight: 760 }}>
        {icon}
        </div>
      </div>
      <div style={{ fontSize: 26, fontWeight: 740, color: BRAND.textPri, lineHeight: 1, letterSpacing: "-.035em" }}>{value}</div>
      {sub && <div style={{ fontSize: 10, color: BRAND.slateDark, marginTop: 6 }}>{sub}</div>}
    </div>
  );
}

// ── TICKET ROW ─────────────────────────────────────────────
function TicketRow({ ticket, onClick }) {
  const st = STATUS_META[ticket.status]    || STATUS_META["New"];
  const pr = PRIORITY_META[ticket.priority] || PRIORITY_META["Medium"];
  const slaBreached = new Date(ticket.slaDeadline) < new Date() && !["Resolved", "Closed"].includes(ticket.status);
  return (
    <tr className="ticket-row" onClick={onClick} style={{ borderBottom: "1px solid rgba(163,174,208,0.08)", transition: "background 0.15s" }}>
      <td style={{ padding: "12px 16px", fontSize: 12, fontFamily: "JetBrains Mono, monospace", color: BRAND.teal, fontWeight: 600, whiteSpace: "nowrap" }}>
        {formatTicketReference(ticket)}
        {slaBreached && <span style={{ marginLeft: 6, fontSize: 9, background: BRAND.redAlert, color: "white", padding: "1px 5px", borderRadius: 4, fontFamily: "Inter" }}>SLA</span>}
        {ticket.isEmergency && <span style={{ marginLeft: 4, fontSize: 9 }}>🚨</span>}
      </td>
      <td style={{ padding: "12px 16px", maxWidth: 260 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: BRAND.textPri, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ticket.title}</div>
        <div style={{ fontSize: 11, color: BRAND.textSec, marginTop: 2 }}>{ticket.department} · {ticket.subcategory}</div>
      </td>
      <td style={{ padding: "12px 16px" }}>
        <span className="qd-badge" style={{ background: pr.bg, color: pr.color }}>{pr.icon} {ticket.priority}</span>
      </td>
      <td style={{ padding: "12px 16px" }}>
        <span className="qd-badge" style={{ background: st.bg, color: st.color }}>{st.label}</span>
      </td>
      <td style={{ padding: "12px 16px", fontSize: 12, color: BRAND.textSec, whiteSpace: "nowrap" }}>{timeAgo(ticket.createdAt)}</td>
    </tr>
  );
}

// ── TICKET MODAL ───────────────────────────────────────────
function TicketModal({ ticket, onClose, isAdmin, currentUser }) {
  const [localTicket, setLocalTicket] = useState(ticket);
  const [activeTab, setActiveTab]     = useState("details");
  const [comment, setComment]         = useState("");
  const [commentType, setCommentType] = useState("public");
  const [aiResponse, setAiResponse]   = useState("");
  const [aiLoading, setAiLoading]     = useState(false);
  const [similarCases, setSimilarCases] = useState([]);
  const [similarLoading, setSimilarLoading] = useState(isAdmin);
  const [similarNotice, setSimilarNotice] = useState("");
  const [selfHelpSaving, setSelfHelpSaving] = useState(false);
  const [, setDataVersion] = useState(0);

  useEffect(() => {
    let active = true;
    loadTicketComments(ticket._id)
      .then(() => { if (active) setDataVersion(value => value + 1); })
      .catch(() => {});
    return () => { active = false; };
  }, [ticket._id]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let active = true;
    setSimilarLoading(true);
    getSimilarResolutionsAPI(ticket)
      .then(data => {
        if (!active) return;
        setSimilarCases(data.matches || []);
        setSimilarNotice(data.notice || "");
      })
      .catch(() => {
        if (active) setSimilarNotice("Historical suggestions are temporarily unavailable.");
      })
      .finally(() => { if (active) setSimilarLoading(false); });
    return () => { active = false; };
  }, [isAdmin, ticket]);

  const db       = getDB();
  const history  = db.statusHistory.filter(s => s.ticketId === localTicket._id);
  const comments = db.comments.filter(c => c.ticketId === localTicket._id);
  const pr = PRIORITY_META[localTicket.priority] || PRIORITY_META["Medium"];
  const st = STATUS_META[localTicket.status]     || STATUS_META["New"];

  const updateStatus = async newStatus => {
    try {
      await updateTicketData(localTicket._id, { status: newStatus }, currentUser._id);
      setLocalTicket(previous => ({ ...previous, status: newStatus }));
      setDataVersion(value => value + 1);
    } catch (error) {
      alert(error.message);
    }
  };

  const addComment = async () => {
    if (!comment.trim()) return;
    try {
      await addTicketComment(localTicket._id, comment.trim(), commentType, currentUser);
      setComment("");
      setDataVersion(value => value + 1);
    } catch (error) {
      alert(error.message);
    }
  };

  const generateAiResponse = async () => {
    setAiLoading(true);
    try {
      const resp = await requestAI("agent-response", `Ticket: ${localTicket.title}\nStatus: ${localTicket.status}\nPriority: ${localTicket.priority}`);
      setAiResponse(resp || "The provider returned an empty response.");
    } catch (error) {
      setAiResponse(`Live AI unavailable — ${error.message}`);
    } finally {
      setAiLoading(false);
    }
  };

  const recordSelfHelp = async helpful => {
    setSelfHelpSaving(true);
    try {
      const response = await submitSelfHelpFeedbackAPI(localTicket._id, helpful);
      setLocalTicket(response.ticket);
      const local = getDB();
      local.tickets = local.tickets.map(item => item._id === response.ticket._id ? response.ticket : item);
      saveDB(local);
      setDataVersion(value => value + 1);
    } catch (error) {
      alert(error.message);
    } finally {
      setSelfHelpSaving(false);
    }
  };

  const tabBtn = t => ({
    padding: "8px 16px", fontSize: 13, fontWeight: 600, background: "none", border: "none",
    color: activeTab === t ? BRAND.teal : BRAND.textSec, cursor: "pointer",
    borderBottom: activeTab === t ? `2px solid ${BRAND.teal}` : "2px solid transparent",
  });

  return createPortal(
    <div className="qd-ticket-modal-backdrop" onClick={e => e.target === e.currentTarget && onClose()} style={{ position: "fixed", inset: 0, background: "rgba(11,20,55,0.55)", backdropFilter: "blur(4px)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div className="fade-in qd-ticket-modal" style={{ background: "white", borderRadius: 20, width: "100%", maxWidth: 740, maxHeight: "90vh", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* Header */}
        <div className="qd-ticket-modal-header" style={{ padding: "20px 24px", borderBottom: "1px solid rgba(163,174,208,0.15)", display: "flex", alignItems: "flex-start", justifyContent: "space-between" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              <span style={{ fontFamily: "JetBrains Mono, monospace", fontWeight: 700, color: BRAND.teal, fontSize: 14 }}>{formatTicketReference(localTicket)}</span>
              <span className="qd-badge" style={{ background: pr.bg, color: pr.color }}>{pr.icon} {localTicket.priority}</span>
              <span className="qd-badge" style={{ background: st.bg, color: st.color }}>{st.label}</span>
              {localTicket.isEmergency && <span className="qd-badge" style={{ background: "rgba(255,91,91,0.12)", color: BRAND.redAlert }}>🚨 Emergency</span>}
            </div>
            <h2 style={{ fontSize: 17, fontWeight: 700, color: BRAND.textPri }}>{localTicket.title}</h2>
          </div>
          <button aria-label="Close ticket" onClick={onClose} style={{ background: "rgba(163,174,208,0.15)", border: "none", borderRadius: 8, width: 32, height: 32, fontSize: 16, cursor: "pointer", flexShrink: 0, marginLeft: 12 }}>✕</button>
        </div>

        {/* Tabs */}
        <div className="qd-ticket-modal-tabs" style={{ borderBottom: "1px solid rgba(163,174,208,0.15)", display: "flex", padding: "0 20px" }}>
          {["details", "comments", "timeline"].map(t => (
            <button key={t} onClick={() => setActiveTab(t)} style={tabBtn(t)}>
              {t === "details" ? "📋 Details" : t === "comments" ? "💬 Comments" : "📅 Timeline"}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="qd-ticket-modal-body" style={{ flex: 1, overflow: "auto", padding: 24 }}>

          {/* DETAILS */}
          {activeTab === "details" && (
            <div className="fade-in">
              <p style={{ color: BRAND.textSec, fontSize: 13, lineHeight: 1.7, marginBottom: 20, background: "rgba(163,174,208,0.06)", borderRadius: 10, padding: 14 }}>{localTicket.description}</p>
              {!isAdmin && localTicket.selfHelpGuidance && (
                <div className="qd-self-help-panel" style={{ marginBottom: 20, padding: 16, borderRadius: 12, background: "linear-gradient(135deg, #EEF8F5, #F3F5FB)", border: "1px solid #CAE3DC" }}>
                  <div style={{ fontSize: 11, color: BRAND.teal, textTransform: "uppercase", letterSpacing: ".06em", fontWeight: 750, marginBottom: 8 }}>AI-guided steps while support reviews your ticket</div>
                  <div style={{ whiteSpace: "pre-wrap", color: BRAND.textPri, fontSize: 12, lineHeight: 1.7 }}>{readableAiText(localTicket.selfHelpGuidance)}</div>
                  {localTicket.selfHelpFeedback ? <div style={{ marginTop: 12, fontSize: 12, fontWeight: 650, color: localTicket.selfHelpFeedback === "helpful" ? BRAND.green : BRAND.textSec }}>{localTicket.selfHelpFeedback === "helpful" ? "You confirmed these steps fixed the issue; the ticket was resolved." : "Support will continue reviewing this ticket."}</div> : <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}><button className="qd-btn qd-btn-primary" disabled={selfHelpSaving} onClick={() => recordSelfHelp(true)}>This fixed it</button><button className="qd-btn qd-btn-ghost" disabled={selfHelpSaving} onClick={() => recordSelfHelp(false)}>I still need help</button></div>}
                </div>
              )}
              <div className="qd-attachment-panel" style={{ marginBottom: 20, padding: 14, borderRadius: 10, border: "1px solid rgba(163,174,208,0.2)", background: "rgba(163,174,208,0.06)" }}>
                <div style={{ fontSize: 11, color: BRAND.textSec, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5, fontWeight: 700 }}>
                  Attachments ({localTicket.attachments?.length || 0})
                </div>
                {localTicket.attachments?.length ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {localTicket.attachments.map((attachment, index) => {
                      const item = typeof attachment === "string"
                        ? { index, name: attachment, available: false }
                        : { index, ...attachment };
                      return (
                        <button
                          key={`${item.name}-${index}`}
                          className="qd-attachment-item"
                          disabled={!item.available}
                          title={item.available ? "Open or download attachment" : "This older ticket saved only the filename; ask the requester to attach the file again"}
                          onClick={async () => {
                            try {
                              await downloadTicketAttachmentAPI(localTicket._id, item);
                            } catch (error) {
                              alert(error.message);
                            }
                          }}
                          style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "7px 10px", borderRadius: 8, border: "1px solid rgba(47,125,115,.24)", background: "rgba(47,125,115,.08)", color: BRAND.teal, fontSize: 12, fontWeight: 650 }}
                        >
                          📎 {item.name}
                          {item.size ? <span style={{ color: BRAND.textSec, fontSize: 10 }}>{Math.ceil(item.size / 1024)} KB</span> : null}
                          <span style={{ fontSize: 10 }}>{item.available ? (/^(image\/|application\/pdf)/.test(item.contentType || "") ? "Open" : "Download") : "Re-upload required"}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ color: BRAND.textSec, fontSize: 12 }}>No files were attached to this ticket.</div>
                )}
              </div>
              <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 20 }}>
                {[
                  ["Department", localTicket.department], ["Subcategory", localTicket.subcategory || "—"],
                  ["Location", localTicket.location || "—"], ["Asset", localTicket.assetName || "—"],
                  ["Submitted", fmtTime(localTicket.createdAt)], ["SLA Deadline", fmtTime(localTicket.slaDeadline)],
                  ["AI Confidence", `${Math.round((localTicket.aiConfidence || 0.7) * 100)}%`], ["Est. Resolution", localTicket.estimatedResolution || "—"],
                ].map(([k, v]) => (
                  <div key={k} style={{ background: "rgba(163,174,208,0.06)", borderRadius: 8, padding: "10px 14px" }}>
                    <div style={{ fontSize: 11, color: BRAND.textSec, marginBottom: 3, textTransform: "uppercase", letterSpacing: 0.5, fontWeight: 600 }}>{k}</div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: BRAND.textPri }}>{v}</div>
                  </div>
                ))}
              </div>

              {/* Admin status update */}
              {isAdmin && (
                <>
                  <div style={{ height: 1, background: "rgba(163,174,208,0.2)", margin: "16px 0" }} />
                  <h4 style={{ fontSize: 13, fontWeight: 700, color: BRAND.textPri, marginBottom: 10 }}>Update Status</h4>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {Object.keys(STATUS_META).map(s => (
                      <button key={s} onClick={() => updateStatus(s)} style={{
                        padding: "6px 12px", fontSize: 11, borderRadius: 8, cursor: "pointer",
                        background: localTicket.status === s ? STATUS_META[s].bg : "rgba(163,174,208,0.08)",
                        color: localTicket.status === s ? STATUS_META[s].color : BRAND.textSec,
                        border: `1px solid ${localTicket.status === s ? STATUS_META[s].color + "44" : "rgba(163,174,208,0.2)"}`,
                        fontWeight: localTicket.status === s ? 700 : 500,
                      }}>{s}</button>
                    ))}
                  </div>

                  <div className="qd-resolution-panel" style={{ marginTop: 20, background: "linear-gradient(135deg, rgba(0,198,174,0.08), rgba(108,99,255,0.06))", border: "1px solid rgba(0,198,174,0.2)", borderRadius: 14, padding: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", marginBottom: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 800, color: BRAND.teal, textTransform: "uppercase", letterSpacing: 0.6 }}>Resolution intelligence</div>
                        <div style={{ fontSize: 12, color: BRAND.textSec, marginTop: 3 }}>Similar resolved incidents from the sanitised case library and ticket history</div>
                      </div>
                      <span className="qd-badge qd-ai-pill" style={{ background: "white", color: BRAND.purple, flexShrink: 0 }}>Explainable match</span>
                    </div>
                    {similarLoading && <div style={{ fontSize: 12, color: BRAND.textSec, padding: "10px 0" }}>Finding related resolutions…</div>}
                    {!similarLoading && similarCases.length === 0 && <div style={{ fontSize: 12, color: BRAND.textSec, padding: "8px 0" }}>No sufficiently similar resolved incidents were found.</div>}
                    {similarCases.map(match => (
                      <div className="qd-similar-case" key={match.ticketId} style={{ background: "rgba(255,255,255,0.88)", border: "1px solid rgba(163,174,208,0.18)", borderRadius: 10, padding: 12, marginTop: 9 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
                          <div>
                            <div style={{ fontSize: 12, fontWeight: 700, color: BRAND.textPri }}>{match.title}</div>
                            <div style={{ fontSize: 10, color: BRAND.textSec, marginTop: 3 }}>{match.ticketId} · {match.subcategory} · {match.matchReason}</div>
                          </div>
                          <span className="qd-badge" style={{ background: "rgba(5,205,153,0.12)", color: BRAND.green, flexShrink: 0 }}>{match.similarity}% match</span>
                        </div>
                        <p style={{ fontSize: 12, color: BRAND.textPri, lineHeight: 1.55, marginTop: 9 }}>{match.resolution}</p>
                        <button onClick={() => { setAiResponse(`Suggested from ${match.ticketId} — ${match.resolution}`); setActiveTab("comments"); }} className="qd-btn qd-btn-secondary" style={{ marginTop: 9, padding: "6px 10px", fontSize: 11 }}>Use as reply draft</button>
                      </div>
                    ))}
                    {similarNotice && <div style={{ fontSize: 10, color: BRAND.textSec, lineHeight: 1.5, marginTop: 10 }}>{similarNotice}</div>}
                  </div>
                </>
              )}

              {/* Resolution */}
              {localTicket.resolution && (
                <div style={{ marginTop: 16, background: "rgba(5,205,153,0.06)", border: "1px solid rgba(5,205,153,0.2)", borderRadius: 10, padding: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: BRAND.green, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Resolution</div>
                  <p style={{ fontSize: 13, color: BRAND.textPri, lineHeight: 1.6 }}>{localTicket.resolution}</p>
                </div>
              )}
            </div>
          )}

          {/* COMMENTS */}
          {activeTab === "comments" && (
            <div className="fade-in">
              {comments.length === 0 && <div style={{ textAlign: "center", padding: 30, color: BRAND.textSec, fontSize: 13 }}>💬 No comments yet</div>}
              {comments.map(c => (
                <div key={c._id} style={{ display: "flex", gap: 12, marginBottom: 16 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: BRAND.teal, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>
                    {c.authorName.split(" ").map(n => n[0]).join("")}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: BRAND.textPri }}>{c.authorName}</span>
                      {c.type === "internal" && <span className="qd-badge" style={{ background: "rgba(255,181,71,0.15)", color: BRAND.amber, fontSize: 10 }}>Internal</span>}
                      <span style={{ fontSize: 11, color: BRAND.textSec }}>{timeAgo(c.createdAt)}</span>
                    </div>
                    <div style={{ background: "rgba(163,174,208,0.06)", borderRadius: "0 10px 10px 10px", padding: "10px 14px", fontSize: 13, color: BRAND.textPri, lineHeight: 1.6 }}>{c.content}</div>
                  </div>
                </div>
              ))}

              {/* Add comment */}
              <div style={{ borderTop: "1px solid rgba(163,174,208,0.15)", paddingTop: 16 }}>
                {isAdmin && (
                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    {["public", "internal"].map(t => (
                      <button key={t} onClick={() => setCommentType(t)} style={{ padding: "5px 12px", borderRadius: 6, fontSize: 12, fontWeight: 600, background: commentType === t ? BRAND.teal : "rgba(163,174,208,0.1)", color: commentType === t ? "white" : BRAND.textSec, border: "none", cursor: "pointer" }}>
                        {t === "public" ? "💬 Public" : "🔒 Internal"}
                      </button>
                    ))}
                    <button onClick={generateAiResponse} className="qd-btn qd-btn-secondary" style={{ marginLeft: "auto", padding: "5px 12px", fontSize: 12 }} disabled={aiLoading}>
                      {aiLoading ? <span className="spinner" style={{ borderTopColor: BRAND.teal }} /> : "🤖 AI Generate"}
                    </button>
                  </div>
                )}
                {aiResponse && (
                  <div onClick={() => { if (!aiResponse.startsWith("Live AI unavailable")) setComment(aiResponse); }} style={{ marginBottom: 10, background: "rgba(0,198,174,0.06)", border: "1px solid rgba(0,198,174,0.2)", borderRadius: 8, padding: 12, fontSize: 13, color: BRAND.textPri, cursor: aiResponse.startsWith("Live AI unavailable") ? "default" : "pointer" }}>
                    <div style={{ fontSize: 11, color: BRAND.teal, marginBottom: 4, fontWeight: 600 }}>{aiResponse.startsWith("Live AI unavailable") ? "⚙ Live AI setup needed" : "🤖 Click to use"}</div>
                    {aiResponse}
                  </div>
                )}
                <textarea value={comment} onChange={e => setComment(e.target.value)} placeholder="Write a comment..." style={{ width: "100%", padding: "12px 14px", borderRadius: 10, border: "1.5px solid rgba(163,174,208,0.25)", resize: "vertical", minHeight: 80, fontSize: 13, fontFamily: "Inter", color: BRAND.textPri, background: "#F4F7FE", outline: "none", marginBottom: 8 }} />
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="qd-btn qd-btn-primary" disabled={!comment.trim()} onClick={addComment} style={{ padding: "8px 18px", fontSize: 13 }}>Send →</button>
                </div>
              </div>
            </div>
          )}

          {/* TIMELINE */}
          {activeTab === "timeline" && (
            <div className="fade-in" style={{ position: "relative", paddingLeft: 28 }}>
              <div style={{ position: "absolute", left: 8, top: 0, bottom: 0, width: 2, background: "rgba(163,174,208,0.2)" }} />
              {[
                { time: localTicket.createdAt, label: "Ticket Submitted", desc: `Priority: ${localTicket.priority} · AI Confidence: ${Math.round((localTicket.aiConfidence || 0.7) * 100)}%`, icon: "📝", color: BRAND.purple },
                ...history.map(h => ({ time: h.createdAt, label: `${h.from || "New"} → ${h.to}`, desc: h.note, icon: "🔄", color: BRAND.teal })),
              ].map((e, i) => (
                <div key={i} style={{ display: "flex", gap: 14, marginBottom: 20 }}>
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: e.color, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 9, flexShrink: 0, marginLeft: -9, marginTop: 2, zIndex: 1, position: "relative", border: "2px solid white" }}>{e.icon}</div>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: BRAND.textPri }}>{e.label}</div>
                    <div style={{ fontSize: 12, color: BRAND.textSec, marginTop: 2 }}>{e.desc}</div>
                    <div style={{ fontSize: 11, color: BRAND.slateDark, marginTop: 3, fontFamily: "JetBrains Mono, monospace" }}>{fmtTime(e.time)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── USER DASHBOARD ─────────────────────────────────────────
function UserDashboard({ user }) {
  const db        = getDB();
  const myTickets = db.tickets.filter(t => t.submittedBy === user._id);
  const open      = myTickets.filter(t => !["Resolved", "Closed"].includes(t.status));
  const resolved  = myTickets.filter(t => ["Resolved", "Closed"].includes(t.status));
  const [selected, setSelected] = useState(null);

  return (
    <div className="fade-in">
      {selected && <TicketModal ticket={selected} onClose={() => setSelected(null)} isAdmin={false} currentUser={user} />}

      {/* Welcome banner */}
      <div style={{ background: `linear-gradient(135deg, ${BRAND.navy}, ${BRAND.navyLight})`, borderRadius: 16, padding: 28, marginBottom: 24, position: "relative", overflow: "hidden" }}>
        <div style={{ position: "absolute", right: 20, top: -20, width: 120, height: 120, borderRadius: "50%", background: "rgba(0,198,174,0.1)" }} />
        <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 13, marginBottom: 4 }}>
          Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"},
        </p>
        <h2 style={{ color: "white", fontSize: 24, fontWeight: 720, letterSpacing: "-.03em", marginBottom: 8 }}>{user.name}</h2>
        <p style={{ color: "rgba(255,255,255,0.55)", fontSize: 13 }}>
          You have <strong style={{ color: BRAND.teal }}>{open.length} open ticket{open.length !== 1 ? "s" : ""}</strong> awaiting resolution.
        </p>
      </div>

      {/* Stats */}
      <div style={{ display: "flex", gap: 16, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard label="Total tickets" value={myTickets.length} icon="▤" color={BRAND.purple} />
        <StatCard label="Open"          value={open.length}      icon="↗" color={BRAND.amber} />
        <StatCard label="Resolved"      value={resolved.length}  icon="✓" color={BRAND.green} />
        <StatCard label="Critical"      value={myTickets.filter(t => t.priority === "Critical").length} icon="!" color={BRAND.redAlert} />
      </div>

      {/* Recent tickets */}
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(163,174,208,0.15)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: BRAND.textPri }}>My Recent Tickets</h3>
          <span style={{ fontSize: 12, color: BRAND.textSec }}>{myTickets.length} total</span>
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "rgba(163,174,208,0.05)", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              {["Ticket reference", "Title", "Priority", "Status", "Submitted"].map(h => (
                <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 11, fontWeight: 600, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: 0.5 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {myTickets.slice(0, 5).map(t => <TicketRow key={t._id} ticket={t} onClick={() => setSelected(t)} />)}
          </tbody>
        </table>
        {myTickets.length === 0 && (
          <div style={{ padding: 40, textAlign: "center", color: BRAND.textSec }}>
            <div style={{ fontSize: 36, marginBottom: 8 }}>🎫</div>
            <p style={{ fontWeight: 600 }}>No tickets yet</p>
            <p style={{ fontSize: 13 }}>Submit your first ticket to get started.</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ── NEW TICKET FORM (USER ONLY - NO AI UI) ─────────────────
function NewTicketForm({ user }) {
  const [form, setForm]   = useState({ title: "", description: "", department: "IT", subcategory: "", location: "", assetName: "", assetId: "", impactLevel: "Medium", contactMethod: "Email", isEmergency: false });
  const [submitted, setSubmitted] = useState(null);
  const [loading, setLoading]     = useState(false);
  const [attachments, setAttachments] = useState([]);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [selfHelpSaving, setSelfHelpSaving] = useState(false);
  const [selfHelpMessage, setSelfHelpMessage] = useState("");
  const f = (k, v) => setForm(p => ({ ...p, [k]: v }));

  const subcats = {
    IT: ["Hardware", "Software", "Network", "Security", "Access", "Email", "Other"],
    HR: ["Payroll", "Leave", "Policy", "Onboarding", "Other"],
    Finance: ["Payments", "Invoicing", "Budget", "Expenses", "Other"],
    Procurement: ["Purchase Order", "Vendor", "Contract", "Other"],
    Operations: ["Process", "Equipment", "Logistics", "Other"],
    Facilities: ["Maintenance", "Cleaning", "Access Card", "Meeting Room", "Other"],
  };

  const handleSubmit = async () => {
    setLoading(true);
    setAiAnalyzing(true);
    setSubmitError("");
    try {
      const result = await createTicket({ ...form, attachments }, user._id);
      setSubmitted(result.ticket);
    } catch (error) {
      setSubmitError(error.message || "The ticket could not be submitted.");
    } finally {
      setLoading(false);
      setAiAnalyzing(false);
    }
  };

  const inp = { width: "100%", minHeight: 42, padding: "10px 13px", borderRadius: 10, background: "#FBFCFA", border: "1px solid #D9DEDA", color: BRAND.textPri, fontSize: 14, fontFamily: "inherit", outline: "none" };

  const recordSubmittedSelfHelp = async helpful => {
    setSelfHelpSaving(true);
    try {
      const response = await submitSelfHelpFeedbackAPI(submitted._id, helpful);
      setSubmitted(response.ticket);
      const local = getDB();
      local.tickets = local.tickets.map(item => item._id === response.ticket._id ? response.ticket : item);
      saveDB(local);
      setSelfHelpMessage(helpful ? "Great — the ticket has been resolved automatically." : "Support will continue reviewing your ticket and reply when an agent attends it.");
    } catch (error) {
      setSelfHelpMessage(error.message);
    } finally {
      setSelfHelpSaving(false);
    }
  };

  if (submitted) {
    const pr = PRIORITY_META[submitted.priority] || PRIORITY_META["Medium"];
    return (
      <div className="fade-in" style={{ maxWidth: 560, margin: "0 auto", textAlign: "center", padding: 40 }}>
        <div style={{ fontSize: 56, marginBottom: 16 }}>✅</div>
        <h2 style={{ fontSize: 22, fontWeight: 720, color: BRAND.textPri, letterSpacing: "-.03em", marginBottom: 8 }}>Ticket submitted</h2>
        <p style={{ color: BRAND.textSec, marginBottom: 24 }}>Your request has been received and analyzed by our AI engine.</p>
        <div className="qd-card" style={{ padding: 24, marginBottom: 16, textAlign: "left" }}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
            <span style={{ fontFamily: "JetBrains Mono, monospace", fontWeight: 700, color: BRAND.teal, fontSize: 18 }}>{formatTicketReference(submitted)}</span>
            <span className="qd-badge" style={{ background: pr.bg, color: pr.color }}>{pr.icon} {submitted.priority}</span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 600, color: BRAND.textPri, marginBottom: 10 }}>{submitted.title}</div>
          <div style={{ fontSize: 12, color: BRAND.textSec, lineHeight: 1.8 }}>
            <div>AI Analyzed: <strong style={{ color: BRAND.teal }}>Yes</strong> ({Math.round((submitted.aiConfidence || 0.7) * 100)}% confident)</div>
            <div>Est. Resolution: <strong>{submitted.estimatedResolution}</strong></div>
            <div>SLA Deadline: <strong>{fmtTime(submitted.slaDeadline)}</strong></div>
          </div>
        </div>
        {submitted.selfHelpGuidance && <div className="qd-card qd-self-help-panel" style={{ padding: 20, marginBottom: 16, textAlign: "left", background: "linear-gradient(135deg, #EEF8F5, #F3F5FB)", border: "1px solid #CAE3DC" }}><div style={{ fontSize: 11, color: BRAND.teal, textTransform: "uppercase", letterSpacing: ".06em", fontWeight: 750, marginBottom: 8 }}>Try these AI-guided steps while an agent reviews the ticket</div><div style={{ whiteSpace: "pre-wrap", color: BRAND.textPri, fontSize: 12, lineHeight: 1.7 }}>{readableAiText(submitted.selfHelpGuidance)}</div>{!submitted.selfHelpFeedback && <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}><button className="qd-btn qd-btn-primary" disabled={selfHelpSaving} onClick={() => recordSubmittedSelfHelp(true)}>This fixed it</button><button className="qd-btn qd-btn-ghost" disabled={selfHelpSaving} onClick={() => recordSubmittedSelfHelp(false)}>I still need help</button></div>}{selfHelpMessage && <div style={{ marginTop: 12, fontSize: 12, fontWeight: 650, color: submitted.selfHelpFeedback === "helpful" ? BRAND.green : BRAND.textSec }}>{selfHelpMessage}</div>}</div>}
        <button className="qd-btn qd-btn-primary" onClick={() => { setSubmitted(null); setAttachments([]); setSelfHelpMessage(""); setForm({ title: "", description: "", department: "IT", subcategory: "", location: "", assetName: "", assetId: "", impactLevel: "Medium", contactMethod: "Email", isEmergency: false }); }}>
          Submit Another Ticket
        </button>
      </div>
    );
  }

  return (
    <div className="fade-in" style={{ maxWidth: 700, margin: "0 auto" }}>
      <div className="qd-card" style={{ padding: 28 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, color: BRAND.textPri, marginBottom: 20 }}>Submit a New Ticket</h3>
        
        <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <div style={{ gridColumn: "1/-1" }}>
            <label className="qd-label">Ticket Title *</label>
            <input style={inp} value={form.title} onChange={e => f("title", e.target.value)} placeholder="Brief description of your issue" />
          </div>
          <div>
            <label className="qd-label">Department / Category *</label>
            <select style={inp} value={form.department} onChange={e => { f("department", e.target.value); f("subcategory", ""); }}>
              {Object.keys(subcats).map(d => <option key={d}>{d}</option>)}
            </select>
          </div>
          <div>
            <label className="qd-label">Subcategory</label>
            <select style={inp} value={form.subcategory} onChange={e => f("subcategory", e.target.value)}>
              <option value="">Select...</option>
              {(subcats[form.department] || []).map(s => <option key={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="qd-label">Location</label>
            <input style={inp} value={form.location} onChange={e => f("location", e.target.value)} placeholder="HQ Floor 2 / Remote" />
          </div>
          <div>
            <label className="qd-label">Impact Level</label>
            <select style={inp} value={form.impactLevel} onChange={e => f("impactLevel", e.target.value)}>
              {["Low", "Medium", "High", "Critical"].map(l => <option key={l}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="qd-label">Device / Asset Name</label>
            <input style={inp} value={form.assetName} onChange={e => f("assetName", e.target.value)} placeholder="Dell Latitude 5520" />
          </div>
          <div>
            <label className="qd-label">Asset ID</label>
            <input style={inp} value={form.assetId} onChange={e => f("assetId", e.target.value)} placeholder="ASSET-1042" />
          </div>
          <div>
            <label className="qd-label">Preferred Contact Method</label>
            <select style={inp} value={form.contactMethod} onChange={e => f("contactMethod", e.target.value)}>
              {["Email", "Phone", "Microsoft Teams", "WhatsApp"].map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <label className="qd-label">Issue Description *</label>
          <textarea style={{ ...inp, height: 120, resize: "vertical", lineHeight: 1.6 }} value={form.description} onChange={e => f("description", e.target.value)} placeholder="Describe your issue in detail..." />
        </div>

        {/* Attachments */}
<div style={{ marginBottom: 20 }}>
  <label className="qd-label">Attachments</label>
  <div style={{ border: "2px dashed rgba(163,174,208,0.35)", borderRadius: 10, padding: 24, textAlign: "center", background: "rgba(163,174,208,0.04)" }}>
    <input 
      type="file" 
      multiple 
      id="file-inp"
      style={{ display: "none" }} 
      onChange={async e => {
        const files = Array.from(e.target.files || []);
        try {
          const prepared = await Promise.all(files.map(readTicketAttachment));
          setAttachments(previous => [...previous, ...prepared].slice(0, 5));
          setSubmitError("");
        } catch (error) {
          setSubmitError(error.message);
        } finally {
          e.target.value = "";
        }
      }} 
    />
    <label htmlFor="file-inp" style={{ cursor: "pointer", display: "block" }}>
      <div style={{ fontSize: 28, marginBottom: 6 }}>📎</div>
      <div style={{ fontSize: 13, color: BRAND.textSec }}>Drop files or <span style={{ color: BRAND.teal }}>click to browse</span></div>
      <div style={{ fontSize: 11, color: BRAND.slateDark, marginTop: 4 }}>PDF, PNG, JPG, DOC, DOCX or TXT — max 5 files, 5 MB each</div>
    </label>
  </div>
  {attachments.length > 0 && (
    <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 8 }}>
      {attachments.map((a, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, background: "rgba(0,198,174,0.08)", border: "1px solid rgba(0,198,174,0.2)", borderRadius: 6, padding: "4px 10px", fontSize: 12, color: BRAND.teal }}>
          📎 {a.name || a}
          <button onClick={() => setAttachments(p => p.filter((_, j) => j !== i))} style={{ background: "none", color: BRAND.redAlert, fontSize: 12, border: "none", cursor: "pointer" }}>✕</button>
        </div>
      ))}
    </div>
  )}
</div>

        {/* Emergency checkbox */}
        <div onClick={() => f("isEmergency", !form.isEmergency)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", background: "rgba(255,91,91,0.06)", border: "1px solid rgba(255,91,91,0.2)", borderRadius: 10, cursor: "pointer", marginBottom: 20 }}>
          <div style={{ width: 20, height: 20, borderRadius: 5, background: form.isEmergency ? BRAND.redAlert : "transparent", border: `2px solid ${BRAND.redAlert}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            {form.isEmergency && <span style={{ color: "white", fontSize: 12 }}>✓</span>}
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: BRAND.redAlert }}>🚨 Mark as Emergency</div>
            <div style={{ fontSize: 11, color: BRAND.textSec }}>Escalates to IT Manager immediately</div>
          </div>
        </div>

        <button className="qd-btn qd-btn-primary" disabled={!form.title || !form.description || loading} onClick={handleSubmit} style={{ width: "100%", justifyContent: "center", padding: "13px" }}>
          {loading ? (
            <>
              <span className="spinner" />
              {aiAnalyzing ? "AI Analyzing..." : "Submitting..."}
            </>
          ) : (
            "Submit ticket"
          )}
        </button>
        {submitError && <div style={{ marginTop: 12, color: BRAND.redAlert, fontSize: 12, textAlign: "center" }}>{submitError}</div>}
      </div>
    </div>
  );
}

// ── MY TICKETS ─────────────────────────────────────────────
function MyTickets({ user }) {
  const [search, setSearch]   = useState("");
  const [filter, setFilter]   = useState("All");
  const [selected, setSelected] = useState(null);
  const db      = getDB();
  const tickets = db.tickets.filter(t => t.submittedBy === user._id);
  const filtered = tickets.filter(t => {
    const ms = !search || t.title.toLowerCase().includes(search.toLowerCase()) || t._id.toLowerCase().includes(search.toLowerCase());
    const mf = filter === "All" || t.status === filter;
    return ms && mf;
  });
  return (
    <div className="fade-in">
      {selected && <TicketModal ticket={selected} onClose={() => setSelected(null)} isAdmin={false} currentUser={user} />}
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        <input className="qd-input" placeholder="Search tickets" value={search} onChange={e => setSearch(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {["All", "New", "In Progress", "Resolved", "Closed"].map(s => (
            <button key={s} onClick={() => setFilter(s)} style={{ padding: "8px 14px", borderRadius: 8, fontSize: 12, fontWeight: 600, background: filter === s ? BRAND.teal : "white", color: filter === s ? "white" : BRAND.textSec, border: `1.5px solid ${filter === s ? BRAND.teal : "rgba(163,174,208,0.25)"}`, cursor: "pointer" }}>{s}</button>
          ))}
        </div>
      </div>
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "rgba(163,174,208,0.05)", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              {["Ticket reference", "Title", "Priority", "Status", "Submitted"].map(h => (
                <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 11, fontWeight: 600, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: 0.5 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map(t => <TicketRow key={t._id} ticket={t} onClick={() => setSelected(t)} />)}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div style={{ padding: 40, textAlign: "center", color: BRAND.textSec }}>
            <div style={{ fontSize: 36, marginBottom: 8 }}>🔍</div>
            <p style={{ fontWeight: 600 }}>No tickets found</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ── ADMIN DASHBOARD ────────────────────────────────────────
function AdminDashboard({ user }) {
  const db        = getDB();
  const all       = db.tickets;
  const open      = all.filter(t => !["Resolved", "Closed"].includes(t.status));
  const closed    = all.filter(t => ["Resolved", "Closed"].includes(t.status));
  const slaViol   = all.filter(t => new Date(t.slaDeadline) < new Date() && !["Resolved", "Closed"].includes(t.status));
  const emergency = all.filter(t => t.isEmergency && !["Resolved", "Closed"].includes(t.status));
  const [selected, setSelected] = useState(null);
  const total = all.length || 1;

  return (
    <div className="fade-in">
      {selected && <TicketModal ticket={selected} onClose={() => setSelected(null)} isAdmin={true} currentUser={user} />}

      {/* Emergency banner */}
      {emergency.length > 0 && (
        <div style={{ background: "rgba(255,91,91,0.08)", border: "1px solid rgba(255,91,91,0.25)", borderRadius: 12, padding: "14px 20px", marginBottom: 20, display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 20 }}>🚨</span>
          <div>
            <div style={{ fontWeight: 700, color: BRAND.redAlert, fontSize: 14 }}>{emergency.length} Emergency Ticket{emergency.length > 1 ? "s" : ""} — Critical Priority</div>
            <div style={{ fontSize: 12, color: BRAND.textSec }}>AI-detected critical issues. Immediate action required.</div>
          </div>
        </div>
      )}

      {/* Stats */}
      <div style={{ display: "flex", gap: 16, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard label="Total tickets"  value={all.length}       icon="▤" color={BRAND.purple} />
        <StatCard label="Open"           value={open.length}      icon="↗" color={BRAND.amber} />
        <StatCard label="Resolved"       value={closed.length}    icon="✓" color={BRAND.green} />
        <StatCard label="Critical"       value={all.filter(t => t.priority === "Critical").length} icon="!" color={BRAND.redAlert} />
        <StatCard label="SLA violations" value={slaViol.length}   icon="⌁" color={BRAND.amber} />
      </div>

      {/* Charts row */}
      <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 24 }}>
        {/* Priority distribution */}
        <div className="qd-card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri, marginBottom: 16 }}>AI-Predicted Priority Distribution</h3>
          {["Critical", "High", "Medium", "Low"].map(p => {
            const count = all.filter(t => t.priority === p).length;
            return (
              <div key={p} style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: BRAND.textPri }}>{PRIORITY_META[p].icon} {p}</span>
                  <span style={{ fontSize: 12, color: BRAND.textSec }}>{count} ({Math.round(count / total * 100)}%)</span>
                </div>
                <div style={{ height: 8, background: "rgba(163,174,208,0.15)", borderRadius: 3 }}>
                  <div style={{ height: "100%", width: `${(count / total) * 100}%`, background: PRIORITY_META[p].color, borderRadius: 3, transition: "width 1s ease" }} />
                </div>
              </div>
            );
          })}
        </div>

        {/* AI Confidence average */}
        <div className="qd-card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri, marginBottom: 16 }}>AI analysis quality</h3>
          {[
            ["Avg Confidence", `${Math.round(all.reduce((a, t) => a + (t.aiConfidence || 0.7), 0) / total * 100)}%`, BRAND.teal],
            ["AI-Analyzed Tickets", all.length, BRAND.green],
            ["Critical (Auto-Detected)", all.filter(t => t.priority === "Critical").length, BRAND.redAlert],
            ["Emergency Escalations", emergency.length, BRAND.amber],
          ].map(([l, v, c]) => (
            <div key={l} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              <span style={{ fontSize: 12, color: BRAND.textSec }}>{l}</span>
              <span style={{ fontSize: 15, fontWeight: 800, color: c }}>{v}</span>
            </div>
          ))}
        </div>
      </div>

      {/* All tickets table */}
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(163,174,208,0.15)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: BRAND.textPri }}>All Tickets (AI-Analyzed)</h3>
          <span style={{ fontSize: 11, color: BRAND.textSec }}>{all.length} total</span>
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "rgba(163,174,208,0.05)", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              {["Ticket reference", "Title", "Priority", "Status", "Submitted"].map(h => (
                <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 11, fontWeight: 600, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: 0.5 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {all.map(t => <TicketRow key={t._id} ticket={t} onClick={() => setSelected(t)} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── ALL TICKETS (admin) ────────────────────────────────────
function AllTickets({ user }) {
  const [search, setSearch]           = useState("");
  const [filterStatus, setFilterStatus] = useState("All");
  const [filterPriority, setFilterPriority] = useState("All");
  const [selected, setSelected]       = useState(null);
  const db       = getDB();
  const filtered = db.tickets.filter(t => {
    const ms  = !search || t.title.toLowerCase().includes(search.toLowerCase()) || t._id.toLowerCase().includes(search.toLowerCase());
    const mst = filterStatus   === "All" || t.status   === filterStatus;
    const mp  = filterPriority === "All" || t.priority === filterPriority;
    return ms && mst && mp;
  });
  return (
    <div className="fade-in">
      {selected && <TicketModal ticket={selected} onClose={() => setSelected(null)} isAdmin={true} currentUser={user} />}
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        <input className="qd-input" placeholder="Search tickets" value={search} onChange={e => setSearch(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
        <select className="qd-input" style={{ width: "auto" }} value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
          <option value="All">All Status</option>
          {Object.keys(STATUS_META).map(s => <option key={s}>{s}</option>)}
        </select>
        <select className="qd-input" style={{ width: "auto" }} value={filterPriority} onChange={e => setFilterPriority(e.target.value)}>
          <option value="All">All Priority</option>
          {Object.keys(PRIORITY_META).map(p => <option key={p}>{p}</option>)}
        </select>
      </div>
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "12px 16px", borderBottom: "1px solid rgba(163,174,208,0.1)", display: "flex", justifyContent: "space-between" }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: BRAND.textPri }}>{filtered.length} tickets</span>
          <button className="qd-btn qd-btn-ghost" style={{ padding: "5px 12px", fontSize: 12 }} onClick={() => exportTicketsCsv(filtered)}>Export CSV</button>
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "rgba(163,174,208,0.05)", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              {["Ticket reference", "Title", "Priority", "Status", "Submitted"].map(h => (
                <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 11, fontWeight: 600, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: 0.5 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>{filtered.map(t => <TicketRow key={t._id} ticket={t} onClick={() => setSelected(t)} />)}</tbody>
        </table>
        {filtered.length === 0 && <div style={{ padding: 40, textAlign: "center", color: BRAND.textSec }}>No tickets found.</div>}
      </div>
    </div>
  );
}

// ── NOTIFICATIONS ──────────────────────────────────────────
function Notifications({ userId }) {
  const [, setNotificationVersion] = useState(0);
  const notifs = getDB().notifications.filter(n => n.userId === userId);
  const markAll = async () => {
    await markNotificationsRead(userId);
    setNotificationVersion(value => value + 1);
  };
  const icons = { info: "i", update: "↗", critical: "!", success: "✓" };
  const bgs   = { info: "#F1F7F5", update: "#F1F5F7", critical: "#FAF1F1", success: "#F0F6F3" };
  return (
    <div className="fade-in">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
        <span style={{ fontSize: 13, color: BRAND.textSec }}>{notifs.filter(n => !n.read).length} unread</span>
        <button className="qd-btn qd-btn-ghost" style={{ padding: "6px 14px", fontSize: 12 }} onClick={markAll}>Mark all read</button>
      </div>
      {notifs.length === 0 && <div style={{ textAlign: "center", padding: 60, color: BRAND.textSec }}><div style={{ width: 44, height: 44, borderRadius: 14, background: "#EAF4F1", color: BRAND.teal, display: "grid", placeItems: "center", margin: "0 auto 10px", fontSize: 18 }}>○</div><p>No notifications yet</p></div>}
      {notifs.map(n => (
        <div key={n._id} className={`qd-card qd-notification-card qd-notification-${n.type || "info"}`} style={{ padding: 16, marginBottom: 10, background: n.read ? "white" : (bgs[n.type] || bgs.info) }}>
          <div style={{ display: "flex", gap: 12 }}>
            <span className="qd-notification-icon" style={{ width: 28, height: 28, borderRadius: 9, display: "grid", placeItems: "center", background: "white", border: "1px solid #E0E5E1", color: BRAND.teal, fontSize: 12, fontWeight: 750, flexShrink: 0 }}>{icons[n.type] || "i"}</span>
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <div style={{ fontSize: 13, fontWeight: n.read ? 500 : 700, color: BRAND.textPri }}>{n.title}</div>
                <span style={{ fontSize: 11, color: BRAND.textSec }}>{timeAgo(n.createdAt)}</span>
              </div>
              <p style={{ fontSize: 12, color: BRAND.textSec, marginTop: 3, lineHeight: 1.5 }}>{n.message}</p>
            </div>
            {!n.read && <div style={{ width: 8, height: 8, borderRadius: "50%", background: BRAND.teal, flexShrink: 0, marginTop: 4 }} />}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── PERSONAL IT NOTES ──────────────────────────────────────
function PersonalSupportNotes() {
  const [notes, setNotes] = useState([]);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ title: "", content: "" });
  const [error, setError] = useState("");
  useEffect(() => {
    getSupportNotesAPI().then(data => setNotes(data.notes || [])).catch(err => setError(err.message));
  }, []);
  const startNew = () => { setEditing("new"); setForm({ title: "", content: "" }); setError(""); };
  const startEdit = note => { setEditing(note._id); setForm({ title: note.title, content: note.content }); setError(""); };
  const save = async () => {
    try {
      const response = editing === "new" ? await createSupportNoteAPI(form) : await updateSupportNoteAPI(editing, form);
      setNotes(current => editing === "new" ? [response.note, ...current] : current.map(note => note._id === editing ? response.note : note));
      setEditing(null);
    } catch (err) { setError(err.message); }
  };
  const remove = async note => {
    if (!window.confirm(`Delete “${note.title}”?`)) return;
    try { await deleteSupportNoteAPI(note._id); setNotes(current => current.filter(item => item._id !== note._id)); }
    catch (err) { setError(err.message); }
  };
  return (
    <div className="fade-in">
      <div className="qd-card qd-notes-hero" style={{ padding: 24, marginBottom: 18, background: "linear-gradient(135deg, #EEF8F5, #F3F5FB)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div><h2 style={{ fontSize: 18, color: BRAND.textPri }}>My IT support notes</h2><p style={{ fontSize: 12, color: BRAND.textSec, marginTop: 5 }}>Private notes for device details, troubleshooting reminders and questions for support. Only your account can access them.</p></div>
          <button className="qd-btn qd-btn-primary" onClick={startNew}>+ New note</button>
        </div>
      </div>
      {editing && <div className="qd-card" style={{ padding: 20, marginBottom: 16 }}><label className="qd-label">Note title</label><input className="qd-input" value={form.title} onChange={e => setForm(current => ({ ...current, title: e.target.value }))} placeholder="e.g. My laptop details" /><div style={{ marginTop: 12 }}><label className="qd-label">Private note</label><textarea className="qd-input" rows={8} value={form.content} onChange={e => setForm(current => ({ ...current, content: e.target.value }))} placeholder="Write a safe reminder. Never store passwords or one-time codes." /></div><div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button className="qd-btn qd-btn-ghost" onClick={() => setEditing(null)}>Cancel</button><button className="qd-btn qd-btn-primary" disabled={form.title.trim().length < 2 || !form.content.trim()} onClick={save}>Save note</button></div></div>}
      {error && <div role="alert" style={{ color: BRAND.redAlert, fontSize: 12, marginBottom: 12 }}>{error}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 14 }}>
        {notes.map(note => <article key={note._id} className="qd-card" style={{ padding: 18 }}><h3 style={{ fontSize: 14, color: BRAND.textPri, marginBottom: 8 }}>{note.title}</h3><p style={{ whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.65, color: BRAND.textSec }}>{note.content}</p><div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14 }}><span style={{ fontSize: 10, color: BRAND.textSec }}>Updated {timeAgo(note.updatedAt)}</span><span style={{ display: "flex", gap: 6 }}><button className="qd-btn qd-btn-ghost" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => startEdit(note)}>Edit</button><button className="qd-btn qd-btn-danger" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => remove(note)}>Delete</button></span></div></article>)}
        {!notes.length && !editing && <div className="qd-card" style={{ gridColumn: "1 / -1", padding: 38, textAlign: "center", color: BRAND.textSec }}>No private notes yet. Create one for reusable IT support reminders.</div>}
      </div>
    </div>
  );
}

// ── ADMIN KNOWLEDGE BASE ───────────────────────────────────
function KnowledgeBase({ user }) {
  const [search, setSearch]     = useState("");
  const [aiQuery, setAiQuery]   = useState("");
  const [aiResult, setAiResult] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [articles, setArticles] = useState(() => getDB().knowledgeBase || []);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ title: "", category: "", content: "", tags: "" });
  const [saving, setSaving] = useState(false);
  const [managementError, setManagementError] = useState("");
  const filteredArticles = articles.filter(a => !search || a.title.toLowerCase().includes(search.toLowerCase()) || (a.tags || []).some(t => t.includes(search.toLowerCase())));
  const updateCache = nextArticles => {
    setArticles(nextArticles);
    const local = getDB();
    local.knowledgeBase = nextArticles;
    saveDB(local);
  };
  const startCreate = () => {
    setEditing("new");
    setForm({ title: "", category: "", content: "", tags: "" });
    setManagementError("");
  };
  const startEdit = article => {
    setEditing(article._id);
    setForm({ title: article.title, category: article.category, content: article.content, tags: (article.tags || []).join(", ") });
    setManagementError("");
  };
  const saveArticle = async () => {
    const payload = {
      title: form.title.trim(), category: form.category.trim(), content: form.content.trim(),
      tags: form.tags.split(",").map(tag => tag.trim()).filter(Boolean),
    };
    setSaving(true);
    setManagementError("");
    try {
      const response = editing === "new"
        ? await createKnowledgeArticleAPI(payload)
        : await updateKnowledgeArticleAPI(editing, payload);
      const next = editing === "new"
        ? [response.article, ...articles]
        : articles.map(article => article._id === editing ? response.article : article);
      updateCache(next);
      setEditing(null);
    } catch (error) {
      setManagementError(error.message);
    } finally {
      setSaving(false);
    }
  };

  const removeArticle = async article => {
    if (!window.confirm(`Delete “${article.title}”? This cannot be undone.`)) return;
    try {
      await deleteKnowledgeArticleAPI(article._id);
      updateCache(articles.filter(item => item._id !== article._id));
    } catch (error) {
      setManagementError(error.message);
    }
  };
  const askAi = async () => {
    setAiLoading(true);
    const resp = await requestAI("knowledge", aiQuery);
    setAiResult(resp || "No results found.");
    setAiLoading(false);
  };
  return (
    <div className="fade-in">
      <div style={{ background: `linear-gradient(135deg, ${BRAND.navy}, ${BRAND.navyLight})`, borderRadius: 16, padding: 28, marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
          <span style={{ width: 30, height: 30, borderRadius: 9, background: "rgba(255,255,255,.1)", color: "#A7D2CA", display: "grid", placeItems: "center", fontSize: 15 }}>✦</span>
          <h2 style={{ color: "white", fontSize: 18, fontWeight: 700 }}>AI self-help assistant</h2>
        </div>
        <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 13, marginBottom: 16 }}>Ask any IT question and get instant AI-powered answers</p>
        <div style={{ display: "flex", gap: 10 }}>
          <input value={aiQuery} onChange={e => setAiQuery(e.target.value)} onKeyDown={e => e.key === "Enter" && askAi()} placeholder="e.g. How do I reset my password?" style={{ flex: 1, padding: "12px 16px", borderRadius: 10, background: "rgba(255,255,255,0.08)", border: "1.5px solid rgba(255,255,255,0.15)", color: "white", fontSize: 13, fontFamily: "Inter", outline: "none" }} />
          <button className="qd-btn qd-btn-primary" onClick={askAi} disabled={!aiQuery.trim() || aiLoading} style={{ minWidth: 100, justifyContent: "center" }}>
            {aiLoading ? <span className="spinner" /> : "Ask AI →"}
          </button>
        </div>
        {aiResult && <div className="fade-in" style={{ marginTop: 16, background: "rgba(255,255,255,0.08)", borderRadius: 12, padding: 16, color: "rgba(255,255,255,0.85)", fontSize: 13, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{aiResult}</div>}
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 16, flexWrap: "wrap" }}>
        <input className="qd-input" placeholder="Search knowledge base" value={search} onChange={e => setSearch(e.target.value)} style={{ flex: "1 1 260px" }} />
        {user.role === "admin" && <button className="qd-btn qd-btn-primary" onClick={startCreate}>+ Add article</button>}
      </div>
      {user.role === "admin" && editing && (
        <div className="qd-card qd-knowledge-editor" style={{ padding: 20, marginBottom: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", marginBottom: 16 }}>
            <div>
              <h3 style={{ fontSize: 15, color: BRAND.textPri }}>{editing === "new" ? "Create knowledge article" : "Edit knowledge article"}</h3>
              <p style={{ fontSize: 11, color: BRAND.textSec, marginTop: 3 }}>Published articles are visible to all signed-in QuickDesk users.</p>
            </div>
            <button className="qd-btn qd-btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
          <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div><label className="qd-label">Title</label><input className="qd-input" value={form.title} onChange={e => setForm(current => ({ ...current, title: e.target.value }))} /></div>
            <div><label className="qd-label">Category</label><input className="qd-input" value={form.category} onChange={e => setForm(current => ({ ...current, category: e.target.value }))} placeholder="e.g. Network" /></div>
          </div>
          <div style={{ marginTop: 12 }}><label className="qd-label">Article content</label><textarea className="qd-input" rows={6} value={form.content} onChange={e => setForm(current => ({ ...current, content: e.target.value }))} /></div>
          <div style={{ marginTop: 12 }}><label className="qd-label">Tags (comma separated)</label><input className="qd-input" value={form.tags} onChange={e => setForm(current => ({ ...current, tags: e.target.value }))} placeholder="vpn, remote access, network" /></div>
          {managementError && <div role="alert" style={{ color: BRAND.redAlert, fontSize: 12, marginTop: 10 }}>{managementError}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}><button className="qd-btn qd-btn-primary" disabled={saving || form.title.trim().length < 4 || form.category.trim().length < 2 || form.content.trim().length < 20} onClick={saveArticle}>{saving ? "Saving…" : "Save article"}</button></div>
        </div>
      )}
      {managementError && !editing && <div role="alert" style={{ color: BRAND.redAlert, fontSize: 12, marginBottom: 12 }}>{managementError}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
        {filteredArticles.map(a => (
          <div key={a._id} className="qd-card qd-knowledge-card" style={{ padding: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: BRAND.teal, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 8 }}>{a.category}</div>
            <h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri, marginBottom: 8, lineHeight: 1.4 }}>{a.title}</h3>
            <p style={{ fontSize: 12, color: BRAND.textSec, lineHeight: 1.6, marginBottom: 12 }}>{a.content.length > 140 ? `${a.content.substring(0, 140)}…` : a.content}</p>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              {(a.tags || []).map(t => <span key={t} className="qd-badge qd-knowledge-tag" style={{ background: "rgba(0,198,174,0.08)", color: BRAND.teal, fontSize: 10 }}>{t}</span>)}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: BRAND.slateDark }}>
              <span>{a.views || 0} views · {a.helpfulCount || 0} helpful</span>
              {user.role === "admin" && <span style={{ display: "inline-flex", gap: 6 }}><button className="qd-btn qd-btn-ghost" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => startEdit(a)}>Edit</button><button className="qd-btn qd-btn-danger" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => removeArticle(a)}>Delete</button></span>}
            </div>
          </div>
        ))}
        {filteredArticles.length === 0 && <div className="qd-card" style={{ gridColumn: "1 / -1", padding: 30, textAlign: "center", color: BRAND.textSec }}>No knowledge articles match this search.</div>}
      </div>
    </div>
  );
}

// ── PROFILE ────────────────────────────────────────────────
function Profile({ user, setSession }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm]       = useState({ name: user.name, contact: user.contact, department: user.department, position: user.position });
  const [saved, setSaved]     = useState(false);
  const [changePw, setChangePw] = useState(false);
  const [pwForm, setPwForm]   = useState({ current: "", newPw: "", confirm: "" });
  const f = (k, v) => setForm(p => ({ ...p, [k]: v }));
  const save = async () => {
    try {
      const updated = await updateProfileData(user, form);
      setSession(updated);
      setEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (error) {
      alert(error.message);
    }
  };
  const savePw = async () => {
    if (pwForm.newPw !== pwForm.confirm) { alert("Passwords don't match"); return; }
    if (pwForm.newPw.length < 8) { alert("New password must be at least 8 characters"); return; }
    try {
      await changePasswordData(user, pwForm.current, pwForm.newPw);
      setPwForm({ current: "", newPw: "", confirm: "" });
      setChangePw(false);
      alert("Password updated!");
    } catch (error) {
      alert(error.message);
    }
  };
  const inp = { width: "100%", minHeight: 42, padding: "10px 13px", borderRadius: 10, background: editing ? "#FBFCFA" : "#F4F5F2", border: `1px solid ${editing ? "#9CC0B9" : "#E0E4E0"}`, color: BRAND.textPri, fontSize: 14, fontFamily: "inherit", outline: "none" };
  return (
    <div className="fade-in" style={{ maxWidth: 600 }}>
      {saved && <div style={{ background: "rgba(5,205,153,0.1)", border: "1px solid rgba(5,205,153,0.3)", borderRadius: 10, padding: "12px 16px", marginBottom: 16, color: BRAND.green, fontSize: 13, fontWeight: 600 }}>✅ Profile saved!</div>}
      <div className="qd-card" style={{ padding: 28, marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20, marginBottom: 24 }}>
          <div style={{ width: 72, height: 72, borderRadius: "50%", background: `linear-gradient(135deg, ${BRAND.teal}, ${BRAND.tealDark})`, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontWeight: 800, fontSize: 24 }}>{user.avatar}</div>
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 800, color: BRAND.textPri }}>{user.name}</h2>
            <div style={{ fontSize: 13, color: BRAND.textSec }}>{user.email}</div>
            <span className="qd-badge" style={{ background: user.role === "admin" ? "rgba(108,99,255,0.12)" : "rgba(0,198,174,0.12)", color: user.role === "admin" ? BRAND.purple : BRAND.teal, marginTop: 6 }}>
              {user.role === "admin" ? "Administrator" : "Requester"}
            </span>
          </div>
          <button className="qd-btn qd-btn-secondary" style={{ marginLeft: "auto" }} onClick={() => setEditing(e => !e)}>{editing ? "Cancel" : "Edit profile"}</button>
        </div>
        <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          {[["name", "Full Name"], ["contact", "Contact Number"], ["department", "Department"], ["position", "Position"]].map(([k, l]) => (
            <div key={k}>
              <label className="qd-label">{l}</label>
              <input style={inp} value={form[k]} onChange={e => f(k, e.target.value)} disabled={!editing} />
            </div>
          ))}
        </div>
        {editing && <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 20 }}><button className="qd-btn qd-btn-primary" onClick={save}>Save Changes</button></div>}
      </div>
      <div className="qd-card" style={{ padding: 24 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, color: BRAND.textPri }}>Change password</h3>
            <p style={{ fontSize: 12, color: BRAND.textSec, marginTop: 2 }}>Update your account password</p>
          </div>
          <button className="qd-btn qd-btn-ghost" style={{ fontSize: 13 }} onClick={() => setChangePw(p => !p)}>{changePw ? "Cancel" : "Change"}</button>
        </div>
        {changePw && (
          <div className="fade-in" style={{ marginTop: 16, display: "grid", gap: 12 }}>
            {[["current", "Current Password"], ["newPw", "New Password"], ["confirm", "Confirm New Password"]].map(([k, l]) => (
              <div key={k}>
                <label className="qd-label">{l}</label>
                <input type="password" style={inp} value={pwForm[k]} onChange={e => setPwForm(p => ({ ...p, [k]: e.target.value }))} />
              </div>
            ))}
            <button className="qd-btn qd-btn-primary" onClick={savePw}>Update Password</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── AI CENTER (SIMPLIFIED) ─────────────────────────────────
function AiCenter() {
  const [mode, setMode]     = useState("chatbot");
  const [input, setInput]   = useState("");
  const [output, setOutput] = useState(null);
  const [loading, setLoading] = useState(false);
  const [providerLabel, setProviderLabel] = useState("Checking service");

  useEffect(() => {
    let active = true;
    getServiceHealth()
      .then(health => {
        if (active) {
          const modelLabel = health.aiModel === "openai/gpt-oss-20b" ? "GPT-OSS 20B" : health.aiModel;
          const providerLabel = health.aiProvider === "openai" ? "OpenAI" : "Groq";
          setProviderLabel(
            health.ai === "configured"
              ? `${providerLabel} · ${modelLabel || "configured"}`
              : health.ai === "required-unconfigured"
                ? "Live AI setup required"
                : "Local fallback ready"
          );
        }
      })
      .catch(() => { if (active) setProviderLabel("Service connection required"); });
    return () => { active = false; };
  }, []);
  
  const run = async () => {
    setLoading(true); 
    setOutput(null);
    try {
      const resp = await requestAI(mode === "chatbot" ? "support" : "department", input);
      if (mode === "chatbot") {
        setOutput({ text: resp || "The provider returned an empty response." });
      } else {
        try {
          const clean = resp?.replace(/```json|```/g, "").trim() || "{}";
          setOutput(JSON.parse(clean));
        } catch (e) {
          setOutput({ text: resp || "The provider returned an invalid department response." });
        }
      }
    } catch (error) {
      setOutput({ text: `Live AI unavailable — ${error.message}` });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fade-in">
      <div className="qd-card qd-ai-hero" style={{ padding: "22px 24px", marginBottom: 20, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 18, background: "linear-gradient(145deg, #FFFFFF, #F4F8F6)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ width: 46, height: 46, borderRadius: 14, background: "#E7F1EE", color: BRAND.teal, display: "grid", placeItems: "center", fontSize: 21 }}>✦</span>
          <div>
            <h2 style={{ color: BRAND.textPri, fontSize: 19, fontWeight: 720, letterSpacing: "-.025em" }}>AI assistance workspace</h2>
            <p style={{ color: BRAND.textSec, fontSize: 12, marginTop: 4 }}>Live support guidance and routing through the configured server-side AI provider.</p>
          </div>
        </div>
        <div className="qd-ai-provider" style={{ display: "flex", alignItems: "center", gap: 7, padding: "6px 10px", borderRadius: 999, background: "#EEF5F2", border: "1px solid #D8E6E1", color: BRAND.tealDark, fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#5C9B7E" }} /> {providerLabel}
        </div>
      </div>

      <div className="qd-ai-tabs" style={{ display: "inline-flex", gap: 4, marginBottom: 18, padding: 4, borderRadius: 11, background: "#ECEFEB", border: "1px solid #E0E4E0" }}>
        {[
          { id: "chatbot", label: "Support guidance" },
          { id: "department", label: "Department routing" },
        ].map(t => (
          <button className={mode === t.id ? "qd-ai-tab is-active" : "qd-ai-tab"} key={t.id} onClick={() => { setMode(t.id); setOutput(null); setInput(""); }} style={{ padding: "8px 14px", borderRadius: 8, fontSize: 12, fontWeight: mode === t.id ? 670 : 560, background: mode === t.id ? "white" : "transparent", color: mode === t.id ? BRAND.textPri : BRAND.textSec, border: mode === t.id ? "1px solid #DCE1DE" : "1px solid transparent", boxShadow: mode === t.id ? "0 1px 3px rgba(23,34,53,.05)" : "none" }}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="qd-card" style={{ padding: 24, maxWidth: 980 }}>
        <label className="qd-label">{mode === "chatbot" ? "Ask AI Assistant" : "Ticket Description for Department Analysis"}</label>
        <textarea className="qd-input" value={input} onChange={e => setInput(e.target.value)} placeholder={mode === "chatbot" ? "Describe the issue or ask a support question" : "Paste a ticket description for routing analysis"} style={{ lineHeight: 1.6, resize: "vertical", minHeight: 126, marginBottom: 14 }} />
        <button className="qd-btn qd-btn-primary" onClick={run} disabled={!input.trim() || loading} style={{ minWidth: 160, justifyContent: "center" }}>
          {loading ? <><span className="spinner" /> Analysing</> : "Run analysis"}
        </button>

        {output && (
          <div className="fade-in ai-glow" style={{ marginTop: 20, borderRadius: 12, padding: 20, fontSize: 13, color: BRAND.textPri, lineHeight: 1.8 }}>
            {output.text && (
              <div style={{ whiteSpace: "pre-wrap" }}>{readableAiText(output.text)}</div>
            )}
            {output.department && (
              <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                {[
                  ["Recommended Department", output.department],
                  ["Confidence", `${Math.round((output.confidence || 0) * 100)}%`],
                  ["Subcategory", output.subcategory || "—"],
                  ["Reasoning", output.reasoning],
                ].map(([k, v], i) => (
                  <div className="qd-ai-result-card" key={i} style={{ background: "white", borderRadius: 10, padding: 13, border: "1px solid #E2E7E3" }}>
                    <div style={{ fontSize: 11, color: BRAND.textSec, fontWeight: 600, textTransform: "uppercase", marginBottom: 4 }}>{k}</div>
                    <div style={{ fontSize: 13, color: BRAND.textPri, fontWeight: 600 }}>{v}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── REPORTS ────────────────────────────────────────────────
function Reports() {
  const db = getDB();
  const today = new Date();
  const [period, setPeriod] = useState("monthly");
  const [serviceMetrics, setServiceMetrics] = useState({ timeline: [], averageAcknowledgementMinutes: null, averageResolutionMinutes: null, acknowledgedCount: 0, resolvedCount: 0 });
  const [customFrom, setCustomFrom] = useState(localDateValue(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [customTo, setCustomTo] = useState(localDateValue(today));
  const range = getReportRange(period, today, customFrom, customTo);
  const tickets = filterTicketsForReport(db.tickets, range);
  const total = tickets.length || 1;
  const closed = tickets.filter(ticket => ["Resolved", "Closed"].includes(ticket.status)).length;
  const breached = tickets.filter(ticket => new Date(ticket.slaDeadline) < today && !["Resolved", "Closed"].includes(ticket.status)).length;
  const emergencies = tickets.filter(ticket => ticket.isEmergency).length;
  const usersById = Object.fromEntries(db.users.map(user => [String(user._id), user.name]));
  const periodNames = { daily: "Today", weekly: "This week", monthly: "This month", yearly: "This year", custom: "Custom range" };
  const printableRange = `${range.start.toLocaleDateString("en-GB")} – ${range.end.toLocaleDateString("en-GB")}`;
  const rangeDays = Math.max(1, (range.end - range.start) / 86400000);
  const reportBucket = period === "daily" ? "hourly" : period === "yearly" ? "monthly" : period === "custom" && rangeDays > 120 ? "monthly" : period === "custom" && rangeDays > 35 ? "weekly" : "daily";
  const reportStartIso = range.start.toISOString();
  const reportEndIso = range.end.toISOString();

  useEffect(() => {
    let active = true;
    getReportMetricsAPI(new Date(reportStartIso), new Date(reportEndIso), reportBucket)
      .then(data => { if (active) setServiceMetrics(data); })
      .catch(() => { if (active) setServiceMetrics(current => ({ ...current, timeline: [] })); });
    return () => { active = false; };
  }, [reportStartIso, reportEndIso, reportBucket]);

  const chartMax = Math.max(1, ...serviceMetrics.timeline.flatMap(point => [point.created, point.resolved]));

  return (
    <div className="fade-in qd-report">
      <section className="qd-report-hero" style={{ position: "relative", overflow: "hidden", padding: "26px 28px", marginBottom: 18, borderRadius: 18, background: "linear-gradient(125deg, #172235 0%, #203B47 58%, #2F7D73 130%)", color: "white", boxShadow: "0 18px 45px rgba(23,34,53,.17)" }}>
        <div style={{ position: "absolute", width: 220, height: 220, borderRadius: "50%", right: -50, top: -100, background: "rgba(255,255,255,.07)", border: "1px solid rgba(255,255,255,.09)" }} />
        <div style={{ position: "relative", display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 24, flexWrap: "wrap" }}>
          <div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "5px 9px", borderRadius: 999, background: "rgba(230,241,238,.11)", border: "1px solid rgba(230,241,238,.15)", fontSize: 10, fontWeight: 720, letterSpacing: ".08em", textTransform: "uppercase", color: "#BFD9D3" }}><span>⌁</span> Operations intelligence</div>
            <h2 style={{ fontSize: 25, letterSpacing: "-.04em", marginTop: 14, fontWeight: 740 }}>Issue tracker report studio</h2>
            <p style={{ color: "rgba(238,245,243,.68)", fontSize: 12, marginTop: 7, maxWidth: 580, lineHeight: 1.6 }}>Generate assessment-ready evidence with period summaries, SLA health, distributions, and the complete ticket ledger.</p>
          </div>
          <div style={{ textAlign: "right" }}><div style={{ fontSize: 34, lineHeight: 1, fontWeight: 750, letterSpacing: "-.05em" }}>{tickets.length}</div><div style={{ fontSize: 10, color: "#BFD9D3", marginTop: 5, textTransform: "uppercase", letterSpacing: ".1em", fontWeight: 700 }}>issues in range</div></div>
        </div>
      </section>

      <section className="qd-card qd-no-print" style={{ padding: 18, marginBottom: 18 }}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: 16 }}>
          <div><label className="qd-label">Reporting period</label><div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {["daily", "weekly", "monthly", "yearly", "custom"].map(option => <button key={option} onClick={() => setPeriod(option)} className={`qd-btn ${period === option ? "qd-btn-primary" : "qd-btn-ghost"}`} style={{ minHeight: 35, padding: "7px 12px", fontSize: 11 }}>{periodNames[option]}</button>)}
          </div></div>
          {period === "custom" && <div style={{ display: "flex", gap: 9, flexWrap: "wrap" }}>
            <label style={{ fontSize: 10, color: BRAND.textSec, fontWeight: 650 }}>From<input className="qd-input" aria-label="Report start date" type="date" value={customFrom} max={customTo} onChange={event => setCustomFrom(event.target.value)} style={{ marginTop: 5, minHeight: 36, width: 150 }} /></label>
            <label style={{ fontSize: 10, color: BRAND.textSec, fontWeight: 650 }}>To<input className="qd-input" aria-label="Report end date" type="date" value={customTo} min={customFrom} onChange={event => setCustomTo(event.target.value)} style={{ marginTop: 5, minHeight: 36, width: 150 }} /></label>
          </div>}
          <div style={{ display: "flex", gap: 8 }}><button className="qd-btn qd-btn-secondary" style={{ fontSize: 12 }} onClick={() => window.print()}>Generate / save PDF</button><button className="qd-btn qd-btn-ghost" style={{ fontSize: 12 }} onClick={() => exportTicketsCsv(tickets)}>Export filtered CSV</button></div>
        </div>
        <div style={{ marginTop: 13, paddingTop: 12, borderTop: "1px solid #E8ECE9", display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 11, color: BRAND.textSec }}><span><strong style={{ color: BRAND.textPri }}>{periodNames[period]}:</strong> {printableRange}</span><span>In the print window, choose <strong style={{ color: BRAND.textPri }}>Save as PDF</strong>.</span></div>
      </section>

      <div className="qd-report-title" style={{ display: "none" }}><h1>QuickDesk Issue Tracker Report</h1><p>{periodNames[period]} · {printableRange} · Generated {today.toLocaleString("en-GB")}</p></div>

      <div className="qd-report-metrics" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginBottom: 18 }}>
        {[
          ["Total issues", tickets.length, "Created in selected range", BRAND.teal],
          ["Resolved", closed, `${Math.round(closed / total * 100)}% resolution rate`, BRAND.green],
          ["Avg. acknowledgement", formatReportDuration(serviceMetrics.averageAcknowledgementMinutes), `${serviceMetrics.acknowledgedCount} measured tickets`, "#47758E"],
          ["Avg. resolution", formatReportDuration(serviceMetrics.averageResolutionMinutes), `${serviceMetrics.resolvedCount} measured tickets`, BRAND.purple],
          ["SLA breached", breached, breached ? "Requires service review" : "No active breaches", breached ? BRAND.redAlert : BRAND.green],
          ["Emergency", emergencies, `${Math.round(emergencies / total * 100)}% of period volume`, BRAND.amber],
        ].map(([label, value, sub, color]) => <div key={label} className="qd-card" style={{ padding: "16px 17px", borderTop: `3px solid ${color}` }}><div style={{ fontSize: 10, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: ".07em", fontWeight: 700 }}>{label}</div><div style={{ fontSize: 25, color: BRAND.textPri, fontWeight: 740, letterSpacing: "-.04em", marginTop: 8 }}>{value}</div><div style={{ fontSize: 10, color: BRAND.textSec, marginTop: 4 }}>{sub}</div></div>)}
      </div>

      <section className="qd-card qd-volume-chart" style={{ padding: 20, marginBottom: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}><div><h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri }}>Issue volume and resolutions</h3><p style={{ color: BRAND.textSec, fontSize: 10, marginTop: 3 }}>Created versus resolved tickets across the selected period.</p></div><div style={{ display: "flex", gap: 12, fontSize: 10, color: BRAND.textSec }}><span><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: BRAND.teal, marginRight: 5 }} />Created</span><span><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: BRAND.green, marginRight: 5 }} />Resolved</span></div></div>
        {serviceMetrics.timeline.length ? <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 180, overflowX: "auto", padding: "8px 4px 0", borderBottom: "1px solid var(--qd-line)" }}>{serviceMetrics.timeline.map(point => <div key={point.label} style={{ minWidth: 42, flex: "1 0 42px", height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center" }}><div style={{ height: 138, width: "100%", display: "flex", alignItems: "flex-end", justifyContent: "center", gap: 4 }}><div title={`${point.created} created`} style={{ width: 12, minHeight: point.created ? 4 : 0, height: `${(point.created / chartMax) * 100}%`, borderRadius: "4px 4px 0 0", background: BRAND.teal }} /><div title={`${point.resolved} resolved`} style={{ width: 12, minHeight: point.resolved ? 4 : 0, height: `${(point.resolved / chartMax) * 100}%`, borderRadius: "4px 4px 0 0", background: BRAND.green }} /></div><div style={{ color: BRAND.textSec, fontSize: 8, marginTop: 7, whiteSpace: "nowrap" }}>{point.label}</div></div>)}</div> : <div style={{ padding: 36, textAlign: "center", color: BRAND.textSec, fontSize: 12 }}>No ticket timing data is available in this period.</div>}
      </section>

      <div className="qd-two-col qd-report-charts" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18, marginBottom: 18 }}>
        <div className="qd-card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri, marginBottom: 16 }}>Priority distribution</h3>
          {["Critical", "High", "Medium", "Low"].map(p => {
            const count = tickets.filter(t => t.priority === p).length;
            return (
              <div key={p} style={{ marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: BRAND.textPri }}>{PRIORITY_META[p].icon} {p}</span>
                  <span style={{ fontSize: 12, color: BRAND.textSec }}>{count} ({Math.round(count / total * 100)}%)</span>
                </div>
                <div style={{ height: 8, background: "rgba(163,174,208,0.15)", borderRadius: 4 }}>
                  <div style={{ height: "100%", width: `${(count / total) * 100}%`, background: PRIORITY_META[p].color, borderRadius: 4, transition: "width 1s ease" }} />
                </div>
              </div>
            );
          })}
        </div>
        <div className="qd-card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 14, fontWeight: 700, color: BRAND.textPri, marginBottom: 16 }}>Status and service health</h3>
          {["New", "Assigned", "In Progress", "Waiting for User", "Resolved", "Closed"].map(status => {
            const count = tickets.filter(ticket => ticket.status === status).length;
            const meta = STATUS_META[status] || STATUS_META.New;
            return <div key={status} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid rgba(163,174,208,0.1)" }}><span style={{ fontSize: 12, color: BRAND.textSec, display: "flex", alignItems: "center", gap: 7 }}><span style={{ width: 7, height: 7, borderRadius: "50%", background: meta.color }} />{status}</span><span style={{ fontSize: 14, fontWeight: 760, color: BRAND.textPri }}>{count}</span></div>;
          })}
        </div>
      </div>

      <section className="qd-card qd-report-ledger" style={{ overflow: "hidden" }}>
        <div style={{ padding: "17px 20px", borderBottom: "1px solid #E6EAE7", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}><div><h3 style={{ fontSize: 14, color: BRAND.textPri, fontWeight: 720 }}>Complete issue ledger</h3><p style={{ fontSize: 10, color: BRAND.textSec, marginTop: 3 }}>Every ticket in the selected range, including ownership and SLA evidence.</p></div><span className="qd-badge" style={{ background: "#EAF4F1", color: BRAND.tealDark }}>{tickets.length} records</span></div>
        <div style={{ overflowX: "auto" }}><table className="qd-report-table" style={{ width: "100%", borderCollapse: "collapse", minWidth: 1020 }}>
          <thead><tr style={{ background: "#F7F8F5" }}>{["ID / source", "Issue", "Requester", "Department", "Priority", "Status", "Created", "SLA / outcome"].map(label => <th key={label} style={{ textAlign: "left", padding: "10px 12px", fontSize: 9, textTransform: "uppercase", letterSpacing: ".05em", borderBottom: "1px solid #E5E9E6" }}>{label}</th>)}</tr></thead>
          <tbody>{tickets.map(ticket => {
            const slaBreached = new Date(ticket.slaDeadline) < today && !["Resolved", "Closed"].includes(ticket.status);
            return <tr key={ticket._id} style={{ borderBottom: "1px solid #EDF0ED" }}>
              <td style={{ padding: "11px 12px", fontSize: 10, fontWeight: 700, color: BRAND.teal, verticalAlign: "top", whiteSpace: "nowrap" }}>{formatTicketReference(ticket)}<div style={{ color: BRAND.textSec, fontSize: 9, marginTop: 3, fontWeight: 500 }}>{ticket.source === "email" ? "Email" : "Portal"}</div></td>
              <td style={{ padding: "11px 12px", verticalAlign: "top", maxWidth: 260 }}><div style={{ fontSize: 11, fontWeight: 680, color: BRAND.textPri }}>{ticket.title}</div><div style={{ fontSize: 9, color: BRAND.textSec, marginTop: 4, lineHeight: 1.45 }}>{ticket.description || "No description recorded"}</div></td>
              <td style={{ padding: "11px 12px", fontSize: 10, color: BRAND.textSec, verticalAlign: "top" }}>{usersById[String(ticket.submittedBy)] || String(ticket.submittedBy || "Unknown")}</td>
              <td style={{ padding: "11px 12px", fontSize: 10, color: BRAND.textSec, verticalAlign: "top" }}>{ticket.assignedDept || ticket.department || "—"}<div style={{ fontSize: 9, marginTop: 3 }}>{ticket.assignedTo ? `Agent: ${usersById[String(ticket.assignedTo)] || ticket.assignedTo}` : "Unassigned"}</div></td>
              <td style={{ padding: "11px 12px", fontSize: 10, fontWeight: 680, color: (PRIORITY_META[ticket.priority] || PRIORITY_META.Medium).color, verticalAlign: "top" }}>{ticket.priority}</td>
              <td style={{ padding: "11px 12px", fontSize: 10, color: BRAND.textPri, verticalAlign: "top" }}>{ticket.status}</td>
              <td style={{ padding: "11px 12px", fontSize: 9, color: BRAND.textSec, verticalAlign: "top", whiteSpace: "nowrap" }}>{new Date(ticket.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
              <td style={{ padding: "11px 12px", fontSize: 9, color: slaBreached ? BRAND.redAlert : BRAND.textSec, fontWeight: slaBreached ? 700 : 500, verticalAlign: "top" }}>{slaBreached ? "Breached" : ["Resolved", "Closed"].includes(ticket.status) ? "Completed" : "Within target"}<div style={{ fontWeight: 500, color: BRAND.textSec, marginTop: 3 }}>{ticket.slaDeadline ? new Date(ticket.slaDeadline).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "No deadline"}</div></td>
            </tr>;
          })}{tickets.length === 0 && <tr><td colSpan="8" style={{ padding: 40, textAlign: "center", color: BRAND.textSec, fontSize: 12 }}>No tickets were created in this reporting period.</td></tr>}</tbody>
        </table></div>
      </section>
    </div>
  );
}

// ── AUDIT LOGS ─────────────────────────────────────────────
function AuditLogs() {
  const db   = getDB();
  const logs = db.auditLogs.slice(0, 50);
  const icons = { LOGIN: "🔐", LOGOUT: "🚪", TICKET_CREATED: "➕", COMMENT_ADDED: "💬" };
  return (
    <div className="fade-in">
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(163,174,208,0.15)" }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: BRAND.textPri }}>System Audit Log</h3>
          <p style={{ fontSize: 12, color: BRAND.textSec, marginTop: 2 }}>Complete record of all system actions</p>
        </div>
        {logs.length === 0 && <div style={{ padding: 40, textAlign: "center", color: BRAND.textSec }}>No audit entries yet.</div>}
        {logs.map(l => (
          <div key={l._id} style={{ padding: "12px 20px", borderBottom: "1px solid rgba(163,174,208,0.08)", display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 18, flexShrink: 0 }}>{icons[l.action] || "📋"}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: BRAND.textPri }}>{l.detail}</div>
              <div style={{ fontSize: 11, color: BRAND.textSec, marginTop: 2 }}>User: {l.userId} · {fmtTime(l.createdAt)}</div>
            </div>
            <span className="qd-badge" style={{ background: "rgba(163,174,208,0.1)", color: BRAND.textSec, fontSize: 10 }}>{l.action}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── ASSETS ─────────────────────────────────────────────────
function Assets() {
  const [assets, setAssets] = useState(() => getDB().assets || []);
  const [editing, setEditing] = useState(null);
  const emptyForm = { assetId: "", name: "", type: "Laptop", department: "IT", status: "In Use", purchaseDate: "", image: null, removeImage: false };
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState("");
  const cacheAssets = next => { setAssets(next); const local = getDB(); local.assets = next; saveDB(local); };
  const startNew = () => { setEditing("new"); setForm(emptyForm); setError(""); };
  const startEdit = asset => { setEditing(asset._id); setForm({ assetId: asset.assetId, name: asset.name, type: asset.type, department: asset.department, status: asset.status, purchaseDate: asset.purchaseDate || "", image: null, removeImage: false }); setError(""); };
  const save = async () => {
    try {
      const response = editing === "new" ? await createAssetAPI(form) : await updateAssetAPI(editing, form);
      cacheAssets(editing === "new" ? [...assets, response.asset].sort((a, b) => a.assetId.localeCompare(b.assetId)) : assets.map(asset => asset._id === editing ? response.asset : asset));
      setEditing(null);
    } catch (err) { setError(err.message); }
  };
  const remove = async asset => {
    if (!window.confirm(`Delete asset ${asset.assetId}? This cannot be undone.`)) return;
    try { await deleteAssetAPI(asset._id); cacheAssets(assets.filter(item => item._id !== asset._id)); }
    catch (err) { setError(err.message); }
  };
  return (
    <div className="fade-in">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, gap: 12 }}><div><h2 style={{ fontSize: 18, color: BRAND.textPri }}>Asset inventory</h2><p style={{ color: BRAND.textSec, fontSize: 12, marginTop: 4 }}>Manage equipment records and protected item images.</p></div><button className="qd-btn qd-btn-primary" onClick={startNew}>+ Add asset</button></div>
      {editing && <div className="qd-card" style={{ padding: 20, marginBottom: 16 }}>
        <div className="qd-two-col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          {[['assetId','Asset ID'],['name','Name'],['type','Type'],['department','Department'],['purchaseDate','Purchase date']].map(([key, label]) => <div key={key}><label className="qd-label">{label}</label><input className="qd-input" type={key === 'purchaseDate' ? 'date' : 'text'} value={form[key]} onChange={e => setForm(current => ({ ...current, [key]: e.target.value }))} /></div>)}
          <div><label className="qd-label">Status</label><select className="qd-input" value={form.status} onChange={e => setForm(current => ({ ...current, status: e.target.value }))}>{['In Use','Available','Under Maintenance','Retired'].map(status => <option key={status}>{status}</option>)}</select></div>
        </div>
        <div style={{ marginTop: 12 }}><label className="qd-label">Item image (PNG/JPG, max 2 MB)</label><input className="qd-input" type="file" accept="image/png,image/jpeg" onChange={async e => { try { const image = await readAssetImage(e.target.files?.[0]); setForm(current => ({ ...current, image, removeImage: false })); setError(""); } catch (err) { setError(err.message); } }} />{form.image && <div style={{ marginTop: 6, fontSize: 11, color: BRAND.teal }}>{form.image.name} ready to upload</div>}{editing !== "new" && <label style={{ display: "inline-flex", gap: 7, alignItems: "center", marginTop: 8, color: BRAND.textSec, fontSize: 11 }}><input type="checkbox" checked={form.removeImage} onChange={e => setForm(current => ({ ...current, removeImage: e.target.checked, image: e.target.checked ? null : current.image }))} /> Remove current image</label>}</div>
        {error && <div role="alert" style={{ color: BRAND.redAlert, fontSize: 12, marginTop: 10 }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}><button className="qd-btn qd-btn-ghost" onClick={() => setEditing(null)}>Cancel</button><button className="qd-btn qd-btn-primary" disabled={form.assetId.trim().length < 2 || form.name.trim().length < 2} onClick={save}>Save asset</button></div>
      </div>}
      {error && !editing && <div role="alert" style={{ color: BRAND.redAlert, fontSize: 12, marginBottom: 12 }}>{error}</div>}
      <div className="qd-card" style={{ overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(163,174,208,0.15)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: BRAND.textPri }}>Asset Inventory</h3>
          <span className="qd-badge" style={{ background: "rgba(163,174,208,0.12)", color: BRAND.textSec }}>{assets.length} assets</span>
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "rgba(163,174,208,0.05)", borderBottom: "1px solid rgba(163,174,208,0.1)" }}>
              {["Image", "Asset ID", "Name", "Type", "Department", "Status", "Purchase Date", "Actions"].map(h => (
                <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 11, fontWeight: 600, color: BRAND.textSec, textTransform: "uppercase", letterSpacing: 0.5 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {assets.map(a => (
              <tr key={a._id} style={{ borderBottom: "1px solid rgba(163,174,208,0.08)" }}>
                <td style={{ padding: "12px 16px" }}>{a.image?.available ? <button className="qd-btn qd-btn-ghost" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => openAssetImageAPI(a._id).catch(err => setError(err.message))}>View</button> : <span style={{ fontSize: 10, color: BRAND.textSec }}>No image</span>}</td>
                <td style={{ padding: "12px 16px", fontSize: 12, fontFamily: "JetBrains Mono, monospace", color: BRAND.teal, fontWeight: 600 }}>{a.assetId}</td>
                <td style={{ padding: "12px 16px", fontSize: 13, color: BRAND.textPri, fontWeight: 500 }}>{a.name}</td>
                <td style={{ padding: "12px 16px", fontSize: 12, color: BRAND.textSec }}>{a.type}</td>
                <td style={{ padding: "12px 16px", fontSize: 12, color: BRAND.textSec }}>{a.department}</td>
                <td style={{ padding: "12px 16px" }}>
                  <span className="qd-badge" style={{ background: a.status === "In Use" ? "rgba(5,205,153,0.12)" : "rgba(255,181,71,0.12)", color: a.status === "In Use" ? BRAND.green : BRAND.amber }}>{a.status}</span>
                </td>
                <td style={{ padding: "12px 16px", fontSize: 12, color: BRAND.textSec }}>{a.purchaseDate}</td>
                <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}><button className="qd-btn qd-btn-ghost" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10, marginRight: 6 }} onClick={() => startEdit(a)}>Edit</button><button className="qd-btn qd-btn-danger" style={{ minHeight: 30, padding: "4px 9px", fontSize: 10 }} onClick={() => remove(a)}>Delete</button></td>
              </tr>
            ))}
            {!assets.length && <tr><td colSpan="8" style={{ padding: 38, textAlign: "center", color: BRAND.textSec }}>No assets have been added.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── MAIN EXPORT ────────────────────────────────────────────
export default function Dashboard({ user, page, setSession }) {
  const pages = {
    dashboard:     user.role === "admin" ? <AdminDashboard user={user} /> : <UserDashboard user={user} />,
    "new-ticket":  <NewTicketForm user={user} />,
    "my-tickets":  <MyTickets user={user} />,
    "all-tickets": <AllTickets user={user} />,
    notifications: <Notifications userId={user._id} />,
    knowledge:     user.role === "admin" ? <KnowledgeBase user={user} /> : <PersonalSupportNotes />,
    profile:       <Profile user={user} setSession={setSession} />,
    "ai-center":   <AiCenter />,
    reports:       <Reports />,
    "audit-logs":  <AuditLogs />,
    assets:        <Assets />,
  };

  return pages[page] || <div style={{ padding: 40, color: BRAND.textSec, textAlign: "center" }}>Page coming soon...</div>;
}

import { useEffect, useState } from "react";
import { BRAND } from "../utils/db";
import Icon from "./Icon";

const labels = {
  dashboard: "Overview",
  "new-ticket": "New service request",
  "my-tickets": "My tickets",
  notifications: "Notifications",
  knowledge: "Knowledge base",
  profile: "My profile",
  "all-tickets": "All tickets",
  "ai-center": "AI workspace",
  reports: "Reports and analytics",
  assets: "Asset inventory",
  "audit-logs": "Audit log",
};

export default function TopBar({ user, onLogout, sidebarW, pageTitle, unreadCount, onNotifClick, setPage, theme, onToggleTheme }) {
  const [showMenu, setShowMenu] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const currentLabel = pageTitle === "knowledge" && user.role !== "admin" ? "My IT notes" : (labels[pageTitle] || pageTitle);

  useEffect(() => {
    const captureInstall = event => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    window.addEventListener("beforeinstallprompt", captureInstall);
    return () => window.removeEventListener("beforeinstallprompt", captureInstall);
  }, []);

  const installApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    setInstallPrompt(null);
  };

  const handleMenuClick = page => {
    setShowMenu(false);
    if (setPage) setPage(page);
  };

  return (
    <header
      className="qd-topbar"
      style={{
        position: "fixed",
        top: 0,
        left: sidebarW,
        right: 0,
        height: 72,
        background: "rgba(244,245,241,.88)",
        backdropFilter: "blur(16px) saturate(120%)",
        borderBottom: "1px solid rgba(210,215,211,.76)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 30px",
        zIndex: 99,
        transition: "left .22s cubic-bezier(.4,0,.2,1)",
      }}
    >
      <div className="qd-topbar-title" style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#86909A", fontSize: 10, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", marginBottom: 4 }}>
          <span>QuickDesk</span><span style={{ color: "#B7BDBA" }}>/</span><span>{user.role === "admin" ? "Admin" : "Portal"}</span>
        </div>
        <h1 style={{ fontSize: 18, lineHeight: 1.15, fontWeight: 720, color: BRAND.textPri, letterSpacing: "-.025em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {currentLabel}
        </h1>
      </div>

      <div className="qd-topbar-actions" style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
        <div className="qd-topbar-date" style={{ paddingRight: 8, textAlign: "right" }}>
          <div style={{ fontSize: 11, fontWeight: 650, color: BRAND.textPri }}>
            {new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 5, fontSize: 10, color: BRAND.textSec, marginTop: 2 }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#5C9B7E" }} /> System available
          </div>
        </div>

        {installPrompt && (
          <button
            className="qd-install-button"
            onClick={installApp}
            aria-label="Install QuickDesk on this device"
            title="Install QuickDesk on this phone or computer"
            style={{ minHeight: 40, padding: "0 12px", borderRadius: 11, background: "#E6F1EE", border: "1px solid #CFE1DC", color: BRAND.tealDark, fontSize: 11, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}
          >
            <Icon name="download" size={15} /><span className="qd-install-label">Install app</span>
          </button>
        )}

        <button
          className="qd-theme-toggle"
          aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
          title={theme === "dark" ? "Use light theme" : "Use dark theme"}
          onClick={onToggleTheme}
          style={{ width: 40, height: 40, background: "rgba(255,255,255,.72)", border: "1px solid #DCE1DE", borderRadius: 11, color: BRAND.textSec, display: "grid", placeItems: "center", fontSize: 16 }}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>

        <button
          aria-label="Open notifications"
          onClick={() => { if (setPage) setPage("notifications"); if (onNotifClick) onNotifClick(); }}
          style={{
            position: "relative",
            width: 40,
            height: 40,
            background: "rgba(255,255,255,.72)",
            border: "1px solid #DCE1DE",
            borderRadius: 11,
            color: BRAND.textSec,
            display: "grid",
            placeItems: "center",
            fontSize: 17,
            boxShadow: "0 1px 2px rgba(23,34,53,.03)",
          }}
        >
          <Icon name="bell" size={18} />
          {unreadCount > 0 && (
            <span style={{ position: "absolute", top: -5, right: -5, minWidth: 17, height: 17, padding: "0 4px", background: BRAND.redAlert, border: "2px solid #F4F5F1", borderRadius: 999, fontSize: 8, color: "white", fontWeight: 750, display: "grid", placeItems: "center" }}>
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>

        <div style={{ position: "relative" }}>
          <button
            aria-label="Open account menu"
            aria-expanded={showMenu}
            onClick={() => setShowMenu(value => !value)}
            style={{
              minHeight: 42,
              display: "flex",
              alignItems: "center",
              gap: 9,
              padding: "5px 8px 5px 6px",
              background: "rgba(255,255,255,.76)",
              border: "1px solid #DCE1DE",
              borderRadius: 12,
              boxShadow: "0 1px 2px rgba(23,34,53,.03)",
            }}
          >
            <div style={{ width: 30, height: 30, borderRadius: 9, background: "#E5F0ED", color: BRAND.tealDark, display: "grid", placeItems: "center", fontWeight: 750, fontSize: 11 }}>
              {user.avatar}
            </div>
            <span className="qd-topbar-user-name" style={{ maxWidth: 110, fontSize: 12, fontWeight: 650, color: BRAND.textPri, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {user.name.split(" ")[0]}
            </span>
            <Icon name={showMenu ? "chevronUp" : "chevronDown"} size={14} style={{ color: "#8A949E" }} />
          </button>

          {showMenu && (
            <div className="fade-in qd-account-menu" style={{ position: "absolute", right: 0, top: "calc(100% + 9px)", width: 226, background: "rgba(255,255,255,.98)", borderRadius: 14, boxShadow: "0 18px 44px rgba(23,34,53,.15)", border: "1px solid #DCE1DE", overflow: "hidden", zIndex: 200 }}>
              <div style={{ padding: "15px 16px 13px", borderBottom: "1px solid #E8EBE8" }}>
                <div style={{ fontSize: 13, fontWeight: 680, color: BRAND.textPri }}>{user.name}</div>
                <div style={{ fontSize: 11, color: BRAND.textSec, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user.email}</div>
                <div style={{ display: "inline-flex", marginTop: 9, padding: "3px 8px", borderRadius: 999, background: user.role === "admin" ? "#F0EFF6" : "#EAF4F1", color: user.role === "admin" ? BRAND.purple : BRAND.teal, fontSize: 9, fontWeight: 750, letterSpacing: ".06em", textTransform: "uppercase" }}>
                  {user.role === "admin" ? "Administrator" : "Requester"}
                </div>
              </div>
              <button onClick={() => handleMenuClick("profile")} style={{ width: "100%", padding: "11px 16px", textAlign: "left", background: "none", color: BRAND.textPri, display: "flex", alignItems: "center", gap: 9, fontSize: 12, fontWeight: 580 }}>
                <Icon name="settings" size={16} style={{ color: BRAND.teal }} /> Account settings
              </button>
              <div style={{ borderTop: "1px solid #E8EBE8" }}>
                <button onClick={() => { setShowMenu(false); onLogout(); }} style={{ width: "100%", padding: "11px 16px", textAlign: "left", background: "none", color: BRAND.redAlert, display: "flex", alignItems: "center", gap: 9, fontSize: 12, fontWeight: 600 }}>
                  <Icon name="logout" size={16} /> Sign out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

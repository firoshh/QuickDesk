import { useEffect, useRef } from "react";
import { BRAND } from "../utils/db";
import Icon from "./Icon";

const userNav = [
  { id: "dashboard", icon: "dashboard", label: "Overview" },
  { id: "new-ticket", icon: "plus", label: "New request" },
  { id: "my-tickets", icon: "tickets", label: "My tickets" },
  { id: "notifications", icon: "bell", label: "Notifications" },
  { id: "knowledge", icon: "notes", label: "My IT notes" },
  { id: "profile", icon: "user", label: "My profile" },
];

const adminNav = [
  { id: "dashboard", icon: "dashboard", label: "Overview" },
  { id: "all-tickets", icon: "tickets", label: "All tickets" },
  { id: "ai-center", icon: "bot", label: "AI workspace" },
  { id: "knowledge", icon: "book", label: "Knowledge" },
  { id: "reports", icon: "report", label: "Reports" },
  { id: "assets", icon: "asset", label: "Assets" },
  { id: "audit-logs", icon: "audit", label: "Audit log" },
  { id: "profile", icon: "user", label: "My profile" },
];

export default function Sidebar({ role, activePage, setPage, user, collapsed, setCollapsed, unreadCount }) {
  const items = role === "admin" ? adminNav : userNav;
  const navRef = useRef(null);

  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [activePage, role]);

  return (
    <aside
      className="qd-sidebar"
      style={{
        width: collapsed ? 76 : 248,
        minHeight: "100vh",
        background: BRAND.navy,
        display: "flex",
        flexDirection: "column",
        transition: "width .22s cubic-bezier(.4,0,.2,1)",
        position: "fixed",
        inset: "0 auto 0 0",
        zIndex: 100,
        borderRight: "1px solid rgba(255,255,255,.07)",
        boxShadow: "8px 0 30px rgba(23,34,53,.08)",
      }}
    >
      <div style={{ padding: collapsed ? "20px 15px" : "20px 18px", display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{
          width: 40,
          height: 40,
          borderRadius: 12,
          background: "#E6F1EE",
          color: BRAND.tealDark,
          display: "grid",
          placeItems: "center",
          fontSize: 17,
          fontWeight: 800,
          flexShrink: 0,
          boxShadow: "inset 0 0 0 1px rgba(255,255,255,.45)",
        }}>Q</div>
        {!collapsed && (
          <div className="qd-brand-copy">
            <div style={{ color: "#F8FAF9", fontWeight: 760, fontSize: 17, letterSpacing: "-.02em" }}>QuickDesk</div>
            <div style={{ color: "rgba(231,238,235,.48)", fontSize: 10, marginTop: 2, letterSpacing: ".08em", textTransform: "uppercase", fontWeight: 650 }}>
              Service workspace
            </div>
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="qd-brand-copy" style={{ padding: "10px 20px 7px", color: "rgba(231,238,235,.38)", fontSize: 10, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase" }}>
          {role === "admin" ? "Administration" : "My workspace"}
        </div>
      )}

      <nav ref={navRef} style={{ flex: 1, padding: "4px 10px 16px", overflowY: "auto" }} aria-label="Primary navigation">
        {items.map(item => {
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              className="qd-nav-button"
              onClick={() => setPage(item.id)}
              title={collapsed ? item.label : ""}
              aria-current={active ? "page" : undefined}
              style={{
                position: "relative",
                width: "100%",
                minHeight: 43,
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: collapsed ? "10px" : "10px 11px",
                borderRadius: 10,
                marginBottom: 3,
                background: active ? "rgba(255,255,255,.09)" : "transparent",
                border: active ? "1px solid rgba(255,255,255,.09)" : "1px solid transparent",
                color: active ? "#FFFFFF" : "rgba(231,238,235,.62)",
                fontSize: 13,
                fontWeight: active ? 650 : 520,
                justifyContent: collapsed ? "center" : "flex-start",
                textAlign: "left",
              }}
            >
              {active && <span className="qd-nav-active-indicator" style={{ position: "absolute", left: -10, top: 9, bottom: 9, width: 3, borderRadius: "0 3px 3px 0", background: "#7DB2A9" }} />}
              <span className="qd-nav-icon" style={{ width: 22, height: 22, display: "grid", placeItems: "center", color: active ? "#9CCBC3" : "rgba(231,238,235,.54)", fontSize: item.icon === "+" ? 20 : 16, fontWeight: 700, flexShrink: 0 }}>
                <Icon name={item.icon} size={18} />
              </span>
              <span className="qd-nav-label" style={{ flex: 1 }}>{item.label}</span>
              {!collapsed && item.id === "notifications" && unreadCount > 0 && (
                <span style={{ minWidth: 20, height: 20, padding: "0 6px", borderRadius: 999, background: "#A94F4F", color: "white", display: "grid", placeItems: "center", fontSize: 10, fontWeight: 700 }}>
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
              {collapsed && item.id === "notifications" && unreadCount > 0 && (
                <span style={{ position: "absolute", top: 7, right: 7, width: 7, height: 7, background: "#C65D5D", border: `2px solid ${BRAND.navy}`, borderRadius: "50%" }} />
              )}
            </button>
          );
        })}
      </nav>

      <div style={{ padding: collapsed ? "12px 10px 16px" : "14px 14px 16px", borderTop: "1px solid rgba(255,255,255,.07)" }}>
        {!collapsed && (
          <div className="qd-user-copy" style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 4px 12px" }}>
            <div style={{ width: 36, height: 36, borderRadius: 11, background: "#E5F0ED", color: BRAND.tealDark, display: "grid", placeItems: "center", fontWeight: 750, fontSize: 12, flexShrink: 0 }}>
              {user.avatar}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ color: "#F6F8F7", fontSize: 12, fontWeight: 650, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user.name}</div>
              <div style={{ color: "rgba(231,238,235,.42)", fontSize: 10, marginTop: 2 }}>{user.role === "admin" ? "Administrator" : user.department}</div>
            </div>
            <span title="Service available" style={{ width: 8, height: 8, borderRadius: "50%", background: "#78B39A", boxShadow: "0 0 0 3px rgba(120,179,154,.12)" }} />
          </div>
        )}
        <button
          onClick={() => setCollapsed(value => !value)}
          aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          style={{
            width: "100%",
            minHeight: 36,
            padding: "7px 10px",
            background: "rgba(255,255,255,.045)",
            border: "1px solid rgba(255,255,255,.08)",
            borderRadius: 9,
            color: "rgba(231,238,235,.58)",
            fontSize: 11,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 7,
          }}
        >
          <Icon name={collapsed ? "chevronRight" : "chevronLeft"} size={15} />
          {!collapsed && <span className="qd-collapse-copy">Collapse</span>}
        </button>
      </div>
    </aside>
  );
}

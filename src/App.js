import { useState, useEffect } from "react";
import { BRAND, injectGlobalStyles, initDB, getSession, logout, getDB, syncBackendData } from "./utils/db";
import LoginScreen from "./components/LoginScreen";
import Sidebar from "./components/Sidebar";
import TopBar from "./components/TopBar";
import Dashboard from "./pages/Dashboard";

export default function App() {
  useEffect(() => { injectGlobalStyles(); initDB(); }, []);
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem("quickdesk_theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const [session,   setSession]   = useState(getSession);
  const [page,      setPage]      = useState("dashboard");
  const [collapsed, setCollapsed] = useState(false);
  const [, setDataVersion] = useState(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("quickdesk_theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!session) return undefined;
    let active = true;
    const refresh = async () => {
      const changed = await syncBackendData(session.role);
      if (active && changed) setDataVersion(value => value + 1);
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    const interval = window.setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [session, page]);

  const toggleTheme = () => setTheme(value => value === "dark" ? "light" : "dark");

  if (!session) return <LoginScreen theme={theme} onToggleTheme={toggleTheme} onLogin={s => { setSession(s); setPage("dashboard"); }} />;

  const sidebarW    = collapsed ? 76 : 248;
  const unreadCount = getDB().notifications.filter(n => n.userId === session._id && !n.read).length;

  const handleLogout = () => {
    logout(session._id);
    setSession(null);
  };

  const handlePageChange = (newPage) => {
    setPage(newPage);
  };

  return (
    <div style={{ minHeight: "100vh", background: BRAND.offWhite, fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif" }}>
      <Sidebar role={session.role} activePage={page} setPage={setPage} user={session} collapsed={collapsed} setCollapsed={setCollapsed} unreadCount={unreadCount} />
      <TopBar
        user={session}
        onLogout={handleLogout}
        sidebarW={sidebarW}
        pageTitle={page}
        unreadCount={unreadCount}
        setPage={handlePageChange}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      <main className="qd-main" style={{ marginLeft: sidebarW, paddingTop: 72, transition: "margin-left .22s cubic-bezier(.4,0,.2,1)" }}>
        <div style={{ padding: "28px 30px 44px", maxWidth: 1400, margin: "0 auto" }}>
          <Dashboard user={session} page={page} setSession={setSession} />
        </div>
      </main>
    </div>
  );
}

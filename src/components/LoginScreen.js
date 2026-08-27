import { useState } from "react";
import { login, BRAND } from "../utils/db";

export default function LoginScreen({ onLogin, theme, onToggleTheme }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [activeTab, setActiveTab] = useState("user");
  const [view, setView] = useState("login");
  const [fpEmail, setFpEmail] = useState("");
  const [fpSent, setFpSent] = useState(false);

  const fillDemo = role => {
    if (role === "admin") {
      setEmail("admin@quickdesk.io");
      setPassword("admin123");
      setActiveTab("admin");
    } else {
      setEmail("sarah@quickdesk.io");
      setPassword("user123");
      setActiveTab("user");
    }
  };

  const handleLogin = async event => {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      await new Promise(resolve => setTimeout(resolve, 450));
      const session = await login(email, password);
      if (!session) setError("Invalid email or password. Please try again.");
      else onLogin(session);
    } catch (loginError) {
      setError(loginError.message || "QuickDesk could not reach the server.");
    } finally {
      setLoading(false);
    }
  };

  const inputStyle = {
    width: "100%",
    minHeight: 46,
    padding: "11px 13px",
    borderRadius: 11,
    background: "#FBFCFA",
    border: "1px solid #D9DEDA",
    color: BRAND.textPri,
    fontSize: 14,
    outline: "none",
  };

  const labelStyle = {
    display: "block",
    color: "#66727F",
    fontSize: 11,
    fontWeight: 700,
    marginBottom: 7,
    textTransform: "uppercase",
    letterSpacing: ".07em",
  };

  return (
    <div className="qd-login-page" style={{
      minHeight: "100vh",
      display: "grid",
      placeItems: "center",
      padding: 28,
      background: "radial-gradient(circle at 12% 10%, rgba(47,125,115,.09), transparent 30%), radial-gradient(circle at 92% 88%, rgba(110,106,145,.07), transparent 28%), #F2F3EF",
      position: "relative",
      overflow: "hidden",
    }}>
      <button
        aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
        onClick={onToggleTheme}
        style={{ position: "fixed", top: 18, right: 18, zIndex: 5, width: 42, height: 42, borderRadius: 12, background: "var(--qd-surface)", color: "var(--qd-ink)", border: "1px solid var(--qd-line)", boxShadow: "0 8px 24px rgba(23,34,53,.1)", fontSize: 17 }}
      >
        <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
      </button>
      <div className="qd-login-shell fade-in" style={{
        width: "100%",
        maxWidth: 940,
        minHeight: 590,
        display: "grid",
        gridTemplateColumns: ".88fr 1.12fr",
        background: "white",
        border: "1px solid #DDE2DE",
        borderRadius: 24,
        overflow: "hidden",
        boxShadow: "0 24px 70px rgba(23,34,53,.12), 0 2px 4px rgba(23,34,53,.04)",
      }}>
        <section className="qd-login-brand-panel" style={{
          background: `linear-gradient(155deg, ${BRAND.navy} 0%, #213149 100%)`,
          padding: "44px 40px",
          color: "white",
          display: "flex",
          flexDirection: "column",
          position: "relative",
          overflow: "hidden",
        }}>
          <div style={{ position: "absolute", width: 250, height: 250, borderRadius: "50%", border: "1px solid rgba(255,255,255,.06)", right: -105, bottom: -85 }} />
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 42, height: 42, borderRadius: 13, display: "grid", placeItems: "center", background: "#E5F0ED", color: BRAND.tealDark, fontSize: 18, fontWeight: 800 }}>Q</div>
            <div>
              <div style={{ fontSize: 18, fontWeight: 750, letterSpacing: "-.02em" }}>QuickDesk</div>
              <div style={{ marginTop: 2, color: "rgba(235,241,239,.5)", fontSize: 10, fontWeight: 650, letterSpacing: ".09em", textTransform: "uppercase" }}>IT service workspace</div>
            </div>
          </div>

          <div style={{ margin: "auto 0", position: "relative", zIndex: 1 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "5px 9px", borderRadius: 999, background: "rgba(255,255,255,.07)", border: "1px solid rgba(255,255,255,.08)", color: "#A9D1CA", fontSize: 10, fontWeight: 700, letterSpacing: ".07em", textTransform: "uppercase", marginBottom: 18 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#7FB49E" }} /> Service online
            </div>
            <h1 style={{ maxWidth: 300, fontSize: 34, lineHeight: 1.12, fontWeight: 720, letterSpacing: "-.04em", marginBottom: 16 }}>
              Support work,<br />without the friction.
            </h1>
            <p style={{ maxWidth: 305, color: "rgba(235,241,239,.6)", fontSize: 13, lineHeight: 1.7 }}>
              One calm workspace for service requests, team visibility, AI-assisted triage, and accountable resolution.
            </p>
          </div>

          <div style={{ display: "flex", gap: 18, color: "rgba(235,241,239,.46)", fontSize: 10 }}>
            <span>Role-based access</span><span>•</span><span>Audited workflows</span>
          </div>
        </section>

        <section style={{ padding: "46px 52px 38px", display: "flex", flexDirection: "column", justifyContent: "center" }}>
          {view === "login" && (
            <div className="fade-in">
              <div style={{ marginBottom: 26 }}>
                <div style={{ color: BRAND.teal, fontSize: 11, fontWeight: 750, textTransform: "uppercase", letterSpacing: ".09em", marginBottom: 7 }}>Secure workspace</div>
                <h2 style={{ color: BRAND.textPri, fontWeight: 720, fontSize: 26, letterSpacing: "-.035em", marginBottom: 7 }}>Welcome back</h2>
                <p style={{ color: BRAND.textSec, fontSize: 13 }}>Sign in to continue to your service workspace.</p>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", background: "#F3F5F2", border: "1px solid #E1E5E1", borderRadius: 11, padding: 4, marginBottom: 22, gap: 4 }}>
                {["user", "admin"].map(role => (
                  <button key={role} type="button" onClick={() => fillDemo(role)} style={{
                    minHeight: 36,
                    borderRadius: 8,
                    background: activeTab === role ? "white" : "transparent",
                    color: activeTab === role ? BRAND.textPri : BRAND.textSec,
                    border: activeTab === role ? "1px solid #DDE2DE" : "1px solid transparent",
                    boxShadow: activeTab === role ? "0 1px 3px rgba(23,34,53,.05)" : "none",
                    fontSize: 12,
                    fontWeight: activeTab === role ? 670 : 560,
                  }}>
                    {role === "admin" ? "Admin" : "User"}
                  </button>
                ))}
              </div>

              <form onSubmit={handleLogin}>
                <div style={{ marginBottom: 16 }}>
                  <label style={labelStyle}>Email address</label>
                  <input value={email} onChange={event => setEmail(event.target.value)} type="email" required placeholder="you@company.com" style={inputStyle} />
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={labelStyle}>Password</label>
                  <div style={{ position: "relative" }}>
                    <input value={password} onChange={event => setPassword(event.target.value)} type={showPass ? "text" : "password"} required placeholder="••••••••" style={{ ...inputStyle, paddingRight: 62 }} />
                    <button type="button" onClick={() => setShowPass(value => !value)} style={{ position: "absolute", right: 6, top: 6, bottom: 6, padding: "0 9px", background: "transparent", color: BRAND.teal, fontSize: 11, fontWeight: 700 }}>
                      {showPass ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>

                <div style={{ textAlign: "right", marginBottom: 19 }}>
                  <button type="button" onClick={() => setView("forgot")} style={{ background: "none", color: BRAND.teal, fontSize: 12, fontWeight: 620 }}>
                    Forgot password?
                  </button>
                </div>

                {error && <div role="alert" style={{ background: "#FAEEEE", border: "1px solid #ECCFCF", borderRadius: 9, padding: "10px 12px", marginBottom: 15, color: "#A94444", fontSize: 12 }}>{error}</div>}

                <button type="submit" disabled={loading} className="qd-btn qd-btn-primary" style={{ width: "100%", minHeight: 46, fontSize: 14 }}>
                  {loading ? <><span className="spinner" style={{ borderColor: "rgba(255,255,255,.35)", borderTopColor: "white" }} /> Signing in</> : "Sign in"}
                </button>
              </form>

              <div style={{ marginTop: 20, paddingTop: 17, borderTop: "1px solid #E8EBE8", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span style={{ color: BRAND.textSec, fontSize: 11 }}>Demo access</span>
                <div style={{ display: "flex", gap: 6 }}>
                  {[
                    ["admin", "Admin"],
                    ["user", "User"],
                  ].map(([role, label]) => (
                    <button key={role} type="button" onClick={() => fillDemo(role)} style={{ padding: "6px 10px", background: "#F5F7F4", border: "1px solid #E0E4E0", borderRadius: 8, color: BRAND.textSec, fontSize: 10, fontWeight: 650 }}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {view === "forgot" && !fpSent && (
            <div className="fade-in">
              <button onClick={() => setView("login")} style={{ background: "none", color: BRAND.teal, fontSize: 12, fontWeight: 650, marginBottom: 24 }}>← Back to login</button>
              <div style={{ width: 46, height: 46, borderRadius: 14, display: "grid", placeItems: "center", background: "#EAF4F1", color: BRAND.teal, fontSize: 19, marginBottom: 18 }}>○</div>
              <h2 style={{ color: BRAND.textPri, fontWeight: 720, fontSize: 26, letterSpacing: "-.035em", marginBottom: 8 }}>Reset Password</h2>
              <p style={{ color: BRAND.textSec, fontSize: 13, lineHeight: 1.6, marginBottom: 24 }}>Enter your account email to view the prototype recovery guidance.</p>
              <label style={labelStyle}>Account email</label>
              <input value={fpEmail} onChange={event => setFpEmail(event.target.value)} type="email" placeholder="your@email.com" style={{ ...inputStyle, marginBottom: 16 }} />
              <button disabled={!fpEmail.trim()} onClick={() => setFpSent(true)} className="qd-btn qd-btn-primary" style={{ width: "100%", minHeight: 46 }}>Continue</button>
            </div>
          )}

          {view === "forgot" && fpSent && (
            <div className="fade-in" style={{ textAlign: "center" }}>
              <div style={{ width: 56, height: 56, borderRadius: 17, display: "grid", placeItems: "center", background: "#EAF4F1", color: BRAND.teal, fontSize: 22, margin: "0 auto 18px" }}>✓</div>
              <h3 style={{ color: BRAND.textPri, fontWeight: 720, fontSize: 23, letterSpacing: "-.03em", marginBottom: 9 }}>Contact your administrator</h3>
              <p style={{ color: BRAND.textSec, fontSize: 13, lineHeight: 1.65, marginBottom: 23 }}>Email delivery is not configured in this academic prototype. Ask the service administrator to recover the account for <strong style={{ color: BRAND.teal }}>{fpEmail}</strong>.</p>
              <button onClick={() => { setView("login"); setFpSent(false); setFpEmail(""); }} className="qd-btn qd-btn-secondary">Back to Login</button>
            </div>
          )}
        </section>
      </div>

      <p style={{ position: "absolute", bottom: 10, color: "#8A949E", fontSize: 10 }}>
        QuickDesk v1.1 · Cardiff Metropolitan University · 2026
      </p>
    </div>
  );
}

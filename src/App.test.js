import { fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import Dashboard, { filterTicketsForReport, getReportRange } from "./pages/Dashboard";
import { addRequesterReplyNotification, formatTicketReference, getDB, initDB } from "./utils/db";

beforeEach(() => {
  localStorage.clear();
});

test("renders the QuickDesk sign-in experience", () => {
  render(<App />);

  expect(screen.getAllByText("QuickDesk").length).toBeGreaterThan(0);
  expect(screen.getByText(/welcome back/i)).toBeInTheDocument();
  expect(screen.getByPlaceholderText("you@company.com")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
});

test("fills the documented administrator demo account", () => {
  render(<App />);

  fireEvent.click(screen.getAllByRole("button", { name: /admin/i })[0]);

  expect(screen.getByPlaceholderText("you@company.com")).toHaveValue("admin@quickdesk.io");
  expect(screen.getByPlaceholderText("••••••••")).toHaveValue("admin123");
});

test("fills the documented requester demo account", () => {
  render(<App />);

  fireEvent.click(screen.getAllByRole("button", { name: /user/i })[0]);

  expect(screen.getByPlaceholderText("you@company.com")).toHaveValue("sarah@quickdesk.io");
  expect(screen.getByPlaceholderText("••••••••")).toHaveValue("user123");
});

test("marks both sign-in fields as required", () => {
  render(<App />);

  expect(screen.getByPlaceholderText("you@company.com")).toBeRequired();
  expect(screen.getByPlaceholderText("••••••••")).toBeRequired();
});

test("toggles password visibility", () => {
  render(<App />);
  const password = screen.getByPlaceholderText("••••••••");
  const toggle = password.parentElement.querySelector("button");

  expect(password).toHaveAttribute("type", "password");
  fireEvent.click(toggle);
  expect(password).toHaveAttribute("type", "text");
  fireEvent.click(toggle);
  expect(password).toHaveAttribute("type", "password");
});

test("persists a user-selected dark theme", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /use dark theme/i }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("quickdesk_theme")).toBe("dark");
});

test("formats a sequential ticket reference without exposing the MongoDB id", () => {
  expect(formatTicketReference({ _id: "66c81287a1b2c3d4e5f60718", ticketNumber: 42 })).toBe("Ticket #000042");
  expect(formatTicketReference({ _id: "TKT-000003" })).toBe("Ticket #000003");
});

test.each([
  [{ ticketNumber: 1 }, "Ticket #000001"],
  [{ ticketNumber: 999999 }, "Ticket #999999"],
  ["TKT-42", "Ticket #000042"],
  [{ _id: "66c81287a1b2c3d4e5f60718" }, "Ticket"],
])("formats safe ticket references for current and legacy records", (ticket, expected) => {
  expect(formatTicketReference(ticket)).toBe(expected);
});

test("opens the password recovery guidance", () => {
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: /forgot password/i }));

  expect(screen.getByRole("heading", { name: /reset password/i })).toBeInTheDocument();
  expect(screen.getByPlaceholderText("your@email.com")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
});

test("enables password recovery only after an email is entered", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /forgot password/i }));
  const email = screen.getByPlaceholderText("your@email.com");
  const continueButton = screen.getByRole("button", { name: /continue/i });

  fireEvent.change(email, { target: { value: "student@example.com" } });

  expect(continueButton).toBeEnabled();
});

test("honestly explains the prototype password recovery limitation", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /forgot password/i }));
  fireEvent.change(screen.getByPlaceholderText("your@email.com"), {
    target: { value: "student@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: /continue/i }));

  expect(screen.getByRole("heading", { name: /contact your administrator/i })).toBeInTheDocument();
  expect(screen.getByText("student@example.com")).toBeInTheDocument();
  expect(screen.getByText(/email delivery is not configured/i)).toBeInTheDocument();
});

test("returns from recovery guidance to sign in", () => {
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /forgot password/i }));
  fireEvent.click(screen.getByRole("button", { name: /back to login/i }));

  expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
});

test.each([
  ["daily", 7, 19],
  ["weekly", 7, 17],
  ["monthly", 7, 1],
  ["yearly", 0, 1],
])("builds the %s reporting range", (period, expectedMonth, expectedDay) => {
  const reference = new Date(2026, 7, 19, 15, 30);
  const range = getReportRange(period, reference);
  expect(range.start.getFullYear()).toBe(2026);
  expect(range.start.getMonth()).toBe(expectedMonth);
  expect(range.start.getDate()).toBe(expectedDay);
  expect(range.start.getHours()).toBe(0);
  expect(range.end.getTime()).toBe(reference.getTime());
});

test("makes a custom reporting range inclusive of the final day", () => {
  const range = getReportRange("custom", new Date("2026-08-19T15:30:00"), "2026-08-10", "2026-08-12");
  expect(range.start.getDate()).toBe(10);
  expect(range.end.getDate()).toBe(12);
  expect(range.end.getHours()).toBe(23);
  expect(range.end.getMinutes()).toBe(59);
});

test("uses the Unix epoch when a custom report has no start date", () => {
  const reference = new Date("2026-08-19T15:30:00");
  const range = getReportRange("custom", reference, "", "2026-08-12");
  expect(range.start.getTime()).toBe(0);
  expect(range.end.getDate()).toBe(12);
});

test("uses the current time when a custom report has no end date", () => {
  const reference = new Date("2026-08-19T15:30:00");
  const range = getReportRange("custom", reference, "2026-08-10", "");
  expect(range.start.getDate()).toBe(10);
  expect(range.end.getTime()).toBe(reference.getTime());
});

test("includes tickets exactly on both report boundaries", () => {
  const range = getReportRange("custom", new Date("2026-08-19T15:30:00"), "2026-08-10", "2026-08-12");
  const tickets = [
    { _id: "start", createdAt: range.start.toISOString() },
    { _id: "end", createdAt: range.end.toISOString() },
  ];
  expect(filterTicketsForReport(tickets, range).map(ticket => ticket._id)).toEqual(["start", "end"]);
});

test("filters report tickets by creation time and ignores invalid dates", () => {
  const tickets = [
    { _id: "before", createdAt: "2026-08-09T23:59:59" },
    { _id: "inside", createdAt: "2026-08-11T10:00:00" },
    { _id: "after", createdAt: "2026-08-13T00:00:00" },
    { _id: "invalid", createdAt: "not-a-date" },
  ];
  const range = getReportRange("custom", new Date("2026-08-19T15:30:00"), "2026-08-10", "2026-08-12");
  expect(filterTicketsForReport(tickets, range).map(ticket => ticket._id)).toEqual(["inside"]);
});

test("updates the visible issue report when an administrator chooses custom dates", () => {
  initDB();
  const admin = { _id: "u1", name: "Admin User", email: "admin@quickdesk.io", avatar: "AU", role: "admin" };
  render(<Dashboard user={admin} page="reports" />);

  fireEvent.click(screen.getByRole("button", { name: "Custom range" }));
  fireEvent.change(screen.getByLabelText("Report start date"), { target: { value: "2026-08-22" } });
  fireEvent.change(screen.getByLabelText("Report end date"), { target: { value: "2026-08-22" } });

  expect(screen.getByText("22/08/2026 – 22/08/2026")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /generate.*save pdf/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /complete issue ledger/i })).toBeInTheDocument();
});

test("creates a requester notification for a public administrator reply only", () => {
  initDB();
  const db = getDB();
  const admin = db.users.find(user => user.role === "admin");

  const created = addRequesterReplyNotification(db, "TKT-000001", "public", admin);
  const internal = addRequesterReplyNotification(db, "TKT-000001", "internal", admin);

  expect(created.userId).toBe("u2");
  expect(created.read).toBe(false);
  expect(created.title).toBe("New reply on Ticket #000001");
  expect(internal).toBeNull();
});

test.each([
  ["internal", "admin"],
  ["public", "user"],
])("does not notify requesters for a %s comment by a %s", (type, role) => {
  initDB();
  const db = getDB();
  const actor = db.users.find(user => user.role === role);
  expect(addRequesterReplyNotification(db, "TKT-000001", type, actor)).toBeNull();
});

test("does not notify an administrator about their own ticket reply", () => {
  initDB();
  const db = getDB();
  const admin = db.users.find(user => user.role === "admin");
  db.tickets.push({ _id: "TKT-SELF-99", ticketNumber: 99, submittedBy: admin._id });
  expect(addRequesterReplyNotification(db, "TKT-SELF-99", "public", admin)).toBeNull();
});

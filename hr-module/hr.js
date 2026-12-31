/* Admin HR: employees, attendance, leave approvals and monthly payroll.
   Payroll money is always computed by the server; this screen displays and approves it. */
(function () {
  "use strict";
  const C = window.HRCore;
  let state = null, version = 0, busy = false;
  // r314 (9 Dec 2026, "ithe date select karta aali pahije"): the board shows any earlier day — the counts, the employee tiles and an
  // employee's window follow the chosen date; null = today (moves on by itself with the clock). Choosing a day saves nothing.
  let viewDay = null;
  const okDay = iso => C.validDate(String(iso || "")) && iso >= "2000-01-01";
  const boardDay = () => { const t = C.today(); return viewDay && viewDay < t ? viewDay : t; };
  const shiftDay = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dayName = (on, today) => on === today ? "Today · " + C.weekday(on) : on === shiftDay(today, -1) ? "Yesterday · " + C.weekday(on) : C.weekday(on);

  const clone = v => JSON.parse(JSON.stringify(v));
  const initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase();
  const findEmployee = id => state.employees.find(e => e.id === id);
  const tag = text => `<span class="tag ${/^(Active|Present|Verified|Approved|Paid leave)$/.test(text) ? "good"
    : /Expired|Absent|Rejected/.test(text) ? "bad"
    : /Renew|missing|Not set|Pending|Not marked|Draft|To review|Half day/.test(text) ? "warn" : ""}">${esc(text)}</span>`;
  const option = (values, selected) => values.map(v => `<option${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");
  const field = (key, label, value = "", type = "text", attrs = "") =>
    `<label for="f-${key}">${label}<input class="input" id="f-${key}" name="${key}" type="${type}" value="${esc(value)}"
      autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" ${attrs}></label>`;
  const picker = (key, label, values, value) =>
    `<label for="f-${key}">${label}<select class="input" id="f-${key}" name="${key}">${option(values, value)}</select></label>`;
  const punchNote = (row, past = false) => row?.checkIn
    ? `In ${clockTime(row.checkIn)} · Out ${clockTime(row.checkOut)}${row.source ? " · " + row.source : ""}`
    : row?.source ? row.source : past ? "No punch recorded" : "No punch recorded today";
  const newEmployee = () => ({
    birthday: "", anniversary: "", familyName: "", familyMobile: "", familyRelation: "", id: crypto.randomUUID(), name: "", designation: "", branch: C.branches[0], email: "", mobile: "",
    joined: C.today(), active: true, salary: "", leaveAllowance: 24,
    weeklyOff: C.RULES.weeklyOff, shiftIn: C.RULES.shiftIn, shiftOut: C.RULES.shiftOut, lateGrace: C.RULES.lateGrace,
    pf: { status: "To review", employeeAmount: 0, employerAmount: 0 },
    health: { status: "Not set", provider: "", policyNumber: "", expiry: "" },
    accident: { status: "Not set", provider: "", policyNumber: "", expiry: "" },
    documents: {} });

  // ---------------------------------------------------------------- dialog plumbing
  function dialog(title, body, wide = false) {
    document.querySelector("#hr-dialog")?.close();
    const previous = document.activeElement;
    const el = document.createElement("dialog");
    el.id = "hr-dialog"; if (wide) el.className = "wide";
    el.innerHTML = `<header><h3>${esc(title)}</h3><button class="btn ghost sm" type="button" data-close>Close</button></header>
      <div class="body">${body}<p class="err" id="hr-error" role="alert" hidden></p></div>`;
    el.querySelector("[data-close]").onclick = () => el.close();
    el.addEventListener("close", () => { el.remove(); if (previous?.isConnected) previous.focus(); }, { once: true });
    document.body.append(el); el.showModal(); return el;
  }
  function showError(el, error) {
    const box = el.querySelector("#hr-error");
    if (box) { box.textContent = error.message || String(error); box.hidden = false; }
  }
  async function run(el, action) {
    if (busy) return;
    busy = true;
    const controls = [...el.querySelectorAll("button, input, select")], was = controls.map(c => c.disabled);
    controls.forEach(c => { c.disabled = true; });
    const lock = e => e.preventDefault(); el.addEventListener("cancel", lock);
    el.querySelector("#hr-error").hidden = true;
    try { await action(); }
    catch (error) { showError(el, error); }
    finally { busy = false; el.removeEventListener("cancel", lock); controls.forEach((c, i) => { c.disabled = was[i]; }); }
  }
  async function save(next, action) {
    const { data, error } = await sb.rpc("hr_save", { p_state: next, p_version: version, p_action: action });
    // Version conflict: the server raises PT409 (HTTP 409). It used to raise 40001, which PostgREST 14 retried
    // without limit (sql/72_hr_conflict_errcode.sql) — both codes are recognised so old and new servers behave alike.
    if (error) throw new Error(error.code === "PT409" || error.code === "40001"
      ? "HR was changed in another window. Close this form, refresh and try again — nothing you saved before is lost."
      : error.message);
    state = data.state; version = Number(data.version);
    if (tab === "hr") render();
  }

  // ---------------------------------------------------------------- main screen
  async function open() {
    $("#main").innerHTML = '<div class="empty">Loading HR records…</div>';
    const { data, error } = await sb.rpc("hr_get");
    if (error) {
      const setup = /PGRST202|42883|42P01/.test(error.code || "");
      $("#main").innerHTML = `<div class="panel"><h3>${setup ? "Database setup pending" : "Could not load HR"}</h3>
        <p class="dim">${setup ? "Apply database/001_hr_app.sql and 002_storage.sql in this Supabase project's SQL editor, then refresh."
          : esc(error.message)}</p><button class="btn ghost" id="hr-retry" type="button">Try again</button></div>`;
      $("#hr-retry").onclick = () => go("hr");
      return;
    }
    state = data.state; version = Number(data.version); render();
  }

  function render() {
    // the warnings are about today (insurance, leave balance, missed punch-outs); the board below follows the chosen day
    const today = C.today(), on = boardDay();
    const active = state.employees.filter(e => e.active), archived = state.employees.filter(e => !e.active);
    const warnings = [];
    for (const e of active) {
      for (const [key, label] of [["health", "health insurance"], ["accident", "accident insurance"]]) {
        const s = C.policyStatus(e[key], today);
        if (s !== "Active") warnings.push(`${e.name} · ${label}: ${s.toLowerCase()}${e[key]?.expiry ? " (" + dmy(e[key].expiry) + ")" : ""}.`);
      }
      if (C.leave(state, e, today.slice(0, 4)).remaining < 0) warnings.push(`${e.name} · paid leave has gone past the earned balance.`);
      if (!e.email) warnings.push(`${e.name} · no TatGold login linked, so they cannot punch attendance themselves.`);
      const missed = state.attendance.filter(a => a.employeeId === e.id && a.checkIn && !a.checkOut && !a.reviewedAt && a.date < today);
      if (missed.length) warnings.push(`${e.name} · ${missed.length} day${missed.length === 1 ? "" : "s"} punched in but never out. Review before payroll.`);
    }
    const records = state.payroll.slice().sort((a, b) => b.month.localeCompare(a.month));

    $("#main").innerHTML = `
      <div class="heading"><div><h2>HR</h2>
        <div class="dim" id="hr-head-line">${esc(headLine(active, on))}</div></div>
        <button class="btn ghost sm" id="hr-refresh" type="button">Refresh</button></div>

      <div class="actions">
        <button class="btn" id="hr-add" type="button">＋ Add employee</button>
        <button class="btn ghost" id="hr-attendance" type="button" ${!active.length || window.me?.canManualAttendance === false ? "disabled" : ""}>Attendance</button>
        <button class="btn ghost" id="hr-payroll" type="button" ${!active.length ? "disabled" : ""}>Run payroll</button>
        <button class="btn ghost" id="hr-slips" type="button" ${!active.length ? "disabled" : ""}>Salary slip</button>
        <button class="btn ghost" id="hr-att-report" type="button" ${!active.length ? "disabled" : ""}>Attendance report</button>
        <button class="btn ghost" id="hr-ask" type="button">Ask HR</button>
      </div>

      ${active.length ? `<div class="emp-summary" id="hr-summary" data-hr-board-summary>
          <span class="emp-sum-chips" id="hr-sum-chips"></span>
          <span class="hr-day" id="hr-day-box" role="group" aria-label="Attendance date" data-hr-day>
            <button class="hr-day-step" id="hr-day-prev" type="button" aria-label="Previous day" title="Previous day">‹</button>
            <label class="hr-day-pick" for="hr-day" title="Choose a date">
              <span class="hr-day-label"><span class="hr-day-name" id="hr-day-name"></span><b class="hr-day-text" id="hr-day-text">${esc(dmy(on))}</b></span>
              <svg class="hr-day-cal" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 10h17M8 3v4M16 3v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
              <input class="hr-day-input" id="hr-day" type="date" value="${esc(on)}" min="2000-01-01" max="${esc(today)}" required
                aria-label="Show the attendance of" autocomplete="off"></label>
            <button class="hr-day-step" id="hr-day-next" type="button" aria-label="Next day" title="Next day">›</button>
            <button class="hr-day-today" id="hr-day-today" type="button" hidden>Today</button>
          </span></div>
        <div id="hr-groups"></div>`
      : `<div class="panel"><h3>Start with your team</h3>
          <p class="dim">Add each employee once — salary, weekly off, shift, PF and insurance. Link their TatGold username so they can punch attendance from their own phone.</p>
          <button class="btn" id="hr-first" type="button">Add the first employee</button></div>`}

      ${warnings.length ? `<details class="panel"><summary>Needs attention · ${warnings.length}</summary>
        <ul style="margin:12px 0 0; padding-left:20px">${warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul></details>` : ""}

      <div class="panel"><div class="line"><h3>Leave requests</h3><span class="dim" id="hr-leave-count">…</span></div>
        <div id="hr-leave-list"><p class="dim">Loading…</p></div></div>

      <div class="panel"><div class="line"><h3>Monthly payroll</h3><span class="dim">Draft, then approve</span></div>
        ${records.length ? records.map(p => `<div class="line"><div><b>${esc(p.month)}</b> ${tag(p.status)}
          <div class="dim">${p.lines.length} ${p.lines.length === 1 ? "employee" : "employees"} · ${amount(p.lines.reduce((n, l) => n + Number(l.net), 0))} net</div></div>
          <button class="btn ghost sm" type="button" data-pay="${esc(p.id)}">Open</button></div>`).join("")
        : '<p class="dim">No payroll yet. Run payroll to prepare this month\'s draft.</p>'}</div>

      ${archived.length ? `<details class="panel"><summary>Archived · ${archived.length}</summary>
        ${archived.map(e => `<div class="line"><span>${esc(e.name)}</span>
          <button class="btn ghost sm" type="button" data-edit="${esc(e.id)}">View / restore</button></div>`).join("")}</details>` : ""}`;

    $("#hr-refresh").onclick = () => go("hr");
    $("#hr-add").onclick = () => employeeForm();
    $("#hr-first")?.addEventListener("click", () => employeeForm());
    $("#hr-attendance").onclick = () => attendanceForm(boardDay());   // opens on the day the board shows
    $("#hr-payroll").onclick = () => payrollForm();
    $("#hr-slips").onclick = () => slipForm();
    $("#hr-att-report").onclick = () => attendanceReport();
    $("#hr-ask").onclick = askForm;
    document.querySelectorAll("[data-edit]").forEach(b => { b.onclick = () => employeeForm(b.dataset.edit); });
    document.querySelectorAll("[data-report]").forEach(b => { b.onclick = () => employeeReport(b.dataset.report); });
    document.querySelectorAll("[data-docs]").forEach(b => { b.onclick = () => documentsForm(b.dataset.docs); });
    document.querySelectorAll("[data-photo]").forEach(b => { b.onclick = () => PunchPhotos.view(b.dataset.photo, b.dataset.photoTitle); });
    document.querySelectorAll("[data-pay]").forEach(b => { b.onclick = () => payrollReview(b.dataset.pay); });
    wireDay();
    drawBoard();
    loadLeavePanel();
  }

  const headLine = (active, on) => `${active.length} active ${active.length === 1 ? "employee" : "employees"} · ${dmy(on)} · Admin only`;

  // The day box: ‹ previous day · the date (a calendar on click) · next day › · Today. Wired once per render; choosing a day redraws
  // only the counts and the tiles, so the date box itself is never replaced while someone is typing in it. The date is shown as
  // text (dd/mm/yyyy); the browser's own date box lies over it, unseen, and opens the calendar — iPad, Mac and Windows alike.
  function wireDay() {
    const input = $("#hr-day");
    if (!input) return;
    const show = (iso, focus) => {
      if (!okDay(iso)) return;
      viewDay = iso < C.today() ? iso : null;
      drawBoard();
      if (!focus) return;   // a date chosen in the box: the focus stays there (focusing a date box again opens the iPad's picker)
      const el = $(focus);
      (el && !el.disabled && !el.hidden ? el : $("#hr-day-prev"))?.focus();
    };
    // a click anywhere on the date opens the calendar (Chrome otherwise opens it only from its small calendar icon)
    input.addEventListener("click", () => { try { input.showPicker?.(); } catch { /* an older browser: the box still takes typing */ } });
    input.addEventListener("change", () => show(input.value));
    input.addEventListener("blur", () => { if (input.value !== boardDay()) input.value = boardDay(); });   // a half-typed or later date goes back
    $("#hr-day-prev").onclick = () => show(shiftDay(boardDay(), -1), "#hr-day-prev");
    $("#hr-day-next").onclick = () => show(shiftDay(boardDay(), 1), "#hr-day-next");
    $("#hr-day-today").onclick = () => show(C.today(), "#hr-day-prev");
  }

  function drawBoard() {
    const chips = $("#hr-sum-chips"), groups = $("#hr-groups");
    if (!chips || !groups) return;
    const today = C.today(), on = boardDay(), past = on < today;
    const active = state.employees.filter(e => e.active);
    const counts = { present: 0, late: 0, absent: 0, off: 0 };
    active.forEach(e => { counts[todayMark(e, on).tone]++; });
    const chip = (tone, label) => `<span class="emp-sum emp-sum-${tone}"><i></i>${counts[tone]} ${label}</span>`;
    chips.innerHTML = chip("present", "present") + chip("late", "late") + chip("absent", past ? "absent" : "not in") + chip("off", "off / leave");
    const byBranch = {};
    for (const e of active) (byBranch[e.branch || "Unassigned"] ||= []).push(e);
    groups.innerHTML = Object.keys(byBranch).sort().map(branch => `
        <h4>${esc(branch)} · ${byBranch[branch].length}</h4>
        <div class="employee-kpi-grid">${byBranch[branch].map(e => card(e, on, today)).join("")}</div>`).join("");
    groups.querySelectorAll("[data-employee]").forEach(b => { b.onclick = () => employeeWindow(b.dataset.employee); });

    const input = $("#hr-day");
    if (input.value !== on && document.activeElement !== input) input.value = on;
    input.max = today;
    $("#hr-day-name").textContent = dayName(on, today);
    $("#hr-day-text").textContent = dmy(on);   // shown as dd/mm/yyyy like every date here, whatever date format the browser uses
    $("#hr-day-next").disabled = !past;
    $("#hr-day-today").hidden = !past;
    $("#hr-day-box").classList.toggle("is-past", past);
    $("#hr-summary").setAttribute("aria-label", past ? dmy(on) + " at a glance" : "Today at a glance");
    $("#hr-head-line").textContent = headLine(active, on);
  }

  function employeeWindow(id) {
    const e = findEmployee(id), today = C.today(), on = boardDay();
    const el = dialog(on < today ? e.name + " · " + dmy(on) : e.name, fullCard(e, on, today));
    el.querySelectorAll('[data-edit]').forEach(x => x.onclick = () => { el.close(); employeeForm(e.id); });
    el.querySelectorAll('[data-report]').forEach(x => x.onclick = () => { el.close(); employeeReport(e.id); });
    el.querySelectorAll('[data-docs]').forEach(x => x.onclick = () => { el.close(); documentsForm(e.id); });
    el.querySelectorAll('[data-photo]').forEach(x => x.onclick = () => PunchPhotos.view(x.dataset.photo, x.dataset.photoTitle));
  }

  // A day's mark for the employee tiles: green = in on time, yellow = came late / half day, red = not in (absent on a past day),
  // grey = weekly off, leave or not yet joined. Uses the same shift + grace rules as the punch itself.
  function todayMark(e, on) {
    const past = on < C.today();
    if (e.joined > on) return { tone: "off", label: "Not joined", detail: "Joins " + dmy(e.joined) };
    const row = state.attendance.find(a => a.employeeId === e.id && a.date === on);
    const marked = row?.status || "Not marked", rules = C.rulesFor(e);
    const inTime = row?.checkIn ? C.istTime(row.checkIn) : null, outTime = row?.checkOut ? C.istTime(row.checkOut) : null;
    if (["Paid leave", "Sick leave", "Unpaid leave"].includes(marked)) return { tone: "off", label: marked, detail: past ? "On leave" : "On leave today" };
    if (marked === "Holiday / weekly off" || (!inTime && C.weekday(on) === rules.weeklyOff)) return { tone: "off", label: "Weekly off", detail: rules.weeklyOff + " off" };
    if (inTime) {
      const late = (C.mins(inTime) ?? 0) - (C.mins(rules.shiftIn) ?? 0);
      const punched = "In " + inTime + (outTime ? " · Out " + outTime : past ? " · no punch out" : "");
      if (marked === "Half day") return { tone: "late", label: "Half day", detail: punched };
      if (row?.lateMark === true || late > rules.lateGrace) return { tone: "late", label: "Late " + late + " min", detail: punched + " · shift " + rules.shiftIn };
      return { tone: "present", label: "Present", detail: punched + (late > 0 ? " · " + late + " min within grace" : " · on time") };
    }
    if (marked === "Present") return { tone: "present", label: "Present", detail: "Marked by admin" };
    if (marked === "Half day") return { tone: "late", label: "Half day", detail: "Marked by admin" };
    return { tone: "absent", label: marked === "Absent" || past ? "Absent" : "Not in", detail: (past ? "No punch" : "No punch today") + " · shift " + rules.shiftIn };
  }
  function card(e, on, today = C.today()) {
    const m = todayMark(e, on), l = C.leave(state, e, today.slice(0, 4));   // the leave balance is always today's
    return `<button type="button" class="emp emp-${m.tone}" data-employee="${esc(e.id)}" title="${esc(m.detail)}">
      <span class="emp-avatar"><span class="avatar">${esc(initials(e.name))}</span><i class="emp-dot" aria-hidden="true"></i></span>
      <span class="emp-body"><strong>${esc(e.name)}</strong><small>${esc(e.designation || "Employee")} · ${esc(e.branch || "")}</small></span>
      <span class="emp-status"><b>${esc(m.label)}</b><small>${esc(m.detail)}</small></span>
      <span class="emp-leaves" title="Earned leave left this year">${l.remaining}<small>leaves</small></span>
    </button>`;
  }
  // An employee's window: that day's attendance (on = the board's day) with the facts of today (salary, leave, insurance, KYC).
  function fullCard(e, on, today = C.today()) {
    const past = on < today;
    const l = C.leave(state, e, today.slice(0, 4));
    const verified = C.docs.filter(d => e.documents?.[d]?.status === "Verified").length;
    const row = state.attendance.find(a => a.employeeId === e.id && a.date === on);
    const todayStatus = e.joined > on ? "Not joined" : past ? C.effectiveStatus(state, e, on, today) : C.record(state, e.id, on);
    const onDuty = !past && !!row?.checkIn && !row?.checkOut;
    const rules = C.rulesFor(e);
    return `<article class="card">
      <div class="person">
        <div class="avatar${onDuty ? " on-duty" : ""}" title="${onDuty ? "Punched in — on duty now" : ""}">${esc(initials(e.name))}</div>
        <div class="identity"><h3>${esc(e.name)}</h3><div class="dim">${esc(e.designation || "Employee")}</div></div>
        <button class="btn ghost sm" type="button" data-report="${esc(e.id)}">Report</button>
        <button class="btn ghost sm" type="button" data-edit="${esc(e.id)}">Edit</button>
      </div>
      <div class="facts">
        <div><span>Monthly salary</span><b>${e.salary ? amount(e.salary) : "Not set"}</b></div>
        <div><span>${past ? esc(dmy(on) + " · " + C.weekday(on)) : "Today"}</span><b>${onDuty ? "● " : ""}${esc(todayStatus)}</b></div>
        <div><span>Earned leave · carried forward</span><b>${l.remaining} left of ${l.allowance}</b></div>
        <div><span>Weekly off</span><b>${esc(rules.weeklyOff)}</b></div>
      </div>
      <p class="punch-note">${esc(punchNote(row, past))}</p>
      ${row?.checkIn ? `<div class="photo-links">${[[row.checkInPhoto, "In photo"], [row.checkOutPhoto, "Out photo"]]
        .filter(([p]) => p).map(([p, label]) => `<button class="btn ghost sm" type="button" data-photo="${esc(p)}"
          data-photo-title="${esc(e.name + " · " + label + " · " + dmy(on))}">${label}</button>`).join("")}</div>` : ""}
      <div class="line"><span class="dim">PF</span>${tag(e.pf?.status || "Not set")}</div>
      <div class="line"><span class="dim">Health insurance</span>${tag(C.policyStatus(e.health, today))}</div>
      <div class="line"><span class="dim">Personal accident</span>${tag(C.policyStatus(e.accident, today))}</div>
      <div class="card-footer"><span class="dim">KYC ${verified} of ${C.docs.length} verified</span>
        <button class="btn ghost sm" type="button" data-docs="${esc(e.id)}">Documents</button></div>
    </article>`;
  }

  // ---------------------------------------------------------------- leave approvals
  async function loadLeavePanel() {
    const list = $("#hr-leave-list"), count = $("#hr-leave-count");
    if (!list) return;
    const { data, error } = await sb.rpc("hr_leave_admin_list", { p_status: null });
    if (error) { count.textContent = ""; list.innerHTML = `<p class="dim">Could not load leave requests: ${esc(error.message)}</p>`; return; }
    const pending = (data || []).filter(r => r.status === "PENDING");
    const decided = (data || []).filter(r => r.status !== "PENDING").slice(0, 10);
    count.textContent = pending.length ? `${pending.length} waiting` : "Nothing waiting";
    const row = r => `<div class="line"><div><b>${esc(r.employeeName || "—")}</b> ${tag(r.type === "PAID" ? "Paid leave" : r.type === "SICK" ? "Sick leave" : "Unpaid leave")}
      <div class="dim">${dmy(r.from)}${r.from !== r.to ? " – " + dmy(r.to) : ""}${r.reason ? " · " + esc(r.reason) : ""}</div></div>
      ${r.status === "PENDING" ? `<span class="row"><button class="btn ghost sm" type="button" data-reject="${esc(r.id)}">Reject</button>
        <button class="btn sm" type="button" data-approve="${esc(r.id)}">Approve</button></span>`
      : `<span>${tag(r.status)}</span>`}</div>`;
    list.innerHTML = (pending.length ? pending.map(row).join("") : '<p class="dim">No leave applications waiting.</p>') +
      (decided.length ? `<details style="margin-top:10px"><summary class="dim">Recent decisions</summary>${decided.map(row).join("")}</details>` : "");
    list.querySelectorAll("[data-approve]").forEach(b => { b.onclick = () => decideLeave(b, b.dataset.approve, true); });
    list.querySelectorAll("[data-reject]").forEach(b => { b.onclick = () => decideLeave(b, b.dataset.reject, false); });
  }
  async function decideLeave(button, id, approve) {
    const note = approve ? null : (prompt("Reason for rejecting (optional):") || null);
    button.disabled = true;
    const { error } = await sb.rpc("hr_leave_decide", { p_id: id, p_approve: approve, p_note: note });
    if (error) { alert(error.message); button.disabled = false; return; }
    await open();   // approved leave changes attendance, so reload everything
  }

  // ---------------------------------------------------------------- employee report
  function employeeReport(id) {
    const e = findEmployee(id);
    const el = dialog("Report · " + e.name, `<label for="rep-month">Month<select class="input" id="rep-month"></select></label><div id="rep-body"></div>`);
    const monthSel = el.querySelector("#rep-month");
    const [cy, cm] = C.today().split("-").map(Number), months = [];
    for (let i = 0; i < 6; i++) { const d = new Date(Date.UTC(cy, cm - 1 - i, 1)); months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`); }
    monthSel.innerHTML = months.filter(m => m >= e.joined.slice(0, 7)).map(m => `<option value="${m}">${m}</option>`).join("");
    function draw() {
      const month = monthSel.value, isCurrent = month === C.today().slice(0, 7);
      const r = C.monthToDate(state, e, month, isCurrent ? C.today() : C.monthDates(month).slice(-1)[0]);
      const rows = [["Present", r.counts.Present], ["Half day", r.counts["Half day"]], ["Paid leave", r.counts["Paid leave"]], ["Sick leave", r.counts["Sick leave"]],
        ["Unpaid leave", r.counts["Unpaid leave"]], ["Absent", r.counts.Absent],
        ["Weekly off", r.counts["Holiday / weekly off"]], ["Not marked", r.counts["Not marked"]]];
      el.querySelector("#rep-body").innerHTML = `
        <div class="facts" style="margin-top:14px">${rows.map(([k, v]) => `<div><span>${k}</span><b>${v || 0}</b></div>`).join("")}</div>
        <h4>${isCurrent ? "Earned so far this month" : "Salary for the month"}</h4>
        ${e.salary ? `<div class="facts">
            <div><span>Days counted</span><b>${r.daysElapsed} of ${r.calendarDays}</b></div>
            <div><span>Gross</span><b>${amount(r.grossSoFar)}</b></div>
            <div><span>Late marks / half-day deductions</span><b>${r.lateMarks} / ${r.lateDeductionDays}</b></div><div><span>Overtime (${r.overtimeHours} hours)</span><b>${amount(r.overtimePay)}</b></div><div><span>Loss of pay</span><b>${amount(r.lossOfPaySoFar)}</b></div>
            <div><span>Approx. net before PF</span><b>${amount(r.approxNetSoFar)}</b></div></div>
          <p class="note">Employee PF (${amount(e.pf?.employeeAmount || 0)} a month) comes off once at payroll, not day by day. Days that have not happened yet are excluded.${
            r.autoAbsentDays ? ` ${r.autoAbsentDays} day${r.autoAbsentDays === 1 ? "" : "s"} counted Absent automatically — no punch, no leave, nothing marked.` : ""}</p>`
        : `<p class="dim">Set a monthly salary in Edit to see earnings.</p>`}`;
    }
    monthSel.onchange = draw; draw();
  }

  // ---------------------------------------------------------------- add / edit employee
  async function employeeForm(id) {
    const loginResult = await sb.rpc("hr_login_options");
    if (loginResult.error) throw loginResult.error;
    const logins = loginResult.data || [];
    const e = clone(id ? findEmployee(id) : newEmployee());
    const rules = C.rulesFor(e);
    const policy = (key, title) => `<h4>${title}</h4><div class="fields">
      ${picker(key + "Status", "Status", ["Not set", "Pending", "Active", "Not enrolled"], e[key]?.status || "Not set")}
      ${field(key + "Expiry", "Cover ends", e[key]?.expiry || "", "date")}
      ${field(key + "Provider", "Insurer", e[key]?.provider || "", "text", 'maxlength="100"')}
      ${field(key + "Number", "Policy number", e[key]?.policyNumber || "", "text", 'maxlength="100"')}</div>`;

    const el = dialog(id ? "Edit employee" : "Add employee", `<form id="emp-form">
      <div class="fields">
        ${field("name", "Full name", e.name, "text", 'required maxlength="100"')}
        ${field("designation", "Designation", e.designation, "text", 'maxlength="100"')}
        ${picker("branch", "Shop", C.branchOptions(e.branch), e.branch || C.branches[0])}
        ${field("joined", "Joining date", e.joined, "date", "required")}
        ${field("salary", "Monthly gross salary (₹)", e.salary ?? "", "number", 'min="0" max="10000000" step="0.01" placeholder="Not set"')}
        <p class="note">Earned leave: 2 per completed month, carried forward. Sick leave: 3 paid days per year.</p>
        ${picker("active", "Status", ["Active", "Archived"], e.active ? "Active" : "Archived")}
      </div>

      <h4>Sign-in</h4>
      <p class="note">Link an existing login, or enter a new username and password below. New logins can use only attendance and their own leave. Leave blank for manual attendance.</p>
      <div class="fields">
        ${`<label>TatGold login<select class="input" name="email"><option value="">Not linked</option>${logins.map(u=>`<option value="${esc(u.email)}" ${u.email===e.email?"selected":""}>${esc(u.username)} · ${esc(u.fullName)}</option>`).join("")}</select></label>`}
        ${field("newUsername", "New username", "", "text", 'autocomplete="off" maxlength="40"')}
        ${field("newPassword", "New password", "", "password", 'autocomplete="new-password" minlength="8" maxlength="72"')}
        ${field("mobile", "Mobile", e.mobile || "", "tel", 'maxlength="20"')}
      </div>

      <h4>Personal and family details</h4>
      <div class="fields">
        ${field("birthday", "Birthday", e.birthday || "", "date")}
        ${field("anniversary", "Anniversary", e.anniversary || "", "date")}
        ${field("familyName", "Family member name", e.familyName || "", "text", 'maxlength="100"')}
        ${field("familyRelation", "Relationship", e.familyRelation || "", "text", 'maxlength="60"')}
        ${field("familyMobile", "Family mobile number", e.familyMobile || "", "tel", 'maxlength="20"')}
      </div>
      <p class="note">Attach Aadhaar, PAN, cancelled cheque and family Aadhaar using Documents on the employee card.</p>
      <h4>Attendance rules</h4>
      <p class="note">One fixed weekly off per employee, taken on that day only — never shifted. Three late marks in a calendar month deduct half a day. Afternoon arrival from 3 PM or leaving before shift end counts as half day. Full hours after 8 PM earn overtime at 2×; hourly pay uses an 11-hour day.</p>
      <div class="fields">
        ${picker("weeklyOff", "Weekly off", C.WEEKDAYS, rules.weeklyOff)}
        ${field("shiftIn", "Shift starts", rules.shiftIn, "time", "required")}
        ${field("shiftOut", "Shift ends", rules.shiftOut, "time", "required")}
        ${field("lateGrace", "Late grace (minutes)", rules.lateGrace, "number", 'required min="0" max="180" step="1"')}
      </div>

      <h4>Provident fund</h4>
      <p class="note">Fixed monthly amounts, deducted once at payroll. PF eligibility and rates are decided outside this app.</p>
      <div class="fields">
        ${picker("pfStatus", "PF status", ["To review", "Not applicable", "Existing member", "Voluntary", "Active"], e.pf?.status || "To review")}
        ${field("employeePF", "Employee PF per month (₹)", e.pf?.employeeAmount ?? 0, "number", 'required min="0" max="1000000" step="0.01"')}
        ${field("employerPF", "Employer PF per month (₹)", e.pf?.employerAmount ?? 0, "number", 'required min="0" max="1000000" step="0.01"')}
      </div>

      ${policy("health", "Health insurance · company paid")}
      ${policy("accident", "Personal accident insurance · company paid")}

      <p class="note">Archiving keeps every past record and leaves the employee out of new payroll drafts.</p>
      <button class="btn save" type="submit">Save employee</button></form>`);

    el.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      run(el, async () => {
        e.name = f.get("name").trim();
        if (!e.name) throw new Error("Enter the employee's name.");
        e.designation = f.get("designation").trim();
        e.branch = f.get("branch");
        e.joined = f.get("joined");
        if (!C.validDate(e.joined)) throw new Error("Choose a valid joining date.");
        e.salary = f.get("salary") === "" ? null : Number(f.get("salary"));
        e.leaveAllowance = 24;
        e.active = f.get("active") === "Active";
        e.email = f.get("email").trim().toLowerCase();
        e.mobile = f.get("mobile").trim();
        for (const key of ["birthday", "anniversary", "familyName", "familyRelation", "familyMobile"]) e[key] = String(f.get(key) || "").trim();
        for (const key of ["birthday", "anniversary"]) if (e[key] && (!C.validDate(e[key]) || e[key] > C.today())) throw new Error("Choose a valid past " + key + " date.");
        if (e.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.email)) throw new Error("Check the sign-in e-mail.");
        e.weeklyOff = f.get("weeklyOff"); e.shiftIn = f.get("shiftIn"); e.shiftOut = f.get("shiftOut");
        e.lateGrace = Number(f.get("lateGrace"));
        if (!C.WEEKDAYS.includes(e.weeklyOff) || C.mins(e.shiftIn) == null || C.mins(e.shiftOut) == null || !(e.lateGrace >= 0))
          throw new Error("Check the weekly off, shift times and grace minutes.");
        if (C.mins(e.shiftOut) <= C.mins(e.shiftIn)) throw new Error("Shift end must be after shift start.");
        e.pf = { status: f.get("pfStatus"), employeeAmount: Number(f.get("employeePF")), employerAmount: Number(f.get("employerPF")) };
        if (e.pf.status === "Not applicable" && (e.pf.employeeAmount || e.pf.employerAmount))
          throw new Error("Set both PF amounts to zero when PF does not apply.");
        for (const key of ["health", "accident"]) {
          e[key] = { status: f.get(key + "Status"), expiry: f.get(key + "Expiry"),
            provider: f.get(key + "Provider").trim(), policyNumber: f.get(key + "Number").trim() };
          if (e[key].status === "Active" && !C.validDate(e[key].expiry)) throw new Error("Set the cover end date for active insurance.");
        }
        const next = clone(state), index = next.employees.findIndex(x => x.id === e.id);
        if (index < 0) next.employees.push(e); else next.employees[index] = e;
        const username = String(f.get("newUsername") || "").trim();
        const password = String(f.get("newPassword") || "");
        if (username || password) {
          if (e.email) throw new Error("Choose Not linked to create a new login, or clear the new username/password to keep the existing login.");
          if (!username || password.length < 8) throw new Error("Enter a username and password of at least 8 characters.");
          const {data,error}=await sb.rpc("hr_employee_create_login",{p_state:next,p_version:version,p_employee_id:e.id,p_username:username,p_password:password});
          if(error) throw new Error(error.message);
          state=data.state;version=Number(data.version);render();
        } else await save(next, id ? "Employee updated: " + e.name : "Employee added: " + e.name);
        el.close();
      });
    };
  }

  // ---------------------------------------------------------------- attendance by hand
  function attendanceForm(date = C.today()) {
    if (window.me?.canManualAttendance === false) return;
    const el = dialog("Attendance", `
      ${field("attDate", "Date", date, "date", `required max="${C.today()}"`)}
      <p class="note">Employees punch with a photo; the rules are applied automatically at that moment. Use this to correct a day or to mark someone who does not use the app. Absent and unpaid leave cost a full day, a half day costs half. Recorded punch times and photos are kept whatever you set here.</p>
      <p class="note"><button class="btn ghost sm" type="button" id="att-apply-rules">Fill in what the rules say</button></p>
      <form id="att-form"><div id="att-list"></div><button class="btn save" type="submit">Save attendance</button></form>`);
    const dateInput = el.querySelector("#f-attDate");

    function draw() {
      const selected = dateInput.value;
      el.querySelector("#att-list").innerHTML = state.employees
        .filter(e => e.active && e.joined <= selected)
        .map(e => {
          const row = state.attendance.find(a => a.employeeId === e.id && a.date === selected);
          const suggestion = C.dayStatus(e, selected, C.istTime(row?.checkIn), C.istTime(row?.checkOut));
          const options = row?.checkIn ? C.statuses.filter(s => s !== "Not marked") : C.statuses;
          return `<div class="attendance-entry">
            <label><span class="attendance-person">${esc(e.name)}
              <small>${esc(punchNote(row, selected < C.today()))}</small>
              <small class="dim">Rule: ${esc(suggestion.status)} — ${esc(suggestion.note)}</small></span>
              <select class="input" aria-label="${esc(e.name)}" name="${esc(e.id)}">${option(options, C.record(state, e.id, selected))}</select></label>
            <div class="photo-links" style="margin-top:8px">${[[row?.checkInPhoto, "In photo"], [row?.checkOutPhoto, "Out photo"]]
              .filter(([p]) => p).map(([p, label]) => `<button class="btn ghost sm" type="button" data-photo="${esc(p)}"
                data-photo-title="${esc(e.name + " · " + label)}">${label}</button>`).join("")}</div>
          </div>`;
        }).join("") || '<p class="dim">Nobody had joined by this date.</p>';
    }
    el.querySelector("#att-list").addEventListener("click", event => {
      const button = event.target.closest("[data-photo]");
      if (button) PunchPhotos.view(button.dataset.photo, button.dataset.photoTitle);
    });
    dateInput.onchange = draw; draw();

    el.querySelector("#att-apply-rules").onclick = () => {
      const selected = dateInput.value;
      state.employees.filter(e => e.active && e.joined <= selected).forEach(e => {
        const row = state.attendance.find(a => a.employeeId === e.id && a.date === selected);
        const suggestion = C.dayStatus(e, selected, C.istTime(row?.checkIn), C.istTime(row?.checkOut));
        const select = el.querySelector(`select[name="${e.id}"]`);
        if (select && suggestion.status !== "Not marked" && [...select.options].some(o => o.value === suggestion.status))
          select.value = suggestion.status;
      });
    };

    el.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const date = dateInput.value, values = [...new FormData(event.currentTarget)];
      run(el, async () => {
        if (!C.validDate(date) || date > C.today()) throw new Error("Choose today or an earlier date.");
        if (!values.length) throw new Error("Nobody to mark on this date.");
        const ids = new Set(values.map(([id]) => id));
        const next = clone(state);
        next.attendance = next.attendance.filter(a => a.date !== date || !ids.has(a.employeeId));
        for (const [employeeId, status] of values) if (status !== "Not marked") {
          const existing = state.attendance.find(a => a.employeeId === employeeId && a.date === date);
          next.attendance.push({ ...existing, employeeId, date, status,
            source: "Set by Admin", reviewedAt: new Date().toISOString(), reviewedBy: me.email });
        }
        await save(next, "Attendance saved for " + date);
        el.close();
      });
    };
  }

  // ---------------------------------------------------------------- documents
  function documentsForm(id) {
    const employee = findEmployee(id);
    const el = dialog("Documents · " + employee.name, `
      <p class="note">Files live in a private folder only Admin can open. "Received" and "Verified" are separate — verifying is your own check. PDF, JPEG or PNG up to 5 MB.</p>
      <form id="doc-form">${C.docs.map((d, i) => `<section style="margin-bottom:16px"><b>${d}</b>
        <div class="fields" style="margin-top:8px">
          ${picker("doc" + i, "Status", ["Missing", "Received", "Verified"], employee.documents?.[d]?.status || "Missing")}
          <label for="file${i}">Attach or replace<input class="input" id="file${i}" name="file${i}" type="file" accept="application/pdf,image/jpeg,image/png"></label>
        </div>
        ${employee.documents?.[d]?.file ? `<div class="line"><span class="dim">${esc(employee.documents[d].file.name)}</span>
          <button class="btn ghost sm" type="button" data-open="${i}">Open</button></div>` : ""}</section>`).join("")}
      <p class="note">A document held on paper can be tracked here without uploading anything.</p>
      <button class="btn save" type="submit">Save documents</button></form>`);

    el.querySelectorAll("[data-open]").forEach(b => {
      b.onclick = () => run(el, async () => {
        const file = employee.documents[C.docs[Number(b.dataset.open)]].file;
        const { data, error } = await sb.storage.from("hr-documents").createSignedUrl(file.path, 60);
        if (error) throw error;
        const link = document.createElement("a");
        link.href = data.signedUrl; link.target = "_blank"; link.rel = "noopener noreferrer"; link.click();
      });
    });

    el.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      run(el, async () => {
        const next = clone(state), e = next.employees.find(x => x.id === id);
        for (let i = 0; i < C.docs.length; i++) {
          const file = f.get("file" + i), d = C.docs[i];
          if (file?.size && (!/^(application\/pdf|image\/(jpeg|png))$/.test(file.type) || file.size > 5 * 1024 * 1024))
            throw new Error("Use a PDF, JPEG or PNG up to 5 MB.");
          if (f.get("doc" + i) === "Missing" && (file?.size || e.documents?.[d]?.file))
            throw new Error(`Choose Received or Verified for the attached ${d}.`);
        }
        e.documents = e.documents || {};
        for (let i = 0; i < C.docs.length; i++) {
          const d = C.docs[i], file = f.get("file" + i);
          e.documents[d] = { ...(e.documents[d] || {}), status: f.get("doc" + i) };
          if (file?.size) {
            const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[file.type];
            const path = `${id}/${crypto.randomUUID()}.${extension}`;
            const { error } = await sb.storage.from("hr-documents").upload(path, file, { upsert: false, contentType: file.type });
            if (error) throw error;
            e.documents[d].file = { name: file.name, path, uploadedAt: new Date().toISOString() };
          }
        }
        await save(next, "Documents updated for " + employee.name);
        el.close();
      });
    };
  }

  // ---------------------------------------------------------------- payroll
  const payrollTable = lines => `<div class="table"><table><thead><tr>
      <th>Employee</th><th class="num">Days</th><th class="num">Unpaid</th><th class="num">Gross ₹</th>
      <th class="num">Loss of pay ₹</th><th class="num">Late marks</th><th class="num">OT hours</th><th class="num">OT ₹</th><th class="num">PF ₹</th><th class="num">Net ₹</th></tr></thead><tbody>
      ${lines.map(l => `<tr><td>${esc(l.name)}<div class="dim">${esc(l.branch || "")}</div></td>
        <td class="num">${l.eligibleDays}/${l.calendarDays}</td><td class="num">${l.unpaidDays}</td>
        <td class="num">${amount(l.gross)}</td><td class="num">${amount(l.lossOfPay)}</td>
        <td class="num">${l.lateMarks||0}</td><td class="num">${l.overtimeHours||0}</td><td class="num">${amount(l.overtimePay||0)}</td><td class="num">${amount(l.pf)}</td><td class="num"><b>${amount(l.net)}</b></td></tr>`).join("")}
    </tbody></table></div>`;

  function payrollForm() {
    const el = dialog("Run monthly payroll", `
      ${field("month", "Month", C.today().slice(0, 7), "month", 'required min="2000-01" max="2100-12"')}
      <p class="note">Calendar-day basis. Joining dates prorate the salary. Weekly offs, holidays and paid leave are paid. A working day that has passed with no punch, no approved leave and nothing marked is treated as Absent and its pay is cut — you do not have to mark it. Employee PF is the full monthly amount; employer PF and insurance are company cost, not deductions.</p>
      <div id="pay-preview"><p class="dim">Loading…</p></div>
      <label class="check"><input type="checkbox" id="pay-confirm">
        <span>I have reviewed the attendance, the unpaid days and the PF amounts, including anything counted Absent automatically.</span></label>
      <button class="btn save" id="pay-draft" type="button" disabled>Save payroll draft</button>`, true);

    async function preview() {
      const box = el.querySelector("#pay-preview");
      el.querySelector("#hr-error").hidden = true;
      el.querySelector("#pay-confirm").checked = false;
      el.querySelector("#pay-draft").disabled = true;
      box.innerHTML = '<p class="dim">Working it out…</p>';
      const month = el.querySelector("#f-month").value;
      if (state.payroll.some(p => p.month === month && p.status !== "Rejected")) {
        box.innerHTML = ""; showError(el, new Error("This month already has a payroll. Close this and open it under Monthly payroll."));
        return;
      }
      const { data, error } = await sb.rpc("hr_payroll_preview", { p_month: month });
      if (error) { box.innerHTML = ""; showError(el, error); return; }
      const autoAbsent = data.lines.reduce((n, l) => n + Number(l.autoAbsentDays), 0);
      const unmarked = data.lines.reduce((n, l) => n + Number(l.unmarkedDays), 0);
      box.innerHTML = payrollTable(data.lines) +
        `<div class="line"><b>Total net ${amount(data.totalNet)}</b><span class="dim">Employer PF ${amount(data.totalEmployerPF)}</span></div>
         ${autoAbsent ? `<p class="notice">${autoAbsent} employee-day${autoAbsent === 1 ? "" : "s"} had no punch, no leave and nothing marked, so ${autoAbsent === 1 ? "it is" : "they are"} counted Absent and unpaid. Correct them in Attendance first if that is wrong.</p>` : ""}
         ${unmarked ? `<p class="notice">This month is not over: ${unmarked} employee-day${unmarked === 1 ? " has" : "s have"} not happened yet. Nothing is deducted for ${unmarked === 1 ? "it" : "them"}, so the gross shown is the whole month's salary.</p>` : ""}`;
      el.querySelector("#pay-draft").disabled = false;
    }
    el.querySelector("#f-month").onchange = preview;
    preview();

    el.querySelector("#pay-draft").onclick = () => {
      const month = el.querySelector("#f-month").value;
      const confirmed = el.querySelector("#pay-confirm").checked;
      run(el, async () => {
        if (!confirmed) throw new Error("Review the figures and tick the confirmation first.");
        const { data, error } = await sb.rpc("hr_payroll_draft", { p_month: month });
        if (error) throw error;
        await open();
        el.close();
        payrollReview(data.id);
      });
    };
  }

  function payrollReview(id) {
    const p = state.payroll.find(x => x.id === id);
    const el = dialog("Payroll · " + p.month, `
      <p>${tag(p.status)} <span class="dim">${p.status === "Approved" ? "Approved by " + esc(p.approvedBy || "Admin")
        : "Prepared by " + esc(p.createdBy || "Admin")}</span></p>
      ${payrollTable(p.lines)}
      <div class="line"><b>Total net ${amount(p.lines.reduce((n, l) => n + Number(l.net), 0))}</b>
        <span class="dim">Employer PF ${amount(p.lines.reduce((n, l) => n + Number(l.employerPF), 0))}</span></div>
      <p class="note">Approving records the salary figures and locks this month's attendance and leave. It does not send any payment — bank transfer and PF remittance stay separate.</p>
      ${p.status === "Draft" ? `
        <label class="check"><input type="checkbox" id="approve-confirm"><span>I have reviewed this month for every employee.</span></label>
        <div class="row"><button class="btn" id="pay-approve" type="button">Approve payroll</button>
          <button class="btn ghost" id="pay-reject" type="button">Reject draft</button></div>` : ""}
      ${p.status === "Approved" ? `<div class="row" style="margin-top:16px">
          <button class="btn ghost" id="pay-csv" type="button">Download register (CSV)</button>
          ${p.lines.map((l, i) => `<button class="btn ghost sm" type="button" data-slip="${i}">Payslip · ${esc(l.name)}</button>`).join("")}
        </div>` : ""}`, true);

    el.querySelector("#pay-approve")?.addEventListener("click", () => run(el, async () => {
      if (!el.querySelector("#approve-confirm").checked) throw new Error("Tick the confirmation to approve.");
      const { error } = await sb.rpc("hr_payroll_approve", { p_id: id });
      if (error) throw error;
      await open(); el.close(); payrollReview(id);
    }));
    el.querySelector("#pay-reject")?.addEventListener("click", () => run(el, async () => {
      const { error } = await sb.rpc("hr_payroll_reject", { p_id: id });
      if (error) throw error;
      await open(); el.close();
    }));
    el.querySelector("#pay-csv")?.addEventListener("click", () => downloadRegister(p));
    el.querySelectorAll("[data-slip]").forEach(b => { b.onclick = () => slipForm(p.month, p.lines[Number(b.dataset.slip)].employeeId); });
  }

  function downloadRegister(p) {
    // A leading =, +, - or @ would be read as a formula by Excel, so quote those cells.
    const cell = v => '"' + String(typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" + v : v).replace(/"/g, '""') + '"';
    const rows = [["Month", "Employee", "Shop", "Designation", "Monthly salary", "Eligible days", "Calendar days",
      "Unpaid days", "Gross", "Loss of pay", "Employee PF", "Net", "Employer PF", "Late marks", "Late deduction days", "Overtime hours", "Overtime pay", "Status"],
      ...p.lines.map(l => [p.month, l.name, l.branch || "", l.designation || "", l.monthlySalary, l.eligibleDays,
        l.calendarDays, l.unpaidDays, l.gross, l.lossOfPay, l.pf, l.net, l.employerPF, l.lateMarks||0, l.lateDeductionDays||0, l.overtimeHours||0, l.overtimePay||0, p.status])];
    const blob = new Blob(["﻿" + rows.map(r => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = `AD-payroll-${p.month}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---------------------------------------------------------------- salary slip and attendance report (r349)
  // 31 Dec 2026, "hr kpi la salary slip and attdance report manager la genrate karta yeil asa kara": both are made straight from the
  // HR screen, by every login that opens it (owner and managers). They only read. The PDF / Excel is drawn by the ERP page.
  const monthLabel = m => new Date(m + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  function monthOptions(selected) {
    const first = state.employees.map(e => e.joined).filter(Boolean).sort()[0]?.slice(0, 7) || "", [y, m] = C.today().split("-").map(Number);
    const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)).filter((x, i) => !i || x >= first);
    if (selected && !months.includes(selected)) months.push(selected);
    return months.map(x => `<option value="${x}"${x === selected ? " selected" : ""}>${monthLabel(x)}</option>`).join("");
  }
  const reportButtons = excel => `<div class="row" style="margin-top:14px"><button class="btn" type="button" data-doc="pdf" disabled>PDF</button>
    <button class="btn ghost" type="button" data-doc="print" disabled>Print</button>${excel ? '<button class="btn ghost" type="button" data-doc="xlsx" disabled>Excel</button>' : ""}</div>`;
  const makeDocument = (kind, data, format) => {
    if (typeof sb.document !== "function") throw new Error("Refresh the page once, then try again.");
    return sb.document(kind, data, format);
  };

  function slipForm(month, employeeId) {
    // the month being paid: the running month from the 25th on, before that the month that has ended
    const today = C.today(), start = month || (today.slice(8) >= "25" ? today : shiftDay(today.slice(0, 8) + "01", -1)).slice(0, 7);
    const el = dialog("Salary slip", `<div class="fields">
        <label for="slip-month">Month<select class="input" id="slip-month">${monthOptions(start)}</select></label>
        <label for="slip-emp">Employee<select class="input" id="slip-emp"></select></label></div>
      ${reportButtons(false)}<div id="slip-body"></div>`, true);
    const monthSel = el.querySelector("#slip-month"), empSel = el.querySelector("#slip-emp"), body = el.querySelector("#slip-body"), buttons = el.querySelectorAll("[data-doc]");
    let pay = null, turn = 0;
    const chosen = () => pay.lines.filter(l => !empSel.value || l.employeeId === empSel.value);
    function draw() {
      body.innerHTML = `<p style="margin-top:14px">${tag(pay.approved ? "Approved" : "Draft")} <span class="dim">${pay.approved
          ? `Approved by ${esc(String(pay.approvedBy || "Admin").split("@")[0])} on ${dmy(pay.approvedOn)}` : "Payroll not approved yet"}</span></p>
        ${pay.approved ? "" : `<p class="notice">${esc(monthLabel(pay.month))} is not approved, so the slip prints DRAFT across the page. For the final slip, approve the month under Run payroll first.</p>`}
        ${payrollTable(chosen())}`;
    }
    async function load() {
      const mine = ++turn, m = monthSel.value, keep = pay ? empSel.value : employeeId || "";
      buttons.forEach(b => { b.disabled = true; }); el.querySelector("#hr-error").hidden = true;
      body.innerHTML = '<p class="dim" style="margin-top:14px">Working it out…</p>';
      const p = state.payroll.find(x => x.month === m && x.status === "Approved");
      let next = p && { month: m, approved: true, approvedBy: p.approvedBy, approvedOn: istDay(p.approvedAt), on: istDay(p.approvedAt), lines: p.lines };
      if (!next) {   // the server works the salary out exactly as Run payroll does; nothing is saved
        const { data, error } = await sb.rpc("hr_payroll_preview", { p_month: m });
        if (mine !== turn || !el.isConnected) return;
        if (error) { body.innerHTML = ""; showError(el, error); return; }
        next = { month: m, approved: false, on: data.computedOn, lines: data.lines };
      }
      pay = next;
      empSel.innerHTML = `<option value="">All employees · ${pay.lines.length}</option>` + pay.lines.map(l => `<option value="${esc(l.employeeId)}">${esc(l.name)}</option>`).join("");
      empSel.value = pay.lines.some(l => l.employeeId === keep) ? keep : "";
      draw(); buttons.forEach(b => { b.disabled = false; });
    }
    monthSel.onchange = load; empSel.onchange = () => { if (pay) draw(); };
    buttons.forEach(b => { b.onclick = () => run(el, () => makeDocument("slips", { month: pay.month, approved: pay.approved, approvedBy: pay.approvedBy, approvedOn: pay.approvedOn,
      lines: chosen().map(l => slipLine(l, pay)) }, b.dataset.doc)); });
    load();
  }
  const istDay = value => value ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value)) : "";
  // The days printed on a slip are counted from the attendance; when an employee's weekly off or joining date was changed after the
  // approval they can differ from the approved salary — then they are left out, never printed against figures they do not explain.
  function slipLine(l, pay) {
    const e = findEmployee(l.employeeId); if (!e) return l;
    const r = C.countDays(state, e, C.monthDates(pay.month).filter(d => d >= e.joined), pay.on), c = r.counts;
    const same = r.unpaidDays + Number(l.lateDeductionDays || 0) === Number(l.unpaidDays);
    return { ...l, joined: e.joined, days: same ? [["Present", c.Present], ["Half day", c["Half day"]], ["Leave", c["Paid leave"] + c["Sick leave"] + c["Unpaid leave"]], ["Weekly off", c["Holiday / weekly off"]], ["Absent", c.Absent]] : undefined };
  }

  const MARK = { Present: "P", "Half day": "H", Absent: "A", "Paid leave": "PL", "Sick leave": "SL", "Unpaid leave": "UL", "Holiday / weekly off": "W" };
  // One employee's month up to `upto`. A late mark is the payroll's own (three = half a day). Today counts only once it is marked.
  function monthOf(e, month, upto) {
    const today = C.today(), totals = { present: 0, late: 0, half: 0, absent: 0, leave: 0, off: 0, unpaid: 0 };
    const days = C.monthDates(month).map(date => {
      const row = state.attendance.find(a => a.employeeId === e.id && a.date === date);
      let status = date < e.joined || date > upto ? "" : C.effectiveStatus(state, e, date, upto);
      if (date === today && status === "Absent" && C.record(state, e.id, date) === "Not marked") status = "";
      const late = status === "Present" && row?.lateMark === true && Number(row.policyVersion) === 2;
      if (status === "Present") totals.present++; else if (status === "Half day") totals.half++; else if (status === "Absent") totals.absent++;
      else if (status === "Holiday / weekly off") totals.off++; else if (/leave$/.test(status)) totals.leave++;
      if (late) totals.late++;
      totals.unpaid += status === "Absent" || status === "Unpaid leave" ? 1 : status === "Half day" ? 0.5 : 0;
      const minutes = row?.checkIn && row?.checkOut ? Math.max(0, Math.round((new Date(row.checkOut) - new Date(row.checkIn)) / 60000)) : null;
      return { date, day: C.weekday(date), status, late, mark: late ? "L" : MARK[status] || "", in: C.istTime(row?.checkIn) || "", out: C.istTime(row?.checkOut) || "", hours: minutes == null ? "" : C.hhmm(minutes) };
    });
    const adj = C.payAdjustments(state, e, month + "-01", upto);
    totals.unpaid += adj.lateDeductionDays;
    return { days, totals, overtimeHours: adj.overtimeHours };
  }

  function attendanceReport() {
    const el = dialog("Attendance report", `<div class="fields">
        <label for="ar-month">Month<select class="input" id="ar-month">${monthOptions(boardDay().slice(0, 7))}</select></label>
        <label for="ar-shop">Shop<select class="input" id="ar-shop"></select></label>
        <label for="ar-emp">Employee<select class="input" id="ar-emp"></select></label></div>
      ${reportButtons(true)}<div id="ar-body"></div>`, true);
    const monthSel = el.querySelector("#ar-month"), shopSel = el.querySelector("#ar-shop"), empSel = el.querySelector("#ar-emp"), buttons = el.querySelectorAll("[data-doc]");
    const shopOf = e => e.branch || "Unassigned", upto = () => { const last = C.monthDates(monthSel.value).slice(-1)[0], t = C.today(); return last < t ? last : t; };
    // everyone employed that month; an archived employee only when the month holds his attendance
    const staff = () => state.employees.filter(e => e.joined <= upto() && (e.active || state.attendance.some(a => a.employeeId === e.id && a.date.startsWith(monthSel.value))))
      .sort((a, b) => shopOf(a).localeCompare(shopOf(b)) || a.name.localeCompare(b.name));
    const inShop = () => staff().filter(e => !shopSel.value || shopOf(e) === shopSel.value);
    const fill = (select, all, list) => { const keep = select.value; select.innerHTML = `<option value="">${all}</option>` + list.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join(""); select.value = list.some(([v]) => v === keep) ? keep : ""; };
    let kind = "sheet", data = null;
    function draw() {
      fill(shopSel, "All shops", [...new Set(staff().map(shopOf))].map(s => [s, s]));
      fill(empSel, "All employees", inShop().map(e => [e.id, e.name]));
      const month = monthSel.value, end = upto(), one = empSel.value && findEmployee(empSel.value), list = one ? [one] : inShop(), figures = list.map(e => monthOf(e, month, end));
      const box = el.querySelector("#ar-body");
      buttons.forEach(b => { b.disabled = !list.length; });
      if (!list.length) { data = null; box.innerHTML = '<p class="dim" style="margin-top:14px">Nobody was employed in this month.</p>'; return; }
      const t = f => f.totals;
      if (one) {
        const f = figures[0]; kind = "days";
        data = { month, upto: end, name: one.name, designation: one.designation, branch: one.branch, totals: f.totals, overtimeHours: f.overtimeHours,
          rows: f.days.filter(d => d.date >= one.joined && d.date <= end).map(d => ({ ...d, status: d.status || "Not marked" })) };
        box.innerHTML = `<p class="dim" style="margin-top:14px">Present ${t(f).present} · late ${t(f).late} · half day ${t(f).half} · absent ${t(f).absent} · leave ${t(f).leave} · weekly off ${t(f).off} · <b>unpaid days ${t(f).unpaid}</b></p>
          <div class="table"><table><thead><tr><th>Date</th><th>Day</th><th>In</th><th>Out</th><th>Hours</th><th>Status</th></tr></thead><tbody>
          ${data.rows.map(d => `<tr><td>${dmy(d.date)}</td><td>${d.day}</td><td>${d.in || "–"}</td><td>${d.out || "–"}</td><td>${d.hours || "–"}</td><td>${tag(d.status)}${d.late ? " " + tag("Late mark") : ""}</td></tr>`).join("")}</tbody></table></div>`;
      } else {
        kind = "sheet";
        data = { month, upto: end, scope: shopSel.value || "All shops", days: C.monthDates(month).map((d, i) => ({ n: i + 1, day: C.weekday(d) })),
          rows: list.map((e, i) => ({ name: e.name, designation: e.designation, branch: e.branch, marks: figures[i].days.map(d => d.mark), totals: figures[i].totals })) };
        box.innerHTML = `<div class="table"><table><thead><tr><th>Employee</th><th class="num">Present</th><th class="num">Late</th><th class="num">Half day</th><th class="num">Absent</th><th class="num">Leave</th><th class="num">Weekly off</th><th class="num">Unpaid days</th></tr></thead><tbody>
          ${data.rows.map(r => `<tr><td>${esc(r.name)}<div class="dim">${esc(r.branch || "")}</div></td>${["present", "late", "half", "absent", "leave", "off", "unpaid"].map(k => `<td class="num">${k === "unpaid" ? `<b>${r.totals[k]}</b>` : r.totals[k]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
          <p class="note">The PDF and the Excel carry every date of the month. Choose one employee for his in and out times.</p>`;
      }
    }
    [monthSel, shopSel, empSel].forEach(s => { s.onchange = draw; }); draw();
    buttons.forEach(b => { b.onclick = () => run(el, () => makeDocument(kind, data, b.dataset.doc)); });
  }

  // ---------------------------------------------------------------- ask HR
  function askForm() {
    const prompts = ["Who hasn't punched in today", "Who is on duty now", "Leave balances", "Insurance renewals", "Missing documents", "Weekly offs", "PF", "Salaries"];
    const el = dialog("Ask HR", `
      <p class="note">Answers come from your own HR records in this app. No external AI service is connected, and nothing here changes a record or sends a payment.</p>
      <form id="ask-form" class="row"><input class="input grow" id="ask-q" maxlength="500" placeholder="Who has insurance due for renewal?"
        autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" required><button class="btn" type="submit">Ask</button></form>
      <div class="answer" id="ask-answer" role="status" aria-live="polite">Pick a question below, or type your own.</div>
      <div class="chips">${prompts.map(p => `<button class="chip" type="button" data-q="${esc(p)}">${esc(p)}</button>`).join("")}</div>`);
    const respond = q => { el.querySelector("#ask-q").value = q; el.querySelector("#ask-answer").textContent = C.answer(state, q); };
    el.querySelector("form").onsubmit = event => { event.preventDefault(); respond(el.querySelector("#ask-q").value.trim()); };
    el.querySelectorAll("[data-q]").forEach(b => { b.onclick = () => respond(b.dataset.q); });
  }

  SCREENS.hr = { icon: "☰", label: "HR", roles: ["ADMIN"], open };
})();

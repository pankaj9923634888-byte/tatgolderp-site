/* Punch staff (sql/279, 30 Nov 2026) — "Attendance direct vishal ghein tyachya … vishal tyachya ipad varun saglyana photo kadhel
   punch in punch out". The manager's iPad lists the shop's staff (the HR shops of the setting attendance_kiosk_shops — A&D) with
   today's state; a tap opens the camera (the back camera, "Switch camera" for the front), the photo is stamped and the punch is
   saved for that person by the server (same rules as a punch on the phone: server time, late mark, half day, payroll lock).
   Logins of attendance_punch_logins only (vishal, owner, pankaj); the staff of those shops can no longer punch on their phones. */
(function () {
  "use strict";
  let data = null, query = "";

  const state = s => s.checkOut ? "out" : s.checkIn ? "in" : "none";
  const by = login => login ? ` · by ${esc(login)}` : "";

  async function open() {
    $("#main").innerHTML = '<div class="empty">Loading the staff…</div>';
    const { data: list, error } = await sb.rpc("hr_kiosk_list");
    if (error) throw error;
    data = list; render();
  }

  function render(message = "") {
    const staff = data.staff || [];
    const q = query.trim().toLowerCase();
    const shown = q ? staff.filter(s => (s.name || "").toLowerCase().includes(q)) : staff;
    const count = k => staff.filter(s => state(s) === k).length;
    $("#main").innerHTML = `
      <div class="heading"><div><h2>Punch staff</h2>
        <div class="dim">${dmy(data.today)} · ${esc((data.shops || []).join(", "))} · ${staff.length} staff</div></div>
        <button class="btn ghost sm" id="ks-refresh" type="button">Refresh</button></div>
      <div class="ks-counts" data-kiosk-counts>
        <span class="tag">${count("none")} not in</span><span class="tag good">${count("in")} in</span><span class="tag">${count("out")} out</span></div>
      ${data.locked ? '<p class="notice">This month\'s payroll is approved — attendance is locked.</p>' : ""}
      <input class="input ks-search" id="ks-search" type="search" placeholder="Search a name" value="${esc(query)}"
        autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
      <p class="camera-status" id="ks-feedback" role="status" aria-live="polite">${esc(message)}</p>
      <p class="err" id="ks-error" role="alert" hidden></p>
      <div class="ks-grid" data-kiosk-staff>
        ${shown.length ? shown.map(s => {
          const st = state(s), off = window.HRCore?.weekday?.(data.today) === s.weeklyOff;
          const late = data.today < (s.joined || "");
          return `<article class="ks-card ${st}" data-emp="${esc(s.id)}">
            <div class="ks-who"><span class="ks-initial">${esc((s.name || "?").trim().charAt(0).toUpperCase())}</span>
              <div><b>${esc(s.name)}</b><span class="dim">${esc(s.designation || "")}${s.designation ? " · " : ""}Shift ${esc(s.shiftIn)}–${esc(s.shiftOut)}</span></div></div>
            <div class="ks-times"><div><span>In</span><b>${clockTime(s.checkIn)}</b><small>${s.checkIn ? by(s.inBy).replace(" · ", "") : ""}</small></div>
              <div><span>Out</span><b>${clockTime(s.checkOut)}</b><small>${s.checkOut ? by(s.outBy).replace(" · ", "") : ""}</small></div></div>
            ${s.status ? `<span class="tag ${/^Present$/.test(s.status) ? "good" : /Half day/.test(s.status) ? "warn" : ""}">${esc(s.status)}</span>` : off ? '<span class="tag">Weekly off</span>' : ""}
            <div class="ks-actions">
              ${st === "none" ? `<button class="btn" type="button" data-act="IN" ${data.locked || late ? "disabled" : ""}>Punch in</button>`
              : st === "in" ? `<button class="btn ghost" type="button" data-act="OUT" ${data.locked ? "disabled" : ""}>Punch out</button>`
              : '<span class="dim ks-done">Done for today</span>'}
            </div></article>`;
        }).join("") : `<p class="dim">${staff.length ? "No name matches." : "No active staff at this shop in HR. Add them in HR → Employees with the shop " + esc((data.shops || []).join(", ")) + "."}</p>`}
      </div>`;

    $("#ks-refresh").onclick = () => go("punchstaff");
    const search = $("#ks-search");
    search.oninput = () => { query = search.value; const pos = search.selectionStart; render(); const again = $("#ks-search"); again.focus(); try { again.setSelectionRange(pos, pos); } catch {} };
    $("#main").querySelectorAll("[data-act]").forEach(button => {
      button.onclick = async () => {
        const card = button.closest("[data-emp]"), person = staff.find(s => s.id === card.dataset.emp), action = button.dataset.act;
        if (!person || button.disabled) return;
        $("#main").querySelectorAll("[data-act]").forEach(b => { b.disabled = true; });
        $("#ks-error").hidden = true;
        try {
          const done = await PunchPhotos.captureAndPunch(action, person.name, { employeeId: person.id });
          if (tab !== "punchstaff") return;
          const { data: fresh, error } = await sb.rpc("hr_kiosk_list");
          if (error) throw error;
          data = fresh;
          render(done ? `${person.name} — ${action === "IN" ? "punched in" : "punched out"}.` : "");
        } catch (error) {
          if (tab !== "punchstaff") return;
          render();
          $("#ks-error").textContent = (error.message || "Could not save the punch.") + " Tap Refresh to check whether it was saved.";
          $("#ks-error").hidden = false;
        }
      };
    });
  }

  SCREENS.punchstaff = { icon: "◉", label: "Punch staff", roles: ["ADMIN"], needsPunch: true, open };
})();

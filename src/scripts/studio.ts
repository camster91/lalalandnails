import {loadBookingEnquiryDetails} from './booking-enquiry-details';
import { googleCalendarLink } from '../lib/studio-calendar';
import { pages, esc, icon, initials, money, dateLabel, time, localTime, button, badge, field, area, check, select, hidden, form, empty, head, sectionHead, type Row, type Snapshot } from './studio-ui';
import { torontoDate } from "../lib/crm";
import { starterServices } from "../lib/studio-services";
import { normalizePhone } from "../lib/phone";
import { NoSignalError, SignedOutError, staffFetch } from "./staff-fetch";
export async function startStudio() {
  const root = document.querySelector<HTMLElement>("#studio-app");
  if (!root || root.dataset.started) return;
  root.dataset.started = "true";
  const main = root.querySelector<HTMLElement>("main")!,
    dialog = root.querySelector<HTMLDialogElement>("dialog")!,
    body = root.querySelector<HTMLElement>("#dialog-body")!,
    title = root.querySelector<HTMLElement>("#dialog-title")!;
  const demo = import.meta.env.DEV && root.dataset.demo === "true";
  let fixture: Snapshot | null = null,
    leads: Row[] = [],
    leadTotal = 0,
    leadPage = 1,
    clientPage = 1,
    clientQuery = "",
    leadQuery = "",
    leadView = "active",
    leadStatus = "",
    date = demo ? "2026-10-23" : torontoDate(),
    today = date,
    state: Snapshot,
    loadedAt = 0,
    loading = 0;
  let page = pages.some((x) => x[0] === location.hash.slice(1))
      ? location.hash.slice(1)
      : "today",
    toastTimer: number | undefined,
    convertLead: Row | undefined;
  if (demo) {
    const d = await import("./studio-demo");
    fixture = d.demoSnapshot() as Snapshot;
    leads = d.demoLeads as unknown as Row[];
    leadTotal = leads.length;
  }
  const signInButton = '<button class="studio-button" type="button" data-signin>Sign in again</button>';
  const toast = (text: string) => {
    const el = root.querySelector<HTMLElement>("#studio-message")!;
    el.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (el.textContent = ""), 7000);
  };
  async function api(url: string, raw?: Record<string, unknown>) {
    const r = await staffFetch(
      url,
      raw
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(raw),
          }
        : { headers: { Accept: "application/json" } },
    );
    if (!r.headers.get("content-type")?.includes("application/json"))
      throw new SignedOutError();
    const data = (await r.json()) as Record<string, any>;
    if (!r.ok) throw Error(data.error || "The request could not be completed.");
    return data;
  }
  function dueSection() {
    const due = (state.dueClients || []) as Row[];
    if (!due.length) return "";
    return `<section class="studio-section">${sectionHead("Due for a visit")}${due
      .map((c) => {
        const weeks = Math.max(3, Math.round((Date.now() - c.last_visit) / (7 * 86400000)));
        const first = String(c.name).split(/\s+/)[0];
        const msg = `Hi ${first}, it's been a few weeks since your last manicure. Want me to save you a spot? You can also pick a time here: ${location.origin}/#booking`;
        return `<div class="studio-row"><span class="studio-initials">${initials(c.name)}</span><div class="studio-row-main"><strong>${esc(c.name)}</strong><p>Last visit ${weeks} weeks ago · nothing booked</p></div><a class="studio-button studio-button--light" href="sms:${esc(c.phone)}?&body=${encodeURIComponent(msg)}" aria-label="Text ${esc(c.name)}">Text</a></div>`;
      })
      .join("")}<p class="studio-muted">Nothing is sent until you tap Text and send it from your phone.</p></section>`;
  }
  function repairOpen(a: Row) {
    return a.status === "completed" && !a.repair_of && !a.repairs && Date.now() <= a.start_at + 7 * 86400000;
  }
  async function clientLink(clientId: string) {
    const data = await api("/api/admin/studio", { action: "client.link", clientId });
    return `${location.origin}/my/${data.token}`;
  }
  function navigate(next: string) {
    page = next;
    location.hash = next;
    openPage();
    main.focus();
  }
  /** Today always means today, even after looking at another day in the calendar or leaving the app open overnight. */
  function openPage() {
    if (page === "today" && !demo && date !== torontoDate()) {
      date = today = torontoDate();
      nav();
      void load();
    } else render();
  }
  /** An installed app has no reload button, so catch up whenever Bianca comes back to it. */
  async function refresh() {
    if (demo || document.hidden || dialog.open || !state) return;
    const now = torontoDate();
    if (now === today && Date.now() - loadedAt < 30000) return;
    if (date === today) date = now;
    today = now;
    await load(true);
  }
  async function load(quiet = false) {
    const token = ++loading;
    try {
      const data = (
        demo
          ? fixture!
          : await api(
              `/api/admin/studio?date=${date}&q=${encodeURIComponent(clientQuery)}&page=${clientPage}`,
            )
      ) as Snapshot;
      let records = leads,
        total = leadTotal;
      if (!demo) {
        const result = await api(
          `/api/admin/bookings?view=${leadView}&q=${encodeURIComponent(leadQuery)}&status=${leadStatus}&page=${leadPage}`,
        );
        records = result.records;
        total = result.total;
      }
      if (token !== loading) return;
      state = { ...data, date };
      leads = records;
      leadTotal = total;
      loadedAt = Date.now();
      render();
    } catch (e) {
      if (token !== loading) return;
      if (e instanceof SignedOutError) {
        main.innerHTML = empty("You've been signed out", "Sign in again with a code sent to your email.", signInButton);
        return;
      }
      if (quiet) {
        toast(e instanceof NoSignalError ? "No signal. Showing what was loaded earlier." : (e as Error).message);
        return;
      }
      main.innerHTML = empty(
        "Unable to load your workspace",
        esc((e as Error).message),
        '<button class="studio-button" data-retry>Try again</button>',
      );
    }
  }
  function nav() {
    const link = (key: string, label: string, i: string) =>
      `<a href="#${key}" data-page="${key}" class="studio-nav-item" ${page === key ? 'aria-current="page"' : ""}>${icon(i)}<span>${label}</span></a>`;
    root!.querySelector(".studio-sidebar")!.innerHTML = pages
      .map(([key, label, i]) => link(key, label, i))
      .join("");
    root!.querySelector(".studio-bottom")!.innerHTML =
      pages
        .filter((p) => ["today", "calendar", "clients"].includes(p[0]))
        .map(([key, label, i]) => link(key, label, i))
        .join("") +
      `<button class="studio-nav-item studio-icon-button" style="width:auto" data-open="more" ${!["today", "calendar", "clients"].includes(page) ? 'aria-current="page"' : ""}>${icon("dots-three")}<span>More</span></button>`;
  }
  /** "9:00 a.m.–10:00 a.m." for part of a day, or the dates for whole days off. */
  function blockLabel(b: Row) {
    if (localTime(b.start_at) !== "00:00" || localTime(b.end_at) !== "00:00") return `${esc(time(b.start_at))}–${esc(time(b.end_at))}`;
    const first = torontoDate(new Date(b.start_at)),
      last = torontoDate(new Date(b.end_at - 1));
    return first === last ? "All day" : `${dateLabel(first)} to ${dateLabel(last)}`;
  }
  function appointmentRow(a: Row) {
    const t = time(a.start_at),
      parts = t.split(/\s/);
    return `<div class="studio-row"><div class="studio-time">${esc(parts[0])}<small>${esc(parts.slice(1).join(" "))}</small></div><span class="studio-initials">${initials(a.client_name)}</span><div class="studio-row-main"><strong>${esc(a.client_name)}</strong><p>${esc(a.service_name)}</p></div>${badge(a.status)}<button class="studio-icon-button" data-open="appointment-detail" data-id="${esc(a.id)}" aria-label="Open appointment for ${esc(a.client_name)}">${icon("caret-right")}</button></div>`;
  }
  const isPast = (l: Row) => {
    if (!l.preferredDate) return false;
    const today = torontoDate();
    return l.preferredDate < today || (l.preferredDate === today && (l.preferredTime || "00:00") <= localTime(Date.now()));
  };
  function askRow(a: NonNullable<Snapshot["asks"]>[number]) {
    const when = `${dateLabel(torontoDate(new Date(a.startAt)))} · ${esc(a.service)}`;
    const reach = a.phone ? `<a class="studio-link" href="tel:${esc(a.phone)}">Call</a> <a class="studio-link" href="sms:${esc(a.phone)}">Text</a>` : a.email ? `<a class="studio-link" href="mailto:${esc(a.email)}">Email</a>` : "";
    return `<div class="studio-row"><span class="studio-initials">${icon("chat-circle")}</span><div class="studio-row-main"><span class="studio-eyebrow">Asked to ${a.kind === "cancel" ? "cancel" : "change"}</span><br/><strong>${esc(a.name)}</strong><p>${when}${a.note ? ` · “${esc(a.note)}”` : ""}</p><p>${reach}</p></div><form data-command="ask.done"><input type="hidden" name="id" value="${esc(a.id)}"/><p class="studio-form-error" role="alert"></p><button class="studio-button studio-button--light" type="submit">Done</button></form></div>`;
  }
  function leadRow(l: Row) {
    const when = l.preferredDate ? `${dateLabel(l.preferredDate)} · ${esc(l.preferredTime)}` : "";
    const label = l.status !== "pending" ? "Follow-up" : l.preferredDate ? (isPast(l) ? "Past date · sort this out" : "Booking request") : "New enquiry";
    return `<div class="studio-row"><span class="studio-initials">${icon(l.status === "pending" ? "chat-circle" : "clock")}</span><div class="studio-row-main"><span class="studio-eyebrow">${label}</span><br/><strong>${esc(l.name)}</strong><p>${when || esc(l.notes || l.adminNote || "Appointment enquiry")}</p></div><button class="studio-button${isPast(l) ? " studio-button--light" : ""}" data-open="lead" data-id="${esc(l.id)}" aria-label="Open request from ${esc(l.name)}">${l.status === "pending" && l.preferredDate ? (isPast(l) ? "Sort out" : "Confirm") : "Open"}</button></div>`;
  }
  function render() {
    if (!state) return;
    nav();
    const todays = state.appointments.filter(
      (a) =>
        torontoDate(new Date(a.start_at)) === date && a.status !== "cancelled",
    );
    if (page === "today") {
      const hours = demo
        ? 9
        : Number(
            new Intl.DateTimeFormat("en-CA", {
              hour: "numeric",
              hourCycle: "h23",
              timeZone: "America/Toronto",
            }).format(new Date()),
          );
      const greeting =
        hours < 12
          ? "Good morning"
          : hours < 17
            ? "Good afternoon"
            : "Good evening";
      main.innerHTML =
        head(`${greeting}, Bianca`, dateLabel(date)) +
        `<div class="studio-stats"><div class="studio-stat"><strong>${todays.length}</strong><span>appointments</span></div><div class="studio-stat"><strong>${state.counts.new_enquiries || 0}</strong><span>new enquiries</span></div><div class="studio-stat"><strong>${state.counts.follow_ups || 0}</strong><span>follow-ups</span></div></div><div class="studio-two-col"><section class="studio-section">${sectionHead("Today’s appointments", button("Add booking", "appointment"))}<div class="studio-date-strip"><span>${icon("calendar-blank")} ${dateLabel(date)}</span><span>${todays.length} booked</span></div>${todays.length ? todays.map(appointmentRow).join("") : empty("A little room in your day", "Add a booking or block time to organise your schedule.", button("Open calendar", "calendar-link", "", true))}</section><section class="studio-section studio-attention">${sectionHead("Needs your attention", '<a class="studio-link" data-page="enquiries" href="#enquiries">View all</a>')}${
          (state.asks || []).map(askRow).join("") +
          (state.attention || leads)
            .filter(
              (l) => !["completed", "declined", "confirmed"].includes(l.status),
            )
            .map(leadRow)
            .join("") ||
          empty(
            "You’re all caught up",
            "New appointment enquiries and follow-ups will appear here.",
          )
        }</section></div>${dueSection()}`;
    } else if (page === "calendar") {
      const base = new Date(date + "T12:00Z"),
        monday = new Date(base);
      monday.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7));
      const days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setUTCDate(d.getUTCDate() + i);
        return d;
      });
      main.innerHTML =
        head(
          "Your schedule",
          "Toronto time",
          button("Add booking", "appointment"),
        ) +
        `<div class="studio-week-controls"><button class="studio-icon-button" data-shift="-7" aria-label="Previous week">${icon("caret-left")}</button><label>Calendar date<input type="date" id="calendar-date" value="${date}" min="2000-01-01" max="2099-12-31"/></label><button class="studio-icon-button" data-shift="7" aria-label="Next week">${icon("caret-right")}</button></div><div class="studio-calendar-days">${days.map((d) => `<button class="studio-day" data-date="${d.toISOString().slice(0, 10)}" aria-pressed="${d.toISOString().slice(0, 10) === date}">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]}<strong>${d.getUTCDate()}</strong></button>`).join("")}</div>${sectionHead(dateLabel(date), `<div class="studio-actions studio-actions--tight">${button("Block time", "block", "", true)}${button("Days off", "days-off", "", true)}</div>`)}${(state.requestedBlocks||[]).filter(r=>r.preferredDate===date).map(r=>`<div class="studio-notice"><strong>Requested ${esc(r.preferredTime)} · 2 hours</strong>${leadRow(r)}</div>`).join("")}${todays.length ? todays.map(appointmentRow).join("") : empty("No appointments for this day", "Add a manual booking when the client and service are ready.")}${state.blocks
          .filter((b) => torontoDate(new Date(b.start_at)) <= date && torontoDate(new Date(b.end_at - 1)) >= date)
          .map(
            (b) =>
              `<div class="studio-block"><strong>${blockLabel(b)}</strong> · ${esc(b.label)}<div>${button("Remove block", "archive-block", b.id, true)}</div></div>`,
          )
          .join("")}`;
    } else if (page === "enquiries") {
      const visible = demo
        ? leads.filter(
            (l) =>
              (!leadQuery ||
                l.name.toLowerCase().includes(leadQuery.toLowerCase())) &&
              (!leadStatus || l.status === leadStatus) &&
              (leadView !== "due" ||
                (l.followUpDate && l.followUpDate <= date)),
          )
        : leads;
      main.innerHTML =
        head(
          "Enquiries",
          `${leadTotal} matching enquiries · Page ${leadPage}`,
          button("Add enquiry", "manual-lead"),
        ) +
        `<form class="studio-toolbar" id="lead-filter"><label>Find an enquiry<input name="q" type="search" value="${esc(leadQuery)}" placeholder="Name, phone or email" maxlength="80"/></label><label>Status<select name="status"><option value="">All statuses</option>${["pending", "contacted", "confirmed", "declined", "completed"].map((s) => `<option ${leadStatus === s ? "selected" : ""}>${s}</option>`).join("")}</select></label><label>Inbox<select name="view">${[
          ["active", "Active enquiries"],
          ["due", "Follow-up due"],
          ["archived", "Archived"],
        ]
          .map(
            ([v, l]) =>
              `<option value="${v}" ${v === leadView ? "selected" : ""}>${l}</option>`,
          )
          .join(
            "",
          )}</select></label><button class="studio-button">Apply filters</button></form>${visible.map(leadRow).join("") || empty("No enquiries here", "Try another filter, or add an enquiry received by phone or Instagram.")}<div class="studio-actions">${leadPage > 1 ? '<button class="studio-button studio-button--light" data-lead-page="-1">Previous</button>' : ""}${leadPage * 25 < leadTotal ? '<button class="studio-button studio-button--light" data-lead-page="1">Next</button>' : ""}</div>`;
    } else if (page === "clients")
      main.innerHTML =
        head(
          "Your clients",
          `${state.clientCount.total} clients · preferences, consultations and history`,
          button("Add client", "client"),
        ) +
        `<form id="client-filter" class="studio-toolbar"><label>Find a client<input name="q" type="search" value="${esc(clientQuery)}" placeholder="Name, phone or email" maxlength="80"/></label><button class="studio-button">Search</button></form>${state.clients.map((c) => `<div class="studio-row"><span class="studio-initials">${initials(c.name)}</span><div class="studio-row-main"><strong>${esc(c.name)}</strong><p>${esc(c.phone || c.email)}</p></div><button class="studio-icon-button" data-open="client" data-id="${esc(c.id)}" aria-label="Edit client ${esc(c.name)}">${icon("caret-right")}</button></div>`).join("") || empty("Your client book starts here", "Add a client, then record their service preferences and bookings.")}<div class="studio-actions">${clientPage > 1 ? '<button class="studio-button studio-button--light" data-client-page="-1">Previous</button>' : ""}${clientPage * 50 < state.clientCount.total ? '<button class="studio-button studio-button--light" data-client-page="1">Next</button>' : ""}</div>`;
    else if (page === "services")
      main.innerHTML =
        head(
          "Services & pricing",
          "CAD · configure prices and durations before booking",
          button("Add service", "service"),
        ) +
        `${state.services.map((s) => `<div class="studio-row"><span class="studio-initials">${icon("sparkle")}</span><div class="studio-row-main"><strong>${esc(s.name)}</strong><p>${esc(s.category)} · ${s.duration ? `${s.duration} min` : "Duration not set"} · ${s.buffer} min buffer</p><p>${money(s.price_cents)} · ${s.active ? "Available for booking" : "Inactive"}</p></div><button class="studio-icon-button" data-open="service" data-id="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${icon("pencil-simple")}</button></div>`).join("") || empty("Set up your service menu", "Start with the prices on your website, or add your own.", button("Use my website prices", "services-starter"))}<p class="studio-muted">Use separate service variants for combinations that need a different price or duration, such as a long set with detailed nail art.</p>`;
    else if (page === "waitlist")
      main.innerHTML =
        head(
          "Waitlist",
          "Clients who have asked to hear about an opening",
          button("Add to waitlist", "waitlist"),
        ) +
        state.waitlist
          .map(
            (w) =>
              `<div class="studio-row"><span class="studio-initials">${initials(w.client_name)}</span><div class="studio-row-main"><strong>${esc(w.client_name)}</strong><p>${esc(w.notes || "Flexible availability")}</p><p>Opted in ${dateLabel(torontoDate(new Date(w.consent_at)))}</p></div>${button("Remove", "archive-waitlist", w.id, true)}</div>`,
          )
          .join("") +
        (state.waitlist.length
          ? ""
          : empty(
              "No one is waiting yet",
              "Add clients only after they have asked to join. Adding someone does not send a message.",
            ));
    else if (page === "reports") {
      const completed = state.appointments.filter(
          (a) => a.status === "completed",
        ),
        booked =
          state.report?.booking_value ??
          completed.reduce((n, a) => n + a.price_cents, 0),
        paid =
          state.paid?.total ??
          state.payments.reduce((n, p) => n + p.amount_cents, 0);
      main.innerHTML =
        head(
          "Studio reports",
          `${date.slice(0, 7)} · CAD · based on saved records`,
        ) +
        `<div class="studio-stats"><div class="studio-stat"><strong>${state.report?.completed ?? completed.length}</strong><span>completed appointments</span></div><div class="studio-stat"><strong>${money(booked)}</strong><span>completed booking value</span></div><div class="studio-stat"><strong>${money(paid)}</strong><span>recorded payments</span></div></div><p class="studio-notice">Booking value is the saved service price. It is not collected revenue. Payments reflect staff-entered records, not verified Stripe transactions.</p>${sectionHead("Services this month")}<table class="studio-table"><thead><tr><th>Service</th><th>Completed</th><th>Booking value</th></tr></thead><tbody>${
          (
            state.serviceReport ||
            [...new Set(completed.map((a) => a.service_name))].map((name) => {
              const rows = completed.filter((a) => a.service_name === name);
              return {
                service_name: name,
                completed: rows.length,
                booking_value: rows.reduce((n, a) => n + a.price_cents, 0),
              };
            })
          )
            .map(
              (r) =>
                `<tr><td>${esc(r.service_name)}</td><td>${r.completed}</td><td>${money(r.booking_value)}</td></tr>`,
            )
            .join("") ||
          '<tr><td colspan="3">Complete an appointment to start your report.</td></tr>'
        }</tbody></table><div class="studio-setting"><h3>Enquiries by source · All time</h3><p>Channel labels come from known referral sites or utm_source links, or staff entry. They are hints, not verified attribution. Existing records without a source stay unknown.</p><table class="studio-table"><thead><tr><th>Source</th><th>Enquiries</th><th>Linked bookings</th></tr></thead><tbody>${(state.sources || []).map(s => `<tr><td>${esc(s.source)}</td><td>${s.total}</td><td>${s.converted}</td></tr>`).join("") || '<tr><td colspan="3">No source data yet.</td></tr>'}</tbody></table></div>`;
    } else main.innerHTML = settings();
  }
  function settings() {
    return (
      head("Studio settings", "Toronto time · Canadian dollars") +
      (matchMedia("(display-mode: standalone)").matches
        ? ""
        : `<div class="studio-setting"><h3>Put the studio on your phone</h3><p><strong>iPhone:</strong> open this page in Safari, tap Share, then Add to Home Screen, then Add. <strong>Android:</strong> open it in Chrome, tap the three dots, then Add to Home screen or Install app. The first time you open the icon, it may ask for one more email code.</p></div>`) +
      `<div class="studio-setting"><h3>Texts</h3><p>${state.texts?.on ? `On. Clients get a text when you confirm a booking and a reminder the evening before. Sent from ${esc(state.texts.from)}.${state.texts.alertPhone ? ` New requests are texted to ${esc(state.texts.alertPhone)}.` : ""}` : "Off. Add your Twilio details to text clients automatically."}</p><div class="studio-actions">${button(state.texts?.on ? "Text settings" : "Set up texts", "texts", "", true)}</div></div>` +
      `<div class="studio-setting"><h3>Emails</h3><p>${state.emails?.on ? `On. Clients who give an email get one when they request, when you confirm, change or cancel, and a reminder the day before. They can also sign in at /my to see their visits. Replies go to ${esc(state.emails.replyTo)}.` : "Off. Turn on to email clients about their bookings and let them sign in to see their visits."}</p><div class="studio-actions">${button(state.emails?.on ? "Email settings" : "Set up emails", "emails", "", true)}</div></div>` +
      `<div class="studio-setting"><h3>Staff access</h3><p>Signed in as ${esc(state.staff)}. Only approved emails can sign in.</p><div class="studio-actions"><a class="studio-link" href="/" target="_blank" rel="noopener">View website</a><a class="studio-link" href="/cdn-cgi/access/logout">Sign out</a></div></div><div class="studio-setting"><h3>Calendar subscription</h3><p>See your bookings and time off in Google Calendar, Apple Calendar or Outlook. It updates by itself, sometimes a few hours later. Client names and notes are left out.</p>${button("Manage calendar feed", "calendar-feed", "", true)}</div><div class="studio-setting"><h3>Online booking & availability</h3><p>Clients can ask for a two-hour spot, Monday to Friday, 10 a.m. to 3 p.m., one client a day. A request holds its day until you confirm it or tap Can't take it. Use Days off in the calendar to close days.</p></div><div class="studio-setting"><h3>Payments</h3><p>Open a booking to record cash, card or e-transfer you were paid. The studio doesn't take cards or online deposits.</p></div><div class="studio-setting"><h3>Reminders</h3><p>Clients with a confirmed booking get a reminder the day before, once you turn on texts or emails above.</p></div><div class="studio-setting"><h3>Your records</h3><p>Download a copy of your bookings and clients, or bring back something you archived. Keep the download private.</p>${button("Download records", "export", "", true)} ${button("Archived records", "archived-records", "", true)}<p class="studio-muted">Pictures are not in the download.</p></div><div class="studio-setting"><h3>Recent activity</h3>${
        state.activity
          .slice(0, 12)
          .map(
            (a) =>
              `<p>${esc(new Date(a.created_at).toLocaleString("en-CA", { timeZone: "America/Toronto" }))} · ${esc(a.action)} · ${esc(a.actor)}</p>`,
          )
          .join("") || "<p>No staff changes recorded yet.</p>"
      }</div>`
    );
  }
  function show(name: string, html: string) {
    title.textContent = name;
    body.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    else if (!dialog.contains(document.activeElement)) {
      // Replacing dialog content can remove the focused control (for example,
      // after creating or disabling a calendar link). Keep keyboard focus inside.
      dialog.querySelector<HTMLButtonElement>("[data-close]")?.focus();
    }
  }
  /** Name and phone boxes appear only while "New client" is picked. */
  function showNewClient() {
    const box = body.querySelector<HTMLElement>("[data-new-client]");
    if (!box) return;
    const on = (body.querySelector("[name=clientId]") as HTMLSelectElement | null)?.value === "new";
    box.hidden = !on;
    box.querySelectorAll("input").forEach((i) => (i.required = on));
  }
  async function open(kind: string, id = "") {
    const client = state.clients.find((c) => c.id === id),
      service = state.services.find((s) => s.id === id),
      appointment = state.appointments.find((a) => a.id === id),
      lead = [...leads, ...(state.attention || []), ...(state.requestedBlocks || [])].find((l) => l.id === id);
    if (kind.startsWith("feed-") || kind === "calendar-feed") {
      if (demo) {
        show("Calendar subscription", "<p>Private subscription links are available in the signed-in live workspace. Demo data is never published to a feed.</p>");
        return;
      }
      if (kind === "feed-copy") {
        const input = body.querySelector<HTMLInputElement>("#feed-url");
        if (input) {
          try { await navigator.clipboard.writeText(input.value); toast("Private calendar link copied."); }
          catch { input.focus(); input.select(); toast("Select and copy the private link."); }
        }
        return;
      }
      const action = kind === "feed-rotate" ? "rotate" : kind === "feed-disable" ? "disable" : null;
      const data = await api(`/api/admin/calendar-feed${action ? `?action=${action}` : ""}`, action ? {} : undefined);
      show("Calendar subscription", `<p>${data.enabled ? "Your private feed is enabled." : "Your calendar feed is disabled."} This is a read-only subscription. Changes appear after your calendar provider refreshes; updates may take several hours.</p>${data.url ? `<label class="studio-form">Private subscription URL<input id="feed-url" type="url" readonly value="${esc(data.url)}" /></label><div class="studio-actions">${button("Copy private link", "feed-copy", "", true)}<a class="studio-button studio-button--light" href="${esc(data.url.replace(/^https?:/, "webcal:"))}">Open in calendar app</a></div><p>In Google Calendar on desktop: Other calendars → + → From URL → paste this link → Add calendar. Save this link now; it is only shown when created.</p>` : ""}<p>Anyone with the link can read your schedule. Keep it private. Creating a new link immediately revokes the old one; existing subscribers must add the new URL. Disabling stops future refreshes but cannot erase copies already saved in another app.</p><div class="studio-actions">${button(data.enabled ? "Create replacement link" : "Create private link", "feed-rotate", "", true)}${data.enabled ? button("Disable feed", "feed-disable", "", true) : ""}</div>`);
      return;
    }
    if (kind === "more") {
      show(
        "Your workspace",
        `<nav class="studio-menu" aria-label="More sections">${pages.map(([key, name, i]) => `<a class="studio-nav-item" data-page="${key}" href="#${key}">${icon(i)}${name}</a>`).join("")}</nav>`,
      );
      return;
    }
    if (kind === "account") {
      show(
        "Staff account",
        `<p>${esc(state.staff)}</p><div class="studio-actions"><a class="studio-link" href="/">View website</a><a class="studio-link" href="/cdn-cgi/access/logout">Sign out</a></div>`,
      );
      return;
    }
    if (kind === "calendar-link") {
      navigate("calendar");
      return;
    }
    if (kind === "client") {
      const c = client || convertLead;
      show(
        client ? "Client profile" : "Add client",
        form(
          "client.save",
          field(
            "Full name",
            "name",
            c?.name || "",
            "text",
            'required maxlength="120"',
          ) +
            field("Phone", "phone", c?.phone || "", "tel", 'maxlength="40"') +
            field(
              "Email",
              "email",
              c?.email || "",
              "email",
              'maxlength="200"',
            ) +
            area(
              "Preferences · shape, length, shades, products",
              "preferences",
              client?.preferences || "",
            ) +
            area(
              "Product sensitivities · client-provided information",
              "sensitivities",
              client?.sensitivities || "",
            ) +
            area(
              "Private consultation and service notes",
              "notes",
              client?.notes || "",
              2000,
            ) +
            check(
              "Client explicitly opted in to marketing. Appointment enquiries alone do not count.",
              "marketingConsent",
              !!client?.marketing_consent_at,
            ) +
            check(
              "Client granted permission to take and store nail photos.",
              "photoConsent",
              !!client?.photo_consent_at,
            ),
          client,
        ) +
          (client
            ? `<div class="studio-client-history"><h3>Appointment history</h3><div id="client-history">Loading history…</div></div><div class="studio-actions">${button("Book again", "client-book", client.id)}${button("Send client link", "client-link", client.id, true)}${button("Archive client", "archive-client", client.id, true)}</div>`
            : ""),
      );
      if (client) {
        const data = demo
          ? { appointments: state.appointments.filter((a) => a.client_id === client.id), form: null }
          : await api(
              `/api/admin/client-history?id=${encodeURIComponent(client.id)}`,
            );
        const history = data.appointments;
        const clientForm = data.form as Row | null;
        const signed = data.waiver as Row | null;
        const target = body.querySelector("#client-history");
        if (target)
          target.innerHTML =
            (clientForm
              ? `<p class="studio-notice">Client form filled ${dateLabel(torontoDate(new Date(clientForm.submitted_at)))}.${clientForm.health_notes ? ` Notes: ${esc(clientForm.health_notes)}` : ""}</p>`
              : "") +
            (signed
              ? `<p class="studio-notice">Waiver signed ${dateLabel(torontoDate(new Date(signed.signed_at)))} as ${esc(signed.signed_name)}${signed.current ? "" : ". It needs a new signature now"}. <button class="studio-link" data-open="waiver" data-id="${esc(signed.id)}">Open signed copy</button></p>`
              : demo ? "" : '<p class="studio-muted">Waiver not signed yet. It\'s on the client link.</p>') +
            history
              .map(
                (a: Row) =>
                  `<p>${dateLabel(torontoDate(new Date(a.start_at)))} · ${esc(a.service_name)} · ${esc(a.status)}</p>`,
              )
              .join("") ||
            '<p class="studio-muted">No appointments saved yet.</p>';
      }
      return;
    }
    if (kind === "waiver") {
      // Shown inside the app: a new tab can lose Bianca's sign-in on an iPhone.
      const r = await staffFetch(`/api/admin/waiver?id=${encodeURIComponent(id)}`);
      const page = await r.text();
      show("Signed waiver", '<iframe class="studio-frame" title="Signed waiver"></iframe>');
      body.querySelector("iframe")!.srcdoc = page;
      return;
    }
    if (kind === "emails") {
      const m = state.emails;
      show(
        "Emails",
        `<p class="studio-muted">Emails come from bookings@lalalandnails.ca. Client replies go to the address below.</p>` +
          form(
            "emails.save",
            check("Email clients about their bookings", "on", !!m?.on) +
              field("Send client replies to", "replyTo", m?.replyTo || "", "email", 'placeholder="you@example.com"'),
          ) +
          (m?.on
            ? `<form class="studio-form" data-command="emails.test">${field("Send a test email to", "to", m.replyTo || "", "email", "required")}<p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-button studio-button--light" type="submit">Send test email</button></div></form>`
            : ""),
      );
      return;
    }
    if (kind === "texts") {
      const t = state.texts;
      show(
        "Texts",
        `<p class="studio-muted">Copy these from your Twilio account. The auth token is saved privately and never shown again.</p>` +
          form(
            "texts.save",
            field("Account SID", "sid", "", "text", `autocomplete="off" spellcheck="false" ${t?.sid ? `placeholder="Saved: ${esc(t.sid)} · leave blank to keep"` : 'required placeholder="AC…"'}`) +
              field("Auth token", "token", "", "password", `autocomplete="new-password" ${t?.hasToken ? 'placeholder="Saved · leave blank to keep"' : "required"}`) +
              field("Twilio phone number", "from", t?.from || "", "tel", 'required placeholder="416 555 0123"') +
              field("Text new requests to (optional)", "alertPhone", t?.alertPhone || "", "tel", 'placeholder="Bianca\'s mobile"'),
          ) +
          (t?.on
            ? `<form class="studio-form" data-command="texts.test">${field("Send a test text to", "to", t.alertPhone || "", "tel", "required")}<p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-button studio-button--light" type="submit">Send test text</button></div></form>` +
              `<form class="studio-form" data-command="texts.off"><p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-link" type="submit">Turn off texts</button></div></form>`
            : ""),
      );
      return;
    }
    if (kind === "service") {
      show(
        service ? "Edit service" : "Add service",
        form(
          "service.save",
          field(
            "Service name",
            "name",
            service?.name || "",
            "text",
            'required maxlength="120"',
          ) +
            field(
              "Category or design/length tier",
              "category",
              service?.category || "Manicure",
              "text",
              'maxlength="60"',
            ) +
            area("Description", "description", service?.description || "") +
            `<div class="studio-form-grid">${field("Price (CAD)", "price", service?.price_cents != null ? (service.price_cents / 100).toFixed(2) : "", "number", 'min="0" max="9999.99" step="0.01"')}${field("Duration (minutes)", "duration", service?.duration || "", "number", 'min="5" max="480" step="1"')}${field("Buffer after service", "buffer", service?.buffer || 0, "number", 'min="0" max="120" step="1"')}</div>` +
            check(
              "Available for bookings · requires price and duration",
              "active",
              !!service?.active,
            ),
          service,
        ) +
          (service
            ? `<div class="studio-actions">${button("Archive service", "archive-service", service.id, true)}</div>`
            : ""),
      );
      return;
    }
    if (kind === "client-link") {
      if (demo) {
        show("Client link", "<p>Private client links work in the signed-in live workspace only.</p>");
        return;
      }
      const url = await clientLink(id);
      const first = String(client?.name || "").split(/\s+/)[0];
      const msg = `Hi ${first}, here's your La La Land Nails page with your visit details, a quick form and the waiver to sign before you come: ${url}`;
      show(
        "Client link",
        `<p>This private page shows ${esc(first || "the client")}'s visits, a short form and the waiver to sign. Any older link stops working.</p><label class="studio-form">Link<input id="client-url" type="url" readonly value="${esc(url)}" /></label><div class="studio-actions">${client?.phone ? `<a class="studio-button" href="sms:${esc(client.phone)}?&body=${encodeURIComponent(msg)}">Text it</a>` : ""}${button("Copy link", "client-link-copy", "", true)}</div>`,
      );
      return;
    }
    if (kind === "client-link-copy") {
      const input = body.querySelector<HTMLInputElement>("#client-url");
      if (input) {
        try { await navigator.clipboard.writeText(input.value); toast("Link copied."); }
        catch { input.focus(); input.select(); toast("Select and copy the link."); }
      }
      return;
    }
    if (kind === "client-book") {
      await open("appointment");
      const el = body.querySelector(
        "[name=clientId]",
      ) as HTMLSelectElement | null;
      if (el) el.value = id;
      showNewClient();
      return;
    }
    if (kind === "appointment" || kind === "convert") {
      if (kind === "appointment" && !id) convertLead = undefined;
      if (kind === "convert") convertLead = lead;
      const booking = appointment;
      if (!booking && !state.services.some((s) => s.active)) {
        show(
          "Set up your first booking",
          empty(
            "Your service menu is empty",
            "Add your services once, then you can book anyone.",
            `<div class="studio-actions">${button("Use my website prices", "services-starter")}${button("Add my own", "services-link", "", true)}</div>`,
          ),
        );
        return;
      }
      const choices = [...(state.clientChoices || state.clients)];
      const leadPhone = convertLead?.phone ? normalizePhone(String(convertLead.phone)) : null;
      const known = leadPhone ? choices.find((c) => c.phone === leadPhone) : undefined;
      const newClient: Row = { id: "new", version: 0, name: "+ New client" };
      if (booking && !choices.some((c) => c.id === booking.client_id))
        choices.push({
          id: booking.client_id,
          version: 0,
          name: booking.client_name,
        });
      show(
        booking
          ? "Change booking"
          : convertLead
            ? "Book from enquiry"
            : "Add booking",
        form(
          "appointment.save",
          (convertLead
            ? `<p class="studio-notice">From ${esc(convertLead.name)}'s enquiry.</p><input type="hidden" name="leadId" value="${esc(convertLead.id)}"/>`
            : "") +
            select("Client", "clientId", booking ? choices : [newClient, ...choices], booking?.client_id || known?.id || (convertLead || !choices.length ? "new" : "")) +
            (booking
              ? ""
              : `<div class="studio-form-grid" data-new-client hidden>${field("Name", "newName", convertLead?.name || "", "text", 'maxlength="120"')}${field("Phone", "newPhone", convertLead?.phone || "", "tel", 'maxlength="40"')}</div>`) +
            select(
              "Service",
              "serviceId",
              state.services.filter((s) => s.active || s.id === booking?.service_id),
              booking?.service_id || "",
            ) +
            `<div class="studio-form-grid">${field("Date · Toronto", "date", booking ? torontoDate(new Date(booking.start_at)) : convertLead?.preferredDate || date, "date", 'required min="2000-01-01" max="2099-12-31"')}${field("Start time · Toronto", "time", booking ? localTime(booking.start_at) : convertLead?.preferredTime || "10:00", "time", "required")}</div>` +
            field("Agreed appointment price · CAD, before tax", "price", booking?.price_cents!=null?(booking.price_cents/100).toFixed(2):"", "number", `min="0" max="5000" step="0.01" ${convertLead?'required':''}`) +
            `<p class="studio-muted">${convertLead?'Review the estimate and enter the price agreed with the client, including extras.':'Leave blank to use the configured service price for a new booking.'} No payment is collected here.</p>` +
            (convertLead?'<details><summary>View requested service and inspiration</summary><section data-conversion-details></section></details>':'') +
            area(
              "Appointment notes · products, shades and design",
              "notes",
              booking?.notes || "",
            ),
          booking,
        ),
      );
      showNewClient();
      const requestDetails=body.querySelector<HTMLElement>('[data-conversion-details]');
      if(requestDetails&&convertLead&&!demo)void loadBookingEnquiryDetails(requestDetails,convertLead.id);
      return;
    }
    if (kind === "services-starter") {
      show(
        "Use my website prices",
        `<p class="studio-muted">This adds these to your menu so you can book clients yourself. You can change any of them after. Changing a price here does not change the website.</p>${starterServices.map((s) => `<div class="studio-row"><div class="studio-row-main"><strong>${esc(s.name)}</strong><p>${s.duration} min</p></div>${money(s.priceCents)}</div>`).join("")}` +
          form("services.starter", ""),
      );
      return;
    }
    if (kind === "services-link") {
      dialog.close();
      navigate("services");
      return;
    }
    if (kind === "appointment-detail" && appointment) {
      const a = appointment;
      const calendarLink=googleCalendarLink({start_at:a.start_at,end_at:a.end_at,status:a.status});
      show(
        "Appointment",
        `<h3>${esc(a.client_name)}</h3><dl class="studio-details"><div><dt>Service</dt><dd>${esc(a.service_name)}</dd></div><div><dt>When · Toronto</dt><dd>${dateLabel(torontoDate(new Date(a.start_at)))} · ${esc(time(a.start_at))}–${esc(time(a.end_at))}</dd></div><div><dt>${a.repair_of ? "Price" : "Saved service price"}</dt><dd>${a.repair_of ? "Free repair" : money(a.price_cents)}</dd></div>${a.repair_of ? "" : `<div><dt>Paid</dt><dd>${a.paid_cents ? `${money(a.paid_cents)}${a.paid_cents < a.price_cents ? ` of ${money(a.price_cents)}` : ""}` : "Not paid yet"}</dd></div>`}<div><dt>Notes</dt><dd>${esc(a.notes || "No notes yet.")}</dd></div></dl>${badge(a.status)}<div class="studio-actions">${a.phone ? `<a class="studio-button studio-button--light" href="tel:${esc(a.phone)}">Call client</a><a class="studio-button studio-button--light" href="sms:${esc(a.phone)}">Text client</a>` : ""}${calendarLink?`<a class="studio-button studio-button--light" href="${esc(calendarLink)}" target="_blank" rel="noopener noreferrer">${icon("calendar-plus")} Add to Google Calendar</a>`:''}${button("Change or move", "appointment", id, true)}${a.repair_of ? "" : button("Record payment", "payment", id, true)}${repairOpen(a) ? button(`Free repair · until ${dateLabel(torontoDate(new Date(a.start_at + 7 * 86400000)))}`, "repair", id, true) : ""}</div>${state.payments
          .filter((p) => p.appointment_id === a.id)
          .map((p) => `<p>${money(p.amount_cents)} · ${p.method === "etransfer" ? "E-transfer" : p.method === "card" ? "Card" : "Cash"} · ${dateLabel(torontoDate(new Date(p.created_at)))} <button class="studio-link" data-open="payment-remove" data-id="${esc(p.id)}">Remove</button></p>`)
          .join("")}${a.repairs ? `<p class="studio-muted">Free repair booked for this visit.</p>` : ""}<form class="studio-form" data-command="appointment.status" style="margin-top:20px">${hidden(a)}<label>Status<select name="status">${["confirmed", "completed", "cancelled", "no-show"].map((s) => `<option ${s === a.status ? "selected" : ""}>${s}</option>`).join("")}</select></label><p class="studio-form-error" role="alert"></p><button class="studio-button">Save status</button></form><p class="studio-muted" style="margin-top:16px">${state.emails?.on ? `Moving or cancelling emails ${a.email ? "the client" : "clients who gave an email; this one didn't"}.` : "Moving or cancelling does not tell the client. Text them yourself."} It doesn't refund anyone or change a copy you saved in Google Calendar.</p>`,
      );
      return;
    }
    if (kind === "days-off") {
      show(
        "Days off",
        form(
          "block.save",
          `<p class="studio-muted">Clients can't ask for these days online. Booked days have to be moved first.</p><div class="studio-form-grid">${field("First day", "date", date, "date", "required")}${field("Last day", "until", date, "date", "required")}</div>` +
            field("Note for you", "label", "", "text", 'maxlength="120" placeholder="Holiday"'),
        ),
      );
      return;
    }
    if (kind === "block") {
      show(
        "Block time",
        form(
          "block.save",
          `<div class="studio-form-grid">${field("Date · Toronto", "date", date, "date", "required")}${field("Start · Toronto", "time", "09:00", "time", "required")}</div>` +
            field(
              "Length (minutes)",
              "duration",
              60,
              "number",
              'required min="5" max="1440"',
            ) +
            field("Label", "label", "", "text", 'maxlength="120"'),
        ),
      );
      return;
    }
    if (kind === "waitlist") {
      show(
        "Add to waitlist",
        form(
          "waitlist.save",
          select("Client", "clientId", state.clients) +
            area("Availability and service preferences", "notes") +
            check("Client explicitly asked to join the waitlist.", "consent"),
        ),
      );
      return;
    }
    if (kind === "repair" && appointment) {
      show(
        "Book a free repair",
        form(
          "repair.book",
          `<p class="studio-notice">Free within a week of the ${dateLabel(torontoDate(new Date(appointment.start_at)))} visit. No charge is added.</p><input type="hidden" name="appointmentId" value="${esc(id)}"/><div class="studio-form-grid">${field("Date · Toronto", "date", torontoDate(), "date", "required")}${field("Start · Toronto", "time", "10:00", "time", "required")}</div><label>Length<select name="duration"><option value="30">30 minutes</option><option value="45">45 minutes</option><option value="60" selected>1 hour</option></select></label>`,
        ),
      );
      return;
    }
    if (kind === "payment-remove") {
      const p = state.payments.find((x) => x.id === id);
      if (p)
        show(
          "Remove payment",
          form("payment.remove", `<input type="hidden" name="id" value="${esc(id)}"/><input type="hidden" name="version" value="1"/><p>Remove the ${money(p.amount_cents)} you recorded? Use this for a mistake. It doesn't refund anyone.</p>`),
        );
      return;
    }
    if (kind === "payment" && appointment) {
      show(
        "Record a payment received",
        form(
          "payment.record",
          `<p class="studio-notice">Record a payment you already received. This does not charge a card.</p><input type="hidden" name="appointmentId" value="${esc(id)}"/>` +
            field(
              "Amount received (CAD)",
              "amount",
              ((appointment.price_cents || 0) / 100).toFixed(2),
              "number",
              'required min="0.01" max="10000" step="0.01"',
            ) +
            `<label>Method<select name="method"><option value="cash">Cash</option><option value="card">Card paid elsewhere</option><option value="etransfer">E-transfer</option></select></label>` +
            field(
              "Reference (no card or account numbers)",
              "reference",
              "",
              "text",
              'maxlength="120"',
            ),
        ),
      );
      return;
    }
    if (kind === "lead" && lead) {
      const l = lead;
      const open = l.preferredDate && ["pending", "contacted"].includes(l.status);
      const past = isPast(l);
      const priceField = field("Price · CAD before tax", "price", "", "text", 'inputmode="decimal" maxlength="8" placeholder="Leave blank to use the estimate"');
      const resolve = !open
        ? ""
        : past
          ? `<form class="studio-form" data-command="request.resolve"><input type="hidden" name="leadId" value="${esc(id)}"/><p class="studio-notice">This date has passed and it was never confirmed here. What happened?</p>${priceField}<p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-button" name="outcome" value="attended">Came in</button><button class="studio-button studio-button--light" name="outcome" value="no-show">No-show</button><button class="studio-button studio-button--light" name="outcome" value="not-booked">Never booked</button></div></form>`
          : `<form class="studio-form" data-command="request.resolve"><input type="hidden" name="leadId" value="${esc(id)}"/>${priceField}<p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-button" name="outcome" value="confirm">Confirm booking</button><button class="studio-button studio-button--light" name="outcome" value="not-booked">Can't take it</button></div><p class="studio-muted">Confirm adds the client and the appointment for you. Can't take it frees the day. ${state.texts?.on || (state.emails?.on && l.email) ? "Confirm also tells the client. Can't take it doesn't." : "Neither one messages the client."}</p></form>`;
      show(
        l.preferredDate ? "Booking request" : "Appointment enquiry",
        `<h3>${esc(l.name)}</h3>${badge(l.status)}${l.preferredDate ? `<p class="studio-notice"><strong>${dateLabel(l.preferredDate)} · ${esc(l.preferredTime)}</strong> · two hours</p>` : ""}<section data-enquiry-details aria-label="Service and inspiration"></section>${l.notes ? `<p style="margin-top:12px">${esc(l.notes)}</p>` : ""}<div class="studio-actions">${l.phone ? `<a class="studio-button studio-button--light" href="tel:${esc(l.phone)}">Call</a><a class="studio-button studio-button--light" href="sms:${esc(l.phone)}">Text</a>` : ""}${l.preferredDate ? "" : button("Create booking", "convert", id)}</div>${resolve}<details style="margin-top:24px"><summary>Notes and follow-up</summary><form class="studio-form" data-lead="${esc(id)}"><input type="hidden" name="updatedAt" value="${l.updatedAt}"/><label>Status<select name="status">${["pending", "contacted", ...(["confirmed", "declined", "completed"].includes(l.status) || !l.preferredDate ? ["confirmed", "declined", "completed"] : [])].map((s) => `<option ${s === l.status ? "selected" : ""}>${s}</option>`).join("")}</select></label>${field("Follow-up date", "followUpDate", l.followUpDate || "", "date", 'min="2000-01-01" max="2099-12-31"')}${area("Private staff note", "adminNote", l.adminNote || "", 500)}<p class="studio-form-error" role="alert"></p><div class="studio-actions"><button class="studio-button" name="action" value="update">Save</button><button class="studio-button studio-button--light" name="action" value="${l.archivedAt ? "restore" : "archive"}">${l.archivedAt ? "Restore" : "Archive"}</button></div></form></details>`,
      );
      const details=body.querySelector<HTMLElement>('[data-enquiry-details]');
      if(details){if(demo)details.textContent='Service selections and inspiration appear here for submitted requests.';else void loadBookingEnquiryDetails(details,id);}
      return;
    }
    if (kind === "lead-client") {
      convertLead = lead;
      await open("client");
      return;
    }
    if (kind === "manual-lead") {
      show(
        "Add an enquiry",
        form(
          "lead.create",
          field("Name", "name", "", "text", 'required maxlength="120"') +
            field("Phone", "phone", "", "tel", 'required maxlength="40"') +
            `<label>Respond by<select name="contactMethod"><option value="text">Text</option><option value="call">Call</option></select></label><label>Source<select name="source"><option>Phone</option><option>Instagram</option><option>Referral</option><option>Other</option></select></label>` +
            area("Enquiry note", "notes") +
            check("Client asked the studio to respond.", "consent"),
        ),
      );
      return;
    }
    if (kind.startsWith("archive-")) {
      const entity = kind.slice(8),
        table =
          entity === "client"
            ? state.clients
            : entity === "service"
              ? state.services
              : entity === "block"
                ? state.blocks
                : state.waitlist;
      const row = table.find((r) => r.id === id);
      if (row)
        show(
          "Archive record",
          form(
            "record.archive",
            `<input type="hidden" name="entity" value="${entity}"/><p>Archive this ${entity}? Existing history is kept. This does not contact the client.</p>`,
            row,
          ),
        );
      return;
    }
    if (kind === "archived-records") {
      if (demo) {
        show(
          "Archived records",
          "<p>Archived production records will appear here, with restore controls.</p>",
        );
        return;
      }
      const archived = await api("/api/admin/studio-archive");
      show(
        "Archived records",
        Object.entries(archived)
          .map(
            ([entity, rows]) =>
              `<h3>${esc(entity)}</h3>${(rows as Row[]).map((r) => form("record.restore", `<input type="hidden" name="entity" value="${esc(entity)}"/><p>${esc(r.name || r.label || r.id)}</p>`, r)).join("") || '<p class="studio-muted">No archived records.</p>'}`,
          )
          .join(""),
      );
      return;
    }
    if (kind === "export") {
      show(
        "Export private studio data",
        `<p>This download contains client information. Store it securely and do not share it publicly.</p><div class="studio-actions"><button class="studio-button" data-download>Download JSON export</button><button class="studio-link" data-close>Cancel</button></div>`,
      );
      return;
    }
  }
  async function demoSave(raw: Record<string, any>) {
    const id =
        raw.id ||
        "demo-" + Date.now() + "-" + Math.random().toString(16).slice(2),
      version = Date.now();
    let collection: Row[] | undefined, row: Row;
    const a = raw.action;
    if (a === "client.save") {
      collection = fixture!.clients;
      row = {
        ...raw,
        id,
        version,
        marketing_consent_at: raw.marketingConsent ? version : null,
        photo_consent_at: raw.photoConsent ? version : null,
      };
    } else if (a === "service.save") {
      collection = fixture!.services;
      row = {
        ...raw,
        id,
        version,
        price_cents: Math.round(Number(raw.price) * 100),
        duration: Number(raw.duration),
        buffer: Number(raw.buffer),
        active: raw.active ? 1 : 0,
      };
    } else if (a === "appointment.save") {
      collection = fixture!.appointments;
      const service = fixture!.services.find((s) => s.id === raw.serviceId)!,
        client = fixture!.clients.find((c) => c.id === raw.clientId)!;
      const { torontoInstant } = await import("../lib/studio-validation");
      const start = torontoInstant(raw.date, raw.time);
      if (
        collection.some(
          (a) =>
            a.id !== id &&
            a.status !== "cancelled" &&
            a.start_at < start + (service.duration + service.buffer) * 60000 &&
            a.end_at + 15 * 60000 > start,
        ) ||
        fixture!.blocks.some(
          (b) =>
            b.start_at < start + (service.duration + service.buffer) * 60000 &&
            b.end_at > start,
        )
      )
        throw Error(
          "This time overlaps an appointment, buffer or blocked time.",
        );
      row = {
        id,
        version,
        client_id: client.id,
        client_name: client.name,
        phone: client.phone,
        service_id: service.id,
        service_name: service.name,
        price_cents: service.price_cents,
        start_at: start,
        end_at: start + service.duration * 60000,
        status: "confirmed",
        notes: raw.notes,
      };
    } else if (a === "appointment.status") {
      row = fixture!.appointments.find((a) => a.id === id)!;
      Object.assign(row, { status: raw.status, version });
      return;
    } else if (a === "block.save") {
      const { torontoInstant } = await import("../lib/studio-validation");
      const start = torontoInstant(raw.date, raw.time);
      collection = fixture!.blocks;
      row = {
        id,
        version,
        start_at: start,
        end_at: start + Number(raw.duration) * 60000,
        label: raw.label,
      };
    } else if (a === "waitlist.save") {
      if (!raw.consent) throw Error("Confirm the client opted in.");
      collection = fixture!.waitlist;
      row = {
        ...raw,
        id,
        version,
        client_id: raw.clientId,
        client_name: fixture!.clients.find((c) => c.id === raw.clientId)?.name,
        consent_at: version,
      };
    } else if (a === "record.archive") {
      const key = (
        {
          client: "clients",
          service: "services",
          block: "blocks",
          waitlist: "waitlist",
        } as const
      )[raw.entity as "client"];
      const arr = fixture![key];
      arr.splice(
        arr.findIndex((r) => r.id === id),
        1,
      );
      return;
    } else if (a === "payment.record") {
      collection = fixture!.payments;
      row = {
        ...raw,
        id,
        version,
        amount_cents: Number(raw.amountCents),
        appointment_id: raw.appointmentId,
      };
    } else if (a === "lead.create") {
      if (!raw.consent) throw Error("Confirm the client asked for a response.");
      leads.unshift({
        ...raw,
        id,
        version,
        updatedAt: version,
        status: "pending",
        createdAt: version,
      });
      leadTotal = leads.length;
      return;
    } else if (a === "request.resolve") {
      const l = [...leads, ...(fixture!.attention || [])].find((x) => x.id === raw.leadId);
      if (l) l.status = raw.outcome === "not-booked" ? "declined" : raw.outcome === "attended" ? "completed" : "confirmed";
      return;
    } else return;
    const index = collection!.findIndex((r) => r.id === id);
    if (index < 0) collection!.push(row!);
    else collection![index] = row!;
    fixture!.clientCount.total = fixture!.clients.length;
  }
  root.addEventListener("click", async (event) => {
    const el = (event.target as Element).closest<HTMLElement>("button,a");
    if (!el) return;
    try {
      if (el.hasAttribute("data-close")) {
        dialog.close();
        return;
      }
      if (el.dataset.page) {
        event.preventDefault();
        dialog.close();
        convertLead = undefined;
        navigate(el.dataset.page);
        return;
      }
      if (el.hasAttribute("data-signin")) {
        location.reload();
        return;
      }
      if (el.hasAttribute("data-retry")) {
        await load();
        return;
      }
      if (el.dataset.open) {
        await open(el.dataset.open, el.dataset.id);
        return;
      }
      if (el.dataset.date) {
        date = el.dataset.date;
        await load();
        return;
      }
      if (el.dataset.shift) {
        const d = new Date(date + "T12:00Z");
        d.setUTCDate(d.getUTCDate() + Number(el.dataset.shift));
        date = d.toISOString().slice(0, 10);
        await load();
        return;
      }
      if (el.dataset.leadPage) {
        leadPage += Number(el.dataset.leadPage);
        await load();
        return;
      }
      if (el.dataset.clientPage) {
        clientPage += Number(el.dataset.clientPage);
        await load();
        return;
      }
      if (el.hasAttribute("data-download")) {
        if (demo) {
          toast("Demo preview: production exports require staff sign-in.");
          return;
        }
        const r = await staffFetch("/api/admin/studio-export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!r.ok) throw Error("The download could not be made. Please try again.");
        const blob = await r.blob(),
          url = URL.createObjectURL(blob),
          a = document.createElement("a");
        a.href = url;
        a.download = `lalaland-studio-${torontoDate()}.json`;
        a.click();
        URL.revokeObjectURL(url);
        dialog.close();
        toast("Private export downloaded.");
      }
    } catch (e) {
      toast((e as Error).message);
    }
  });
  root.addEventListener("change", async (event) => {
    const el = event.target as HTMLInputElement;
    if (el.name === "clientId") showNewClient();
    if (el.id === "calendar-date" && el.value) {
      date = el.value;
      await load();
    }
  });
  root.addEventListener("submit", async (event) => {
    const f = event.target as HTMLFormElement;
    if (!f.matches("form")) return;
    event.preventDefault();
    const raw = Object.fromEntries(new FormData(f)) as Record<string, any>;
    if (f.id === "client-filter") {
      clientQuery = String(raw.q);
      clientPage = 1;
      await load();
      return;
    }
    if (f.id === "lead-filter") {
      leadQuery = String(raw.q);
      leadStatus = String(raw.status);
      leadView = String(raw.view);
      leadPage = 1;
      await load();
      return;
    }
    const err = f.querySelector<HTMLElement>(".studio-form-error")!,
      submit = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    const controls = f.querySelectorAll<HTMLButtonElement>(
      "button[type=submit],button:not([type])",
    );
    controls.forEach((b) => (b.disabled = true));
    err.textContent = "";
    try {
      let saved: Record<string, any> | null = null;
      if (f.dataset.lead) {
        raw.action = submit?.value || "update";
        if (demo) {
          const l = leads.find((l) => l.id === f.dataset.lead)!;
          Object.assign(l, raw);
          if (raw.action === "archive") leads = leads.filter((x) => x !== l);
        } else await api(`/api/admin/bookings/${f.dataset.lead}`, raw);
      } else {
        raw.action = f.dataset.command;
        if (submit?.name && submit.name !== "action") raw[submit.name] = submit.value;
        for (const name of [
          "marketingConsent",
          "photoConsent",
          "active",
          "consent",
        ])
          raw[name] = !!f.querySelector<HTMLInputElement>(
            `[name=${name}]:checked`,
          );
        if (raw.action === "emails.save")
          raw.on = !!f.querySelector<HTMLInputElement>("[name=on]:checked");
        if (raw.action === "payment.record") {
          raw.amountCents = Math.round(Number(raw.amount) * 100);
          delete raw.amount;
        }
        const send = async (command: Record<string, any>) => (demo ? demoSave(command).then(() => null) : api("/api/admin/studio", command));
        if (raw.action === "appointment.save" && raw.clientId === "new") {
          const client = { action: "client.save", name: raw.newName, phone: raw.newPhone, ...(demo ? { id: `demo-${Date.now()}` } : {}) };
          const made = await send(client);
          raw.clientId = String(made?.id ?? client.id);
          // If the time turns out to be taken, trying again must not add this client twice.
          const picker = f.querySelector("[name=clientId]") as unknown as HTMLSelectElement;
          picker.add(new Option(String(raw.newName), raw.clientId, true, true));
          showNewClient();
        }
        delete raw.newName;
        delete raw.newPhone;
        saved = await send(raw);
      }
      if (raw.action === "request.resolve" && raw.outcome === "confirm") {
        const l = [...leads, ...(state.attention || []), ...(state.requestedBlocks || [])].find((x) => x.id === raw.leadId);
        if (saved?.texted || saved?.emailed) {
          const how = saved?.texted && saved?.emailed ? "texted and emailed" : saved?.texted ? "texted" : "emailed";
          show("Booked", `<p class="studio-notice">${esc(l?.name || "The client")} is on your calendar. We ${how} them the booking and their private page link.</p><div class="studio-actions"><button class="studio-link" type="button" data-close>Done</button></div>`);
          await load();
          return;
        }
        const first = String(l?.name || "").split(/\s+/)[0];
        let link = "";
        if (saved?.clientId)
          link = await clientLink(String(saved.clientId)).catch(() => "");
        const msg = `Hi ${first}, you're booked at La La Land Nails on ${l ? dateLabel(l.preferredDate) : ""} at ${l?.preferredTime || ""}. See you then!${link ? ` Your visit details and a quick form: ${link}` : ""}`;
        show("Booked", `<p class="studio-notice">${esc(l?.name || "The client")} is on your calendar. They haven't been told yet.</p><div class="studio-actions">${l?.phone ? `<a class="studio-button" href="sms:${esc(l.phone)}?&body=${encodeURIComponent(msg)}">Text them</a>` : ""}<button class="studio-link" type="button" data-close>Done</button></div>`);
        await load();
        return;
      }
      dialog.close();
      toast(demo ? "Saved in this demo only." : raw.action === "texts.test" ? "Test text sent." : raw.action === "texts.off" ? "Texts are off." : raw.action === "emails.test" ? "Test email sent." : raw.action === "ask.done" ? "Marked as done." : "Saved.");
      await load();
    } catch (e) {
      err.textContent = (e as Error).message;
      if (e instanceof SignedOutError) {
        err.textContent = "You've been signed out, so this wasn't saved. ";
        err.insertAdjacentHTML("beforeend", signInButton);
      }
      err.tabIndex = -1;
      err.focus();
    } finally {
      controls.forEach((b) => (b.disabled = false));
    }
  });
  window.addEventListener("hashchange", () => {
    const next = location.hash.slice(1);
    if (pages.some((p) => p[0] === next)) {
      page = next;
      openPage();
    }
  });
  if (!demo) {
    document.addEventListener("visibilitychange", () => void refresh());
    window.addEventListener("online", () => void refresh());
    navigator.serviceWorker?.register("/studio-sw.js", { scope: "/admin" }).catch(() => {});
  }
  await load();
}

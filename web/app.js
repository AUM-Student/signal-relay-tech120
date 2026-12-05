"use strict";

const AREAS = [
  { route: "clients", label: "Clients", name: "ClientManagement", color: "#efddff", summary: "Register event organizers and see their rental history." },
  { route: "inventory", label: "Inventory", name: "EquipmentInventory", color: "#def676", summary: "Catalog serialized gear and see its current condition." },
  { route: "reservations", label: "Reservations", name: "RentalReservations", color: "#ffd3e8", summary: "Match available equipment to an event and reserve it." },
  { route: "dispatch", label: "Dispatch", name: "DispatchAndReturns", color: "#ded0ff", summary: "Check gear out, confirm returns and flag damage." },
  { route: "maintenance", label: "Maintenance", name: "EquipmentMaintenance", color: "#ffe1a0", summary: "Record faults, take gear out of circulation and clear it after service." }
];
const OVERVIEW = { route: "overview", label: "Overview" };
const CONTACT = { route: "contact", label: "Contact Us", summary: "Ask about rentals, equipment availability, or an existing reservation." };
const LOGIN = { route: "login", label: "Sign In" };
const SIGNUP = { route: "signup", label: "Sign Up" };
const ADMIN = { route: "admin", label: "Admin Panel", caption: "Workspace administration",
  color: "#def676", summary: "Review staff access requests and manage customer inquiries." };
const PAGES = [OVERVIEW, ...AREAS, CONTACT, LOGIN, SIGNUP, ADMIN];
const SERVER_FORMS = new Set(["signin", "signup", "contact"]);
const CATEGORIES = ["Audio", "Lighting", "Projection", "Staging"];
const STORAGE_KEY = "tech120.fa26.signal-relay.v1";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const embedded = window.parent !== window;
const main = document.querySelector("main");
const nav = document.querySelector("#nav");
const menu = document.querySelector("#menu");
const notice = document.querySelector("#notice");
const sessionControls = document.querySelector("#session-controls");
let connected = false;
let account = null;
let admin = null;
let pendingRequest;
let noteTimer;
let storageAvailable = true;

function shiftDate(offset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const pad = (part) => String(part).padStart(2, "0");
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}

function seed() {
  return {
    sequence: 103,
    clients: [
      { id: "CL-101", name: "Mosaic Events", email: "events@mosaic.example" },
      { id: "CL-102", name: "Dayline Productions", email: "stage@dayline.example" }
    ],
    gear: [
      { id: "AUD-01", name: "Wireless microphone kit", category: "Audio", uses: 3 },
      { id: "AUD-02", name: "Compact digital mixer", category: "Audio", uses: 0 },
      { id: "LGT-01", name: "Bi-color LED panel", category: "Lighting", uses: 1 },
      { id: "LGT-02", name: "Moving-head spotlight", category: "Lighting", uses: 2 },
      { id: "PRJ-01", name: "Short-throw projector", category: "Projection", uses: 1 },
      { id: "STG-01", name: "Portable riser set", category: "Staging", uses: 0 }
    ],
    bookings: [
      { id: "R-101", client: "CL-101", asset: "LGT-01", event: "Mosaic brand launch", start: shiftDate(), end: shiftDate(1), status: "Reserved" },
      { id: "R-102", client: "CL-102", asset: "AUD-01", event: "Dayline live session", start: shiftDate(-2), end: shiftDate(), status: "Out", checkedOut: shiftDate(-2) }
    ],
    tickets: [
      { id: "M-103", asset: "LGT-02", issue: "Intermittent pan motor during bench test.", opened: shiftDate(), status: "Open" }
    ]
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
    const initial = seed();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  } catch {
    storageAvailable = false;
    return seed();
  }
}

let data;

function commit(next) {
  if (storageAvailable) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      throw new Error("The browser could not save this change. Check available browser storage and try again.");
    }
  }
  data = next;
}

function esc(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character]);
}

function notify(message) {
  clearTimeout(noteTimer);
  notice.textContent = message;
  notice.scrollIntoView({ block: "nearest" });
  noteTimer = setTimeout(() => { notice.textContent = ""; }, 6200);
}

function nextId(state, prefix) {
  state.sequence += 1;
  return prefix + "-" + state.sequence;
}

function byId(rows, id) {
  return rows.find((row) => row.id === id);
}

function requiredRow(rows, id) {
  const row = byId(rows, id);
  if (!row) throw new Error("This record is no longer available. Refresh the view and choose again.");
  return row;
}

function assetState(state, assetId) {
  if (state.tickets.some((ticket) => ticket.asset === assetId && ticket.status === "Open")) return "Service hold";
  if (state.bookings.some((booking) => booking.asset === assetId && booking.status === "Out")) return "Out";
  return "Ready";
}

function recommendations(state, category, start, end) {
  return state.gear.filter((gear) => (
    gear.category === category &&
    assetState(state, gear.id) === "Ready" &&
    !state.bookings.some((booking) => (
      booking.asset === gear.id && booking.status === "Reserved" &&
      booking.start <= end && start <= booking.end
    ))
  )).sort((left, right) => left.uses - right.uses || left.id.localeCompare(right.id));
}

function validateDates(start, end) {
  if (!start || !end || start < shiftDate() || end < start) {
    throw new Error("Choose a pickup date from today onward and a return date on or after pickup.");
  }
}

function openTicket(state, asset, issue) {
  const ticket = { id: nextId(state, "M"), asset, issue, opened: shiftDate(), status: "Open" };
  state.tickets.unshift(ticket);
  return ticket;
}

function badge(label) {
  const tone = ["Ready", "Closed", "Returned", "Active", "Resolved"].includes(label) ? "good"
    : ["Service hold", "Overdue", "Blocked", "Open", "Pending", "Suspended"].includes(label) ? "alert" : "";
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}

function record(title, details, status = "", controls = "") {
  return `<article class="record"><div class="record-grid"><h3>${esc(title)}</h3>${status ? badge(status) : ""}</div>
    ${details.map((detail) => `<p>${esc(detail)}</p>`).join("")}${controls ? `<div class="actions">${controls}</div>` : ""}</article>`;
}

function list(items, emptyText) {
  return items.length ? items.join("") : `<p class="empty">${esc(emptyText)}</p>`;
}

function panel(title, contents) {
  return `<section class="panel"><h2>${title}</h2>${contents}</section>`;
}

function pageHead(page) {
  const name = page.name ? page.name + "_TECH120_Fa26" : page.caption || "Signal Relay Support";
  return `<header class="page-head" style="--signal:${page.color || "#efddff"}">
    <div class="technical">${name}</div><h1>${page.label}</h1><p>${page.summary}</p></header>`;
}

function split(left, right) {
  return `<div class="page-grid"><div>${left}</div><div>${right}</div></div>`;
}

function form(name, fields, submit) {
  return `<form class="fields" data-form="${name}">${fields}<div class="form-error" role="alert"></div>
    <button class="primary" type="submit">${submit}</button></form>`;
}

function input(label, name, attributes) {
  return `<label>${label}<input name="${name}" ${attributes}></label>`;
}

function select(label, name, options, first) {
  return `<label>${label}<select name="${name}" aria-label="${label}" required>
    <option value="">${esc(first)}</option>
    ${options.map(([value, title]) => `<option value="${esc(value)}">${esc(title)}</option>`).join("")}
    </select></label>`;
}

function memo(label, name, limit = 350) {
  return `<label>${label}<textarea name="${name}" maxlength="${limit}" required></textarea></label>`;
}

function action(label, method, id) {
  return `<button data-action="${method}" data-id="${esc(id)}">${label}</button>`;
}

function gearLabel(item) {
  return item.id + " · " + item.name;
}

function bookingDetails(booking) {
  const gear = byId(data.gear, booking.asset);
  const client = byId(data.clients, booking.client);
  return [
    booking.id + " · " + client.name + " · " + gearLabel(gear),
    booking.start + " through " + booking.end,
    ...(booking.returnedOn ? ["Returned " + booking.returnedOn + " · " +
      (booking.condition === "damaged" ? "Fault reported" : "Ready for hire") +
      (booking.returnNotes ? " · " + booking.returnNotes : "")] : [])
  ];
}

function overview() {
  const counts = account ? [
    ["Catalogued equipment", data.gear.length, "#b690f5"],
    ["Confirmed reservations", data.bookings.filter((item) => item.status === "Reserved").length, "#f082bd"],
    ["Checked out", data.bookings.filter((item) => item.status === "Out").length, "#b4d739"],
    ["Open service tickets", data.tickets.filter((item) => item.status === "Open").length, "#eeb652"]
  ] : [];
  const primary = account ? ["reservations", "New reservation"] : ["login", "Sign in to operations"];
  const secondary = account ? ["dispatch", "Open dispatch"] : ["contact", "Contact Us"];
  return `<section class="hero"><div class="hero-copy">
    <p class="eyebrow">Event equipment rental</p>
    <h1>Signal <em>Relay.</em></h1>
    <p>Manage event gear from reservation and dispatch through return and service.</p>
    <div class="actions"><a class="button primary" href="#${primary[0]}">${primary[1]} <span class="diagonal" aria-hidden="true"></span></a>
    <a class="button secondary" href="#${secondary[0]}">${secondary[1]}</a></div>
    </div></section>
    ${account ? `<section class="metrics" aria-label="Live operations summary">
    ${counts.map(([label, value, color]) => `<div class="metric" style="--signal:${color}"><div class="metric-label">${label}</div><strong>${value}</strong></div>`).join("")}
    </section>` : ""}
    <section class="operations"><div class="section-title"><h2>Operations</h2><span>Five connected workspaces</span></div>
    <div class="workflow">${AREAS.map((area) => `<a href="#${area.route}" style="--signal:${area.color}">
      <span class="arrow diagonal" aria-hidden="true"></span>
      <h3>${area.label}</h3><p>${area.summary}</p></a>`).join("")}</div></section>`;
}

function clientsPage() {
  const fields = input("Client or company name", "name", 'required maxlength="80"') +
    input("Email address", "email", 'type="email" required maxlength="120"');
  const records = data.clients.map((client) => {
    const rentals = data.bookings.filter((booking) => booking.client === client.id);
    return record(client.name, [client.id + " · " + client.email,
      ...rentals.map((booking) => booking.event + " · " + booking.status + " · " + booking.id)]);
  });
  return split(panel("Register a client", form("client", fields, "Add client")),
    panel("Client directory", list(records, "No clients have been registered.")));
}

function inventoryPage() {
  const fields = input("Asset tag", "id", 'required maxlength="20" placeholder="e.g. LGT-14"') +
    input("Equipment name", "name", 'required maxlength="80"') +
    select("Category", "category", CATEGORIES.map((category) => [category, category]), "Select a category");
  const records = data.gear.map((gear) => record(gearLabel(gear),
    [gear.category + " · " + gear.uses + " recorded checkouts"], assetState(data, gear.id)));
  return split(panel("Register equipment", form("gear", fields, "Add equipment")),
    panel("Equipment register", `<p class="hint">Ready indicates current condition. Check Reservations to verify availability for specific dates.</p>` +
      list(records, "No equipment has been registered.")));
}

function reservationsPage() {
  const today = shiftDate();
  const fields = select("Client", "client", data.clients.map((client) => [client.id, client.name]), "Select a client") +
    input("Event name", "event", 'required maxlength="80"') +
    select("Equipment category", "category", CATEGORIES.map((category) => [category, category]), "Select a category") +
    `<div class="pair">${input("Pickup date", "start", `type="date" min="${today}" value="${today}" required`)}
    ${input("Return date", "end", `type="date" min="${today}" value="${shiftDate(1)}" required`)}</div>
    <label>Recommended equipment<select name="asset" aria-label="Recommended equipment" required disabled><option value="">Choose a category and dates</option></select></label>
    <p class="hint" id="match-result" aria-live="polite">Eligible units are ranked by fewest recorded checkouts.</p>`;
  const records = data.bookings.map((booking) => record(booking.event, bookingDetails(booking),
    booking.status, booking.status === "Reserved" ? action("Cancel reservation", "cancel", booking.id) : ""));
  return split(panel("Create a reservation", form("reservation", fields, "Confirm reservation")),
    panel("Reservation ledger", list(records, "No reservations have been recorded.")));
}

function dispatchPage() {
  const today = shiftDate();
  const bookings = data.bookings.filter((booking) => ["Reserved", "Out"].includes(booking.status));
  const outgoing = bookings.filter((booking) => booking.status === "Reserved").map((booking) => {
    const state = assetState(data, booking.asset);
    const inWindow = booking.start <= today && today <= booking.end;
    const details = bookingDetails(booking);
    if (state !== "Ready") details.push("Equipment " + state.toLowerCase() + ". Resolve the hold or cancel and rebook.");
    else if (!inWindow) details.push(today < booking.start ? "Checkout opens on the pickup date." : "Pickup window expired. Cancel and rebook.");
    return record(booking.event, details, state !== "Ready" ? "Blocked" : "Reserved",
      state === "Ready" && inWindow ? action("Check out", "checkout", booking.id) : "");
  });
  const incoming = bookings.filter((booking) => booking.status === "Out").map((booking) => {
    const fields = `<input type="hidden" name="id" value="${esc(booking.id)}">` +
      select("Return condition", "condition", [["good", "Ready for hire"], ["damaged", "Has a fault or damage"]], "Select condition") +
      `<label>Return notes <textarea name="notes" maxlength="350" placeholder="Required for a fault or damage"></textarea></label>`;
    return record(booking.event, bookingDetails(booking), booking.end < today ? "Overdue" : "Out") +
      form("return", fields, "Record return");
  });
  return split(panel("Pickup queue", list(outgoing, "No equipment is awaiting pickup.")),
    panel("Returns queue", list(incoming, "No equipment is checked out.")));
}

function maintenancePage() {
  const options = data.gear.filter((gear) => assetState(data, gear.id) === "Ready")
    .map((gear) => [gear.id, gearLabel(gear)]);
  const fields = select("Equipment", "asset", options, "Select ready equipment") +
    memo("Fault or inspection reason", "issue");
  const records = data.tickets.map((ticket) => {
    const gear = byId(data.gear, ticket.asset);
    const detail = [gear.name, ticket.issue, "Opened " + ticket.opened];
    if (ticket.resolution) detail.push("Resolved " + ticket.closed + " · " + ticket.resolution);
    return record(ticket.id + " · " + gear.id, detail, ticket.status) +
      (ticket.status === "Open" ? form("closeTicket", `<input type="hidden" name="id" value="${esc(ticket.id)}">` +
        input("Service action or inspection result", "resolution", 'required maxlength="200"'), "Close ticket and release gear") : "");
  });
  return split(panel("Open a service ticket", form("ticket", fields, "Place on service hold")),
    panel("Service register", list(records, "No service tickets have been recorded.")));
}

function contactPage() {
  const fields = input("Your name", "name", 'required maxlength="80" autocomplete="name"') +
    input("Email address", "email", 'type="email" required maxlength="120" autocomplete="email"') +
    select("Topic", "topic", [["Rentals", "Rentals"], ["Equipment", "Equipment"], ["Website feedback", "Website feedback"]], "Choose a topic") +
    memo("Message", "message", 1000);
  return split(panel("Send an inquiry", form("contact", fields, "Submit inquiry")),
    panel("How can we help?", '<dl class="support-topics"><dt>Rentals</dt><dd>Share your event date and the equipment you need.</dd><dt>Equipment</dt><dd>Ask about a specific unit or include its asset tag.</dd><dt>Existing reservations</dt><dd>Include your reservation reference so the team can find your booking.</dd></dl>'));
}

function authPage(signup) {
  const title = signup ? "Create a staff account" : "Sign in to Signal Relay";
  const name = signup ? input("Full name", "name", 'required maxlength="80" autocomplete="name"') : "";
  const email = input("Email address", "email", 'type="email" required maxlength="120" autocomplete="username"');
  const password = input("Password", "password",
    signup ? 'type="password" required minlength="12" maxlength="128" autocomplete="new-password"'
      : 'type="password" required maxlength="128" autocomplete="current-password"');
  const confirm = signup ? input("Confirm password", "confirm", 'type="password" required minlength="12" maxlength="128" autocomplete="new-password"') : "";
  const hint = signup ? '<p class="hint">Use at least 12 characters. A workspace administrator approves staff access.</p>' : "";
  const link = signup ? '<a href="#login">Already registered? Sign in</a>' : '<a href="#signup">Need a staff account? Sign up</a>';
  return `<section class="auth-layout">
    <div class="auth-intro"><p class="eyebrow">Signal Relay workspace</p><h1>${signup ? "Sign Up" : "Sign In"}</h1>
    <p>${signup ? "Request access to rental operations." : "Access reservations, dispatch, inventory and service."}</p></div>
    ${panel(title, form(signup ? "signup" : "signin", name + email + password + confirm + hint,
      signup ? "Request account" : "Sign in") + `<p class="auth-link">${link}</p>`)}
    </section>`;
}

function adminPage() {
  const staff = admin.accounts.map((item) => {
    const controls = item.role === "admin" ? "" : action(
      item.status === "active" ? "Suspend" : item.status === "pending" ? "Approve" : "Reactivate",
      item.status === "active" ? "suspend" : "activate", item.id
    );
    return record(item.name, [item.email, item.role === "admin" ? "Administrator" : "Staff", "Created " + item.created],
      item.status[0].toUpperCase() + item.status.slice(1), controls);
  });
  const inquiries = admin.messages.map((item) => record("SR-" + String(item.id).padStart(4, "0") + " · " + item.topic,
    [item.name + " · " + item.email, item.created, item.message], item.status === "open" ? "Open" : "Resolved",
    item.status === "open" ? action("Mark resolved", "resolve", item.id) : ""));
  return `<div class="admin-toolbar"><button type="button" data-action="refresh">Refresh panel</button></div>` +
    split(panel("Staff accounts", list(staff, "No staff accounts yet.")),
      panel("Support inbox", list(inquiries, "No inquiries yet.")));
}

const VIEWS = {
  overview, clients: clientsPage, inventory: inventoryPage, reservations: reservationsPage,
  dispatch: dispatchPage, maintenance: maintenancePage, contact: contactPage,
  login: () => authPage(false), signup: () => authPage(true), admin: adminPage
};

function requestedPage() {
  const route = location.hash.slice(1);
  return PAGES.find((item) => item.route === route) || OVERVIEW;
}

function render() {
  const requested = requestedPage();
  const requiresAccount = AREAS.includes(requested) || requested === ADMIN;
  const page = requiresAccount && !account ? LOGIN : account && [LOGIN, SIGNUP].includes(requested) ? OVERVIEW : requested;
  const visible = account ? [OVERVIEW, ...AREAS, CONTACT, ...(account.role === "admin" ? [ADMIN] : [])]
    : [OVERVIEW, CONTACT, LOGIN, SIGNUP];
  document.title = "Signal Relay | " + page.label;
  nav.innerHTML = visible.map(({ route, label }) => `<a href="#${route}"${route === page.route ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  sessionControls.innerHTML = account ? `<button class="signout" type="button" data-action="signout" title="${esc(account.email)}">Sign out</button>`
    : '<span class="edition">TECH 120 <b>•</b> FA26</span>';
  if (!connected) {
    main.innerHTML = embedded ? '<p class="empty" role="status">Connecting to the workspace…</p>'
      : '<p class="empty">Start the application through Streamlit to access the workspace.</p>';
    return;
  }
  if (page === ADMIN && !admin) {
    main.innerHTML = pageHead(ADMIN) + '<p class="empty">Administrator access is required.</p>';
    return;
  }
  const storageWarning = account && !storageAvailable ? '<p class="empty" role="status">Browser storage is unavailable. Rental records are kept for this visit.</p>' : "";
  const heading = [OVERVIEW, LOGIN, SIGNUP].includes(page) ? "" : pageHead(page);
  main.innerHTML = storageWarning + heading + VIEWS[page.route]();
  if (page.route === "reservations") updateOptions(main.querySelector("form"));
}

function updateOptions(reservationForm) {
  const { category, start, end, asset } = reservationForm.elements;
  const result = reservationForm.querySelector("#match-result");
  const previous = asset.value;
  let eligible = [];
  let text = "Choose an equipment category and valid dates.";
  if (category.value) {
    try {
      validateDates(start.value, end.value);
      eligible = recommendations(data, category.value, start.value, end.value);
      text = eligible.length
        ? eligible.length + " eligible unit(s), ranked by fewest recorded checkouts. Top match selected by default."
        : "No eligible equipment for these dates. Try different dates or a different category.";
    } catch (error) {
      text = error.message;
    }
  }
  asset.innerHTML = eligible.length
    ? eligible.map((gear) => `<option value="${esc(gear.id)}">${esc(gearLabel(gear))}</option>`).join("")
    : '<option value="">No equipment selected</option>';
  if (eligible.some((gear) => gear.id === previous)) asset.value = previous;
  asset.disabled = !eligible.length;
  result.textContent = text;
}

function validEmail(email) {
  if (!EMAIL_PATTERN.test(email)) throw new Error("Enter a valid email address.");
}

function book(state, values) {
  requiredRow(state.clients, values.client);
  validateDates(values.start, values.end);
  const asset = recommendations(state, values.category, values.start, values.end)
    .find((gear) => gear.id === values.asset);
  if (!asset) throw new Error("No eligible equipment is selected. Check the category, dates and availability.");
  const id = nextId(state, "R");
  state.bookings.unshift({
    id, client: values.client, asset: asset.id, event: values.event,
    start: values.start, end: values.end, status: "Reserved"
  });
  return "Reservation " + id + " confirmed.";
}

const SUBMIT = {
  client(state, { name, email }) {
    validEmail(email);
    if (state.clients.some((client) => client.email.toLowerCase() === email.toLowerCase())) {
      throw new Error("That email is already registered to a client.");
    }
    state.clients.unshift({ id: nextId(state, "CL"), name, email });
    return "Client added and available for reservations.";
  },
  gear(state, { id, name, category }) {
    const tag = id.toUpperCase();
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(tag)) throw new Error("Use letters, digits and single hyphens in the asset tag.");
    if (byId(state.gear, tag)) throw new Error("That asset tag already exists.");
    state.gear.unshift({ id: tag, name, category, uses: 0 });
    return tag + " added to the equipment register.";
  },
  reservation: book,
  return(state, { id, condition, notes = "" }) {
    const booking = requiredRow(state.bookings, id);
    if (booking.status !== "Out") throw new Error("Only checked-out equipment can be returned.");
    if (condition === "damaged" && !notes) throw new Error("Describe the fault or damage before recording the return.");
    booking.status = "Returned";
    booking.returnedOn = shiftDate();
    booking.condition = condition;
    booking.returnNotes = notes;
    if (condition === "damaged") {
      const ticket = openTicket(state, booking.asset, notes);
      return "Return recorded. Service ticket " + ticket.id + " opened and gear placed on hold.";
    }
    return "Return recorded. Equipment is ready for hire.";
  },
  ticket(state, { asset, issue }) {
    requiredRow(state.gear, asset);
    if (assetState(state, asset) !== "Ready") throw new Error("Select equipment that is currently ready.");
    const ticket = openTicket(state, asset, issue);
    return ticket.id + " opened. Equipment is now on service hold.";
  },
  closeTicket(state, { id, resolution }) {
    const ticket = requiredRow(state.tickets, id);
    if (ticket.status !== "Open") throw new Error("That ticket is already closed.");
    ticket.status = "Closed";
    ticket.resolution = resolution;
    ticket.closed = shiftDate();
    return id + " closed. Equipment released.";
  }
};

const ACTION = {
  cancel(state, id) {
    const booking = requiredRow(state.bookings, id);
    if (booking.status !== "Reserved") throw new Error("Only confirmed reservations can be cancelled.");
    booking.status = "Cancelled";
    return "Reservation " + id + " cancelled. Dates released.";
  },
  checkout(state, id) {
    const booking = requiredRow(state.bookings, id);
    const today = shiftDate();
    if (booking.status !== "Reserved" || today < booking.start || today > booking.end) {
      throw new Error("Checkout requires a confirmed reservation within its pickup window.");
    }
    if (assetState(state, booking.asset) !== "Ready") throw new Error("This equipment is unavailable for checkout.");
    booking.status = "Out";
    booking.checkedOut = today;
    requiredRow(state.gear, booking.asset).uses += 1;
    return booking.asset + " checked out.";
  }
};

async function changeState(operation) {
  await request("authorize");
  function apply() {
    const next = structuredClone(storageAvailable ? load() : data);
    const message = operation(next);
    commit(next);
    render();
    notify(message);
  }
  if (storageAvailable && navigator.locks) {
    await navigator.locks.request(STORAGE_KEY, apply);
  } else {
    apply();
  }
}

main.addEventListener("submit", async (event) => {
  event.preventDefault();
  const activeForm = event.target;
  const errorBox = activeForm.querySelector(".form-error");
  const button = activeForm.querySelector('[type="submit"]');
  try {
    const values = Object.fromEntries(
      [...new FormData(activeForm)].map(([key, value]) => [key, ["password", "confirm"].includes(key) ? value : value.trim()])
    );
    if ([...activeForm.querySelectorAll("[required]")].some((field) => !values[field.name])) {
      throw new Error("Complete all required fields and select available options.");
    }
    button.disabled = true;
    const method = activeForm.dataset.form;
    if (SERVER_FORMS.has(method)) {
      const reply = await request(method, values);
      if (reply.route) openRoute(reply.route);
      else activeForm.reset();
      notify(reply.message);
    } else {
      await changeState((state) => SUBMIT[method](state, values));
    }
  } catch (error) {
    if (errorBox.isConnected) errorBox.textContent = error.message;
    else notify(error.message);
    if (activeForm.elements.password) activeForm.elements.password.value = "";
    if (activeForm.elements.confirm) activeForm.elements.confirm.value = "";
  } finally {
    button.disabled = false;
  }
});

main.addEventListener("change", (event) => {
  const reservationForm = event.target.closest('[data-form="reservation"]');
  if (reservationForm && ["category", "start", "end"].includes(event.target.name)) updateOptions(reservationForm);
});

function toggleMenu(open) {
  nav.classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
}

menu.addEventListener("click", () => toggleMenu(menu.getAttribute("aria-expanded") !== "true"));

function openRoute(route) {
  history.replaceState(null, "", "#" + route);
  toggleMenu(false);
  render();
  main.focus({ preventScroll: true });
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const method = button.dataset.action;
  button.disabled = true;
  try {
    if (Object.hasOwn(ACTION, method)) {
      await changeState((state) => ACTION[method](state, button.dataset.id));
      return;
    }
    const id = Number(button.dataset.id);
    const reply = ["activate", "suspend"].includes(method)
      ? await request("setAccount", { id, status: method === "activate" ? "active" : "suspended" })
      : await request(method, { id });
    if (reply.route) openRoute(reply.route);
    else render();
    if (reply.message) notify(reply.message);
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  main.focus();
});

window.addEventListener("hashchange", () => {
  clearTimeout(noteTimer);
  notice.textContent = "";
  toggleMenu(false);
  render();
  main.focus({ preventScroll: true });
  if (embedded && window.frameElement) window.frameElement.scrollIntoView({ block: "start" });
  else window.scrollTo(0, 0);
});

window.addEventListener("storage", (event) => {
  if (account && event.key === STORAGE_KEY && event.newValue) {
    data = JSON.parse(event.newValue);
    render();
  }
});

function send(type, fields = {}) {
  window.parent.postMessage({ isStreamlitMessage: true, type, ...fields }, location.origin);
}

function request(action, fields = {}) {
  if (!connected) return Promise.reject(new Error("The workspace is unavailable."));
  if (pendingRequest) return Promise.reject(new Error("Please wait for the current request to finish."));
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingRequest = undefined;
      reject(new Error("The request did not finish. Check your connection and refresh the page."));
    }, 18000);
    pendingRequest = { id, resolve, reject, timer };
    send("streamlit:setComponentValue", { value: { id, action, fields }, dataType: "json" });
  });
}

render();

if (embedded) {
  document.documentElement.classList.add("embedded");
  const resize = () => send("streamlit:setFrameHeight", { height: Math.ceil(document.body.getBoundingClientRect().height) });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== "streamlit:render") return;
    const { account: current, admin: currentAdmin, reply } = event.data.args;
    const accountChanged = account?.id !== current?.id;
    account = current;
    admin = currentAdmin;
    if (accountChanged && account) data = load();
    if (!connected || accountChanged) {
      connected = true;
      if (accountChanged && !account) openRoute("login");
      else render();
    }
    if (pendingRequest && reply?.id === pendingRequest.id) {
      const { resolve, reject, timer } = pendingRequest;
      clearTimeout(timer);
      pendingRequest = undefined;
      if (reply.ok) resolve(reply);
      else reject(new Error(reply.message));
    }
    resize();
  });
  send("streamlit:componentReady", { apiVersion: 1 });
  new ResizeObserver(resize).observe(document.body);
  resize();
}

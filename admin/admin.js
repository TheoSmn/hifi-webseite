// HiFi Admin-Bereich: Login + gemeinsame Lagerliste mit Verlauf
(() => {
  const $ = (id) => document.getElementById(id);
  const MWST = 1.2;

  let items = [];
  let editingId = null; // Zahl = bestehender Eintrag, "new" = neuer Eintrag
  let filter = "";

  // Verlauf
  const openLogs = new Set(); // Artikel, deren Verlauf gerade offen ist
  const logCache = new Map(); // Artikel-ID -> { entries } | { loading } | { error }
  const openEntries = new Set(); // aufgeklappte Verlaufseinträge (ID)

  const eur = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
  const int = new Intl.NumberFormat("de-AT");
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmtTime = (ms) =>
    ms ? new Date(ms).toLocaleString("de-AT", { dateStyle: "short", timeStyle: "short" }) : "";

  const FELDER = {
    artikelnummer: ["Artikelnummer", "text"],
    name: ["Produktname", "text"],
    ek_netto: ["Einkaufspreis netto", "eur"],
    vk_netto: ["Verkaufspreis netto", "eur"],
    eingekauft: ["Eingekauft", "int"],
    verkauft: ["Verkauft", "int"],
    bestand: ["Lagerbestand", "int"],
  };
  const AKTIONEN = {
    erstellt: "Neu angelegt",
    bearbeitet: "Bearbeitet",
    eingekauft: "Eingekauft",
    verkauft: "Verkauft",
    geloescht: "Gelöscht",
    startbestand: "Startbestand",
  };

  const fmtVal = (feld, v) => {
    if (v === null || v === undefined) return "–";
    const typ = (FELDER[feld] || [])[1];
    return typ === "eur" ? eur.format(v) : typ === "int" ? int.format(v) : String(v);
  };
  const feldName = (feld) => (FELDER[feld] || [feld])[0];

  // Gleiche Logik wie auf dem Server (functions/lib/lager.js), hier nur für die Vorschau im Fenster
  function diffItems(alt, neu) {
    const changes = [];
    for (const feld of ["artikelnummer", "name", "ek_netto", "vk_netto", "eingekauft", "verkauft"]) {
      const a = alt ? alt[feld] : null;
      const n = neu ? neu[feld] : null;
      if (a !== n) changes.push({ feld, alt: a, neu: n });
    }
    const bestand = (x) => (x ? x.eingekauft - x.verkauft : null);
    if (bestand(alt) !== bestand(neu)) changes.push({ feld: "bestand", alt: bestand(alt), neu: bestand(neu) });
    return changes;
  }

  function changeText(c) {
    if (c.alt === null) return `${feldName(c.feld)}: ${fmtVal(c.feld, c.neu)}`;
    if (c.neu === null) return `${feldName(c.feld)}: ${fmtVal(c.feld, c.alt)}`;
    return `${feldName(c.feld)}: ${fmtVal(c.feld, c.alt)} → ${fmtVal(c.feld, c.neu)}`;
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      credentials: "same-origin",
      headers: options.body ? { "Content-Type": "application/json" } : {},
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && path !== "/api/admin/login") {
      showLogin();
      throw new Error("Bitte erneut anmelden");
    }
    if (!res.ok) {
      const err = new Error(data.error || `Fehler ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ---------- Login ---------- */
  function showLogin() {
    if ($("noteDialog").open) $("noteDialog").close();
    $("adminView").hidden = true;
    $("loginView").hidden = false;
    $("loginForm").username.focus();
  }

  function showAdmin(username) {
    $("loginView").hidden = true;
    $("adminView").hidden = false;
    $("userName").textContent = username;
    load();
  }

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector("button");
    $("loginError").textContent = "";
    btn.disabled = true;
    try {
      const { username } = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ username: form.username.value, password: form.password.value }),
      });
      form.password.value = "";
      showAdmin(username);
    } catch (err) {
      $("loginError").textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/admin/logout", { method: "POST" }); } catch {}
    items = [];
    editingId = null;
    openLogs.clear();
    logCache.clear();
    showLogin();
  });

  /* ---------- Daten ---------- */
  async function load() {
    try {
      const data = await api("/api/lager");
      items = data.items;
      setError("");
      $("lastSync").textContent = `Stand: ${fmtTime(Date.now())} — die Liste aktualisiert sich automatisch alle 30 Sekunden.`;
      // Offene Verläufe neu laden, wenn jemand anderes etwas geändert hat
      for (const id of [...openLogs]) {
        const it = items.find((x) => x.id === id);
        if (!it) { openLogs.delete(id); continue; }
        const cached = logCache.get(id);
        if (!cached?.entries || cached.entries.length !== it.log_count) fetchLog(id);
      }
      render();
    } catch (err) {
      setError(err.message);
    }
  }

  function setError(msg) {
    $("tableError").textContent = msg;
    $("tableError").hidden = !msg;
  }

  // Nach einer erfolgreichen Änderung: Artikel ersetzen, Verlaufszähler erhöhen, offenen Verlauf neu laden
  function applyChange(item) {
    const old = items.find((x) => x.id === item.id);
    const updated = { ...item, log_count: (old?.log_count || 0) + 1 };
    items = old ? items.map((x) => (x.id === item.id ? updated : x)) : [...items, updated];
    if (openLogs.has(item.id)) fetchLog(item.id);
  }

  /* ---------- Fenster „Was ist passiert?“ ---------- */
  let noteSubmit = null;

  function askNote({ title, product, changes, okLabel = "Speichern", danger = false, placeholder, onSubmit }) {
    $("noteTitle").textContent = title;
    $("noteProduct").textContent = product || "";
    setNoteChanges(changes);
    $("noteQty").hidden = true;
    $("noteText").value = "";
    $("noteText").placeholder = placeholder || "z. B. Verkauf an Kunde Müller, Rechnung 2026-017";
    $("noteError").textContent = "";
    $("noteOk").textContent = okLabel;
    $("noteOk").className = `btn btn-small ${danger ? "btn-danger" : "btn-primary"}`;
    noteSubmit = onSubmit;
    $("noteDialog").showModal();
    $("noteText").focus();
  }

  function setNoteChanges(changes) {
    $("noteChanges").innerHTML = (changes || []).map((c) => `<li>${esc(changeText(c))}</li>`).join("");
    $("noteChanges").hidden = !changes?.length;
  }

  $("noteForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kommentar = $("noteText").value.trim();
    if (kommentar.length < 3) {
      $("noteError").textContent = "Bitte kurz beschreiben, was passiert ist (mind. 3 Zeichen).";
      $("noteText").focus();
      return;
    }
    $("noteOk").disabled = true;
    $("noteError").textContent = "";
    try {
      await noteSubmit(kommentar);
      $("noteDialog").close();
    } catch (err) {
      $("noteError").textContent = err.message;
    } finally {
      $("noteOk").disabled = false;
    }
  });

  $("noteCancel").addEventListener("click", () => $("noteDialog").close());

  // Enter = speichern, Shift+Enter = neue Zeile
  $("noteText").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("noteForm").requestSubmit();
    }
  });

  /* ---------- Darstellung ---------- */
  const stockOf = (it) => it.eingekauft - it.verkauft;

  function stockBadge(n) {
    const cls = n <= 0 ? "empty" : n <= 1 ? "low" : "ok";
    return `<span class="stock ${cls}">${int.format(n)}</span>`;
  }

  function viewRow(it) {
    const logOpen = openLogs.has(it.id);
    return `<tr data-id="${it.id}"${logOpen ? ' class="log-open"' : ""}>
      <td class="code">${esc(it.artikelnummer)}</td>
      <td class="name">${esc(it.name)}
        <span class="meta">${it.updated_by ? `zuletzt: ${esc(it.updated_by)}, ${fmtTime(it.updated_at)}` : ""}</span>
        <button class="link-btn${logOpen ? " active" : ""}" data-action="log" type="button" aria-expanded="${logOpen}">
          ${logOpen ? "▾" : "▸"} Verlauf (${int.format(it.log_count || 0)})
        </button>
      </td>
      <td class="num">${eur.format(it.ek_netto)}</td>
      <td class="num">${eur.format(it.vk_netto)}</td>
      <td class="num">${eur.format(it.vk_netto * MWST)}</td>
      <td class="num">${int.format(it.eingekauft)}</td>
      <td class="num">${int.format(it.verkauft)}</td>
      <td class="num"><div class="stock-ctl">
        <button class="step" data-action="minus" type="button" title="Verkauf buchen" aria-label="Verkauf buchen"${
          stockOf(it) <= 0 ? " disabled" : ""
        }>−</button>
        ${stockBadge(stockOf(it))}
        <button class="step" data-action="plus" type="button" title="Einkauf buchen" aria-label="Einkauf buchen">+</button>
      </div></td>
      <td class="actions"><div class="row-actions">
        <button class="icon-btn book" data-action="book" type="button">Buchen</button>
        <button class="icon-btn" data-action="edit" type="button">Bearbeiten</button>
        <button class="icon-btn danger" data-action="delete" type="button">Löschen</button>
      </div></td>
    </tr>`;
  }

  function editRow(it) {
    const v = it || { artikelnummer: "", name: "", ek_netto: "", vk_netto: "", eingekauft: 0, verkauft: 0 };
    const id = it ? it.id : "new";
    return `<tr class="editing" data-id="${id}">
      <td><input name="artikelnummer" value="${esc(v.artikelnummer)}" placeholder="z. B. MP16" maxlength="40" required></td>
      <td><input name="name" value="${esc(v.name)}" placeholder="Produktname" maxlength="120" required></td>
      <td class="num"><input class="n" name="ek_netto" type="number" min="0" step="0.01" value="${esc(v.ek_netto)}" required></td>
      <td class="num"><input class="n" name="vk_netto" type="number" min="0" step="0.01" value="${esc(v.vk_netto)}" required></td>
      <td class="num calc" data-calc="brutto"></td>
      <td class="num"><input class="n" name="eingekauft" type="number" min="0" step="1" value="${esc(v.eingekauft)}" required></td>
      <td class="num"><input class="n" name="verkauft" type="number" min="0" step="1" value="${esc(v.verkauft)}" required></td>
      <td class="num calc" data-calc="lager"></td>
      <td class="actions"><div class="row-actions">
        <button class="icon-btn save" data-action="save" type="button">Speichern</button>
        <button class="icon-btn" data-action="cancel" type="button">Abbrechen</button>
      </div></td>
    </tr>`;
  }

  /* ---------- Verlauf ---------- */
  function entryBadge(e) {
    const label = AKTIONEN[e.aktion] || e.aktion;
    if (e.aktion === "eingekauft" || e.aktion === "verkauft") {
      const c = e.aenderungen.find((x) => x.feld === e.aktion);
      if (c && c.alt !== null) return `${label} ${e.aktion === "eingekauft" ? "+" : "−"}${int.format(c.neu - c.alt)}`;
    }
    return label;
  }

  function logEntry(e) {
    const changes = e.aenderungen.length
      ? `<table class="log-changes">
          <thead><tr><th>Was</th><th class="num">Vorher</th><th></th><th class="num">Nachher</th></tr></thead>
          <tbody>${e.aenderungen
            .map(
              (c) => `<tr${c.feld === "bestand" ? ' class="log-stock"' : ""}>
                <td>${esc(feldName(c.feld))}</td>
                <td class="num">${esc(fmtVal(c.feld, c.alt))}</td>
                <td class="arrow">→</td>
                <td class="num">${esc(fmtVal(c.feld, c.neu))}</td>
              </tr>`
            )
            .join("")}</tbody>
        </table>`
      : "";
    return `<details class="log-entry" data-log-id="${e.id}"${openEntries.has(e.id) ? " open" : ""}>
      <summary>
        <span class="log-date">${fmtTime(e.created_at)}</span>
        <span class="log-badge a-${esc(e.aktion)}">${esc(entryBadge(e))}</span>
        <span class="log-user">${esc(e.username)}</span>
        <span class="log-text">${esc(e.kommentar)}</span>
      </summary>
      <div class="log-body">
        <p class="log-comment">${esc(e.kommentar)}</p>
        ${changes}
      </div>
    </details>`;
  }

  function logRow(it) {
    const cached = logCache.get(it.id) || { loading: true };
    let content;
    if (cached.error) content = `<p class="error">${esc(cached.error)}</p>`;
    else if (!cached.entries) content = `<p class="muted">Verlauf wird geladen …</p>`;
    else if (!cached.entries.length) content = `<p class="muted">Noch keine Einträge.</p>`;
    else content = cached.entries.map(logEntry).join("");

    return `<tr class="log-row" data-id="${it.id}">
      <td colspan="9"><div class="log-panel">
        <div class="log-head">
          <strong>Verlauf: ${esc(it.name)}</strong>
          <span class="muted">Klick auf einen Eintrag zeigt die Details.</span>
          <span class="log-tools">
            <button class="icon-btn" data-action="log-expand" type="button">Alle aufklappen</button>
            <button class="icon-btn" data-action="log-collapse" type="button">Alle zuklappen</button>
            <button class="icon-btn" data-action="log" type="button">Schließen</button>
          </span>
        </div>
        <div class="log-list">${content}</div>
      </div></td>
    </tr>`;
  }

  async function fetchLog(id) {
    const prev = logCache.get(id);
    if (!prev?.entries) logCache.set(id, { loading: true });
    try {
      const { entries } = await api(`/api/lager/${id}/log`);
      logCache.set(id, { entries });
    } catch (err) {
      logCache.set(id, { error: err.message });
    }
    if (openLogs.has(id)) render();
  }

  function toggleLog(id) {
    if (openLogs.has(id)) {
      openLogs.delete(id);
    } else {
      openLogs.add(id);
      fetchLog(id);
    }
    render();
  }

  /* ---------- Tabelle zeichnen ---------- */
  function render() {
    const q = filter.trim().toLowerCase();
    const visible = q
      ? items.filter((it) => `${it.artikelnummer} ${it.name}`.toLowerCase().includes(q))
      : items;

    let html = editingId === "new" ? editRow(null) : "";
    html += visible
      .map((it) =>
        it.id === editingId
          ? editRow(it)
          : viewRow(it) + (openLogs.has(it.id) ? logRow(it) : "")
      )
      .join("");
    if (!html) {
      html = `<tr class="empty-row"><td colspan="9">${
        q ? "Keine Treffer." : "Noch keine Artikel – lege mit „+ Neuer Artikel“ einen an."
      }</td></tr>`;
    }

    // Fokus merken, damit das automatische Neuzeichnen niemanden beim Tippen stört
    const focusedName = document.activeElement?.closest?.("#rows") ? document.activeElement.name : null;
    $("rows").innerHTML = html;

    // Summenzeile (wie in der Excel-Tabelle)
    const sum = (fn) => visible.reduce((s, it) => s + fn(it), 0);
    $("totals").innerHTML = visible.length
      ? `<tr>
          <td colspan="2">Summe${q ? " (gefiltert)" : ""}:</td>
          <td class="num">${eur.format(sum((it) => it.ek_netto))}</td>
          <td class="num">${eur.format(sum((it) => it.vk_netto))}</td>
          <td class="num">${eur.format(sum((it) => it.vk_netto * MWST))}</td>
          <td class="num">${int.format(sum((it) => it.eingekauft))}</td>
          <td class="num">${int.format(sum((it) => it.verkauft))}</td>
          <td class="num">${int.format(sum(stockOf))}</td>
          <td></td>
        </tr>`
      : "";

    // Kennzahlen über die ganze Liste
    const all = (fn) => items.reduce((s, it) => s + fn(it), 0);
    const stats = [
      ["Artikel", int.format(items.length)],
      ["Stück im Lager", int.format(all(stockOf))],
      ["Lagerwert (EK netto)", eur.format(all((it) => it.ek_netto * stockOf(it)))],
      ["Lagerwert (VK brutto)", eur.format(all((it) => it.vk_netto * MWST * stockOf(it)))],
      ["Nicht vorrätig", int.format(items.filter((it) => stockOf(it) <= 0).length)],
    ];
    $("stats").innerHTML = stats
      .map(([l, v]) => `<div class="stat"><div class="stat-label">${l}</div><div class="stat-value">${v}</div></div>`)
      .join("");

    const editing = $("rows").querySelector("tr.editing");
    if (editing) {
      updateCalc(editing);
      const target = (focusedName && editing.querySelector(`[name="${focusedName}"]`)) || editing.querySelector("input");
      if (!$("noteDialog").open) target.focus();
    }
  }

  /* ---------- Buchungen (Einkauf / Verkauf) ---------- */
  let toastTimer;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 3500);
  }

  // Buchungsfenster: Art (Einkauf/Verkauf) und Menge wählen, Vorschau passt sich live an.
  // art = "einkauf" | "verkauf" (von −/+) oder null (Knopf „Buchen“: man muss selbst wählen)
  let booking = null; // { id, art }

  function askBooking(id, art) {
    const it = items.find((x) => x.id === id);
    if (!it) return;
    booking = { id, art };
    askNote({
      title: "",
      product: `${it.name} (${it.artikelnummer}) · im Lager: ${int.format(stockOf(it))} Stück`,
      onSubmit: async (kommentar) => {
        const check = bookingCheck();
        if (check.error) throw new Error(check.error);
        const { art: a, menge } = check;
        const { item } = await api(`/api/lager/${id}`, {
          method: "POST",
          body: JSON.stringify({ art: a, menge, kommentar }),
        });
        applyChange(item);
        setError("");
        render();
        toast(
          `${int.format(menge)} × ${item.name} als ${a === "einkauf" ? "eingekauft" : "verkauft"} gebucht – ` +
            `jetzt ${int.format(stockOf(item))} im Lager.`
        );
      },
    });
    $("noteQty").hidden = false;
    $("noteMenge").value = "1";
    updateBookingPreview();
    // Ohne vorgewählte Art zuerst die Art wählen, sonst direkt die Menge anpassen
    if (art) {
      $("noteMenge").focus();
      $("noteMenge").select();
    } else {
      $("noteQty").querySelector("[data-art]").focus();
    }
  }

  // Prüft Art und Menge der offenen Buchung
  function bookingCheck() {
    const it = items.find((x) => x.id === booking?.id);
    if (!it) return { error: "Artikel nicht gefunden" };
    if (!booking.art) return { error: "Bitte „+ Eingekauft“ oder „− Verkauft“ wählen." };
    const menge = Number($("noteMenge").value);
    if (!Number.isInteger(menge) || menge < 1) return { error: "Menge muss eine ganze Zahl ab 1 sein." };
    if (booking.art === "verkauf" && menge > stockOf(it)) {
      return { error: `Nicht genug im Lager – nur ${int.format(stockOf(it))} Stück vorhanden.` };
    }
    return { it, art: booking.art, menge };
  }

  function updateBookingPreview() {
    const it = items.find((x) => x.id === booking?.id);
    if (!it) return;
    const art = booking.art;
    for (const btn of $("noteQty").querySelectorAll("[data-art]")) {
      btn.setAttribute("aria-checked", String(btn.dataset.art === art));
    }
    const menge = Number($("noteMenge").value);
    const mengeText = Number.isInteger(menge) && menge > 0 ? int.format(menge) : "?";
    $("noteTitle").textContent =
      art === "einkauf" ? `${mengeText} Stück eingekauft` : art === "verkauf" ? `${mengeText} Stück verkauft` : "Buchen";
    $("noteOk").textContent = art === "einkauf" ? "Einkauf buchen" : art === "verkauf" ? "Verkauf buchen" : "Buchen";
    $("noteText").placeholder =
      art === "einkauf" ? "z. B. Lieferung von Lieferant XY, Bestellung 42" : "z. B. Verkauf an Kunde Müller, Rechnung 2026-017";

    const check = bookingCheck();
    if (check.error) {
      setNoteChanges([]);
      $("noteError").textContent = art ? check.error : "";
      $("noteOk").disabled = true;
      return;
    }
    const feld = art === "einkauf" ? "eingekauft" : "verkauft";
    const bestand = stockOf(it);
    setNoteChanges([
      { feld, alt: it[feld], neu: it[feld] + menge },
      { feld: "bestand", alt: bestand, neu: art === "einkauf" ? bestand + menge : bestand - menge },
    ]);
    $("noteError").textContent = "";
    $("noteOk").disabled = false;
  }

  $("noteQty").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-art]");
    if (!btn || !booking) return;
    booking.art = btn.dataset.art;
    updateBookingPreview();
    $("noteMenge").focus();
    $("noteMenge").select();
  });
  $("noteMenge").addEventListener("input", () => booking && updateBookingPreview());
  // Enter in der Menge springt zur Beschreibung
  $("noteMenge").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("noteText").focus();
    }
  });
  $("noteDialog").addEventListener("close", () => {
    booking = null;
    $("noteOk").disabled = false;
  });

  function updateCalc(tr) {
    const val = (n) => Number(tr.querySelector(`[name="${n}"]`).value) || 0;
    tr.querySelector('[data-calc="brutto"]').textContent = eur.format(val("vk_netto") * MWST);
    tr.querySelector('[data-calc="lager"]').textContent = int.format(val("eingekauft") - val("verkauft"));
  }

  /* ---------- Bearbeiten / Neu / Löschen ---------- */
  function startEdit(id) {
    if (editingId !== null && editingId !== id && !confirm("Ungespeicherte Änderungen verwerfen?")) return;
    editingId = id;
    render();
  }

  // Eingaben so umwandeln, wie der Server sie speichert (für die Vorschau)
  function readEditRow(tr) {
    const data = {};
    for (const input of tr.querySelectorAll("input")) {
      if (!input.reportValidity()) return null;
      data[input.name] = input.value;
    }
    return {
      artikelnummer: data.artikelnummer.trim(),
      name: data.name.trim(),
      ek_netto: Math.round(Number(data.ek_netto) * 100) / 100,
      vk_netto: Math.round(Number(data.vk_netto) * 100) / 100,
      eingekauft: Number(data.eingekauft),
      verkauft: Number(data.verkauft),
    };
  }

  function save(tr) {
    const neu = readEditRow(tr);
    if (!neu) return;

    if (editingId === "new") {
      askNote({
        title: "Neuer Artikel",
        product: `${neu.name} (${neu.artikelnummer})`,
        changes: diffItems(null, neu),
        okLabel: "Anlegen",
        placeholder: "z. B. Neues Produkt ins Sortiment aufgenommen",
        onSubmit: async (kommentar) => {
          const { item } = await api("/api/lager", { method: "POST", body: JSON.stringify({ ...neu, kommentar }) });
          items = [...items, item];
          editingId = null;
          setError("");
          render();
          toast(`${item.name} angelegt.`);
        },
      });
      return;
    }

    const id = editingId;
    const alt = items.find((x) => x.id === id);
    const changes = diffItems(alt, neu);
    if (!changes.length) {
      editingId = null;
      render();
      toast("Keine Änderungen – nichts gespeichert.");
      return;
    }
    askNote({
      title: "Artikel bearbeitet",
      product: `${alt.name} (${alt.artikelnummer})`,
      changes,
      placeholder: "z. B. Inventur: 1 Stück beschädigt / neuer Preis vom Lieferanten",
      onSubmit: async (kommentar) => {
        try {
          const { item } = await api(`/api/lager/${id}`, {
            method: "PUT",
            body: JSON.stringify({ ...neu, version: alt.updated_at, kommentar }),
          });
          applyChange(item);
          editingId = null;
          setError("");
          render();
          toast(`${item.name} gespeichert.`);
        } catch (err) {
          // Jemand anderes war schneller: aktuellen Stand übernehmen statt zu überschreiben
          if (err.status === 409 && err.data?.item) {
            editingId = null;
            await load();
            setError(err.message);
            return;
          }
          throw err;
        }
      },
    });
  }

  function remove(id) {
    const it = items.find((x) => x.id === id);
    if (!it) return;
    askNote({
      title: "Artikel löschen?",
      product: `${it.name} (${it.artikelnummer}) wird aus der Lagerliste entfernt. Der Verlauf bleibt gespeichert.`,
      changes: [{ feld: "bestand", alt: stockOf(it), neu: null }],
      okLabel: "Endgültig löschen",
      danger: true,
      placeholder: "z. B. Produkt aus dem Sortiment genommen",
      onSubmit: async (kommentar) => {
        await api(`/api/lager/${id}`, { method: "DELETE", body: JSON.stringify({ kommentar }) });
        items = items.filter((x) => x.id !== id);
        openLogs.delete(id);
        setError("");
        render();
        toast(`${it.name} gelöscht.`);
      },
    });
  }

  /* ---------- Klicks in der Tabelle ---------- */
  $("rows").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const tr = btn.closest("tr");
    const id = tr.dataset.id === "new" ? "new" : Number(tr.dataset.id);
    const action = btn.dataset.action;
    if (action === "edit") startEdit(id);
    else if (action === "delete") remove(id);
    else if (action === "save") save(tr);
    else if (action === "cancel") { editingId = null; render(); }
    else if (action === "plus") askBooking(id, "einkauf");
    else if (action === "minus") askBooking(id, "verkauf");
    else if (action === "book") askBooking(id, null);
    else if (action === "log") toggleLog(id);
    else if (action === "log-expand" || action === "log-collapse") {
      for (const entry of logCache.get(id)?.entries || []) {
        if (action === "log-expand") openEntries.add(entry.id);
        else openEntries.delete(entry.id);
      }
      render();
    }
  });

  // Auf-/Zuklappen einzelner Verlaufseinträge merken ("toggle" bubbelt nicht, daher capture)
  $("rows").addEventListener(
    "toggle",
    (e) => {
      if (!e.target.matches?.("details.log-entry")) return;
      const logId = Number(e.target.dataset.logId);
      if (e.target.open) openEntries.add(logId);
      else openEntries.delete(logId);
    },
    true
  );

  $("rows").addEventListener("input", (e) => {
    const tr = e.target.closest("tr.editing");
    if (tr) updateCalc(tr);
  });

  $("rows").addEventListener("keydown", (e) => {
    const tr = e.target.closest("tr.editing");
    if (!tr) return;
    if (e.key === "Enter") { e.preventDefault(); save(tr); }
    if (e.key === "Escape") { editingId = null; render(); }
  });

  $("addBtn").addEventListener("click", () => {
    $("search").value = "";
    filter = "";
    startEdit("new");
  });
  $("refreshBtn").addEventListener("click", () => {
    if (editingId !== null && !confirm("Ungespeicherte Änderungen verwerfen?")) return;
    editingId = null;
    load();
  });
  $("search").addEventListener("input", (e) => {
    filter = e.target.value;
    render();
  });

  // Änderungen der anderen Accounts automatisch holen (nicht während man selbst bearbeitet)
  setInterval(() => {
    const busy = editingId !== null || $("noteDialog").open;
    if (!$("adminView").hidden && !busy && !document.hidden) load();
  }, 30000);

  /* ---------- Start ---------- */
  api("/api/admin/me")
    .then(({ username }) => showAdmin(username))
    .catch(() => showLogin());
})();

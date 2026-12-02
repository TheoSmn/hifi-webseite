// PUT    /api/lager/:id  -> Eintrag bearbeiten   { ...artikel, version, kommentar }
// DELETE /api/lager/:id  -> Eintrag löschen      { kommentar }
// POST   /api/lager/:id  -> Buchung              { art: "einkauf" | "verkauf", menge, kommentar }
//
// Jede Änderung schreibt im selben db.batch einen Eintrag in lager_log
// (entweder beides wird gespeichert oder nichts).
import { json } from "../../lib/admin-auth.js";
import { cleanItem, cleanKommentar, diffItems, logStatement, SELECT_FIELDS } from "../../lib/lager.js";

const parseId = (params) => {
  const id = Number(params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const readBody = async (request) => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

const loadItem = (db, id) => db.prepare(`SELECT ${SELECT_FIELDS} FROM lager WHERE id = ?`).bind(id).first();

const changedByOther = (row) =>
  json(
    {
      error: `Der Artikel wurde inzwischen von ${row.updated_by || "jemand anderem"} geändert. ` +
        "Die Liste wurde neu geladen – bitte die Änderung noch einmal machen.",
      item: row,
    },
    409
  );

export async function onRequestPut({ request, env, params, data }) {
  const id = parseId(params);
  if (!id) return json({ error: "Ungültige ID" }, 400);
  const body = await readBody(request);
  if (!body) return json({ error: "Ungültige Anfrage" }, 400);

  const { item, error } = cleanItem(body);
  if (error) return json({ error }, 400);
  const { kommentar, error: kError } = cleanKommentar(body);
  if (kError) return json({ error: kError }, 400);

  const alt = await loadItem(env.DB, id);
  if (!alt) return json({ error: "Eintrag nicht gefunden (wurde er gelöscht?)" }, 404);
  // version = updated_at, das der Browser zuletzt gesehen hat. So überschreibt man keine
  // Buchung, die jemand anderes in der Zwischenzeit gemacht hat.
  if (body.version !== undefined && body.version !== alt.updated_at) return changedByOther(alt);

  const aenderungen = diffItems(alt, item);
  if (!aenderungen.length) return json({ item: alt, unchanged: true });

  const now = Date.now();
  const [updated] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE lager SET artikelnummer = ?, name = ?, ek_netto = ?, vk_netto = ?, eingekauft = ?, verkauft = ?,
         updated_at = ?, updated_by = ?
       WHERE id = ? AND updated_at IS ? RETURNING ${SELECT_FIELDS}`
    ).bind(item.artikelnummer, item.name, item.ek_netto, item.vk_netto, item.eingekauft, item.verkauft,
      now, data.username, id, alt.updated_at),
    logStatement(env.DB, {
      lagerId: id, item, aktion: "bearbeitet", aenderungen, kommentar,
      username: data.username, at: now, onlyIfChanged: true,
    }),
  ]);

  const row = updated.results[0];
  if (!row) {
    const aktuell = await loadItem(env.DB, id);
    return aktuell ? changedByOther(aktuell) : json({ error: "Eintrag nicht gefunden (wurde er gelöscht?)" }, 404);
  }
  return json({ item: row });
}

export async function onRequestDelete({ request, env, params, data }) {
  const id = parseId(params);
  if (!id) return json({ error: "Ungültige ID" }, 400);
  const body = await readBody(request);
  const { kommentar, error: kError } = cleanKommentar(body);
  if (kError) return json({ error: kError }, 400);

  const alt = await loadItem(env.DB, id);
  if (!alt) return json({ error: "Eintrag nicht gefunden" }, 404);

  const now = Date.now();
  const [deleted] = await env.DB.batch([
    env.DB.prepare("DELETE FROM lager WHERE id = ?").bind(id),
    logStatement(env.DB, {
      lagerId: id, item: alt, aktion: "geloescht", aenderungen: diffItems(alt, null), kommentar,
      username: data.username, at: now, onlyIfChanged: true,
    }),
  ]);
  if (!deleted.meta.changes) return json({ error: "Eintrag nicht gefunden" }, 404);
  return json({ ok: true });
}

export async function onRequestPost({ request, env, params, data }) {
  const id = parseId(params);
  if (!id) return json({ error: "Ungültige ID" }, 400);
  const body = await readBody(request);
  if (!body) return json({ error: "Ungültige Anfrage" }, 400);

  const menge = Number(body.menge);
  const art = body.art;
  if (art !== "einkauf" && art !== "verkauf") return json({ error: "Ungültige Buchungsart" }, 400);
  if (!Number.isInteger(menge) || menge < 1 || menge > 100000) {
    return json({ error: "Menge muss eine ganze Zahl ab 1 sein" }, 400);
  }
  const { kommentar, error: kError } = cleanKommentar(body);
  if (kError) return json({ error: kError }, 400);

  // Die Datenbank zählt selbst hoch, damit gleichzeitige Buchungen nicht verloren gehen.
  // Ein Verkauf klappt nur, wenn genug im Lager ist.
  const feld = art === "einkauf" ? "eingekauft" : "verkauft";
  const bestandAlt = art === "einkauf"
    ? "eingekauft - verkauft - CAST(? AS INTEGER)"
    : "eingekauft - verkauft + CAST(? AS INTEGER)";
  const now = Date.now();

  const [updated] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE lager SET ${feld} = ${feld} + CAST(? AS INTEGER), updated_at = ?, updated_by = ?
       WHERE id = ?${art === "verkauf" ? " AND eingekauft - verkauft >= ?" : ""}
       RETURNING ${SELECT_FIELDS}`
    ).bind(...(art === "verkauf" ? [menge, now, data.username, id, menge] : [menge, now, data.username, id])),
    // Verlaufseintrag mit den Werten direkt aus der aktualisierten Zeile
    env.DB.prepare(
      `INSERT INTO lager_log (lager_id, artikelnummer, name, aktion, aenderungen, kommentar, username, created_at)
       SELECT id, artikelnummer, name, ?,
         json_array(
           json_object('feld', '${feld}', 'alt', ${feld} - CAST(? AS INTEGER), 'neu', ${feld}),
           json_object('feld', 'bestand', 'alt', ${bestandAlt}, 'neu', eingekauft - verkauft)
         ),
         ?, ?, ?
       FROM lager WHERE id = ? AND changes() = 1`
    ).bind(art === "einkauf" ? "eingekauft" : "verkauft", menge, menge, kommentar, data.username, now, id),
  ]);

  const row = updated.results[0];
  if (row) return json({ item: row });

  const aktuell = await env.DB.prepare("SELECT eingekauft - verkauft AS bestand FROM lager WHERE id = ?").bind(id).first();
  if (!aktuell) return json({ error: "Eintrag nicht gefunden (wurde er gelöscht?)" }, 404);
  return json(
    { error: `Nicht genug im Lager: nur ${aktuell.bestand} Stück vorhanden.`, bestand: aktuell.bestand },
    409
  );
}

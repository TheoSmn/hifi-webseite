// GET  /api/lager  -> alle Einträge (mit Anzahl der Verlaufseinträge)
// POST /api/lager  -> neuen Eintrag anlegen { ...artikel, kommentar }
import { json } from "../../lib/admin-auth.js";
import { cleanItem, cleanKommentar, diffItems, logStatement, SELECT_FIELDS } from "../../lib/lager.js";

export async function onRequestGet({ env }) {
  const { results } = await env.DB.prepare(
    `SELECT ${SELECT_FIELDS},
       (SELECT COUNT(*) FROM lager_log WHERE lager_log.lager_id = lager.id) AS log_count
     FROM lager ORDER BY id`
  ).all();
  return json({ items: results });
}

export async function onRequestPost({ request, env, data }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Ungültige Anfrage" }, 400);
  }
  const { item, error } = cleanItem(body);
  if (error) return json({ error }, 400);
  const { kommentar, error: kError } = cleanKommentar(body);
  if (kError) return json({ error: kError }, 400);

  const now = Date.now();
  // Artikel und Verlaufseintrag in einem Schritt: entweder beides oder nichts.
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO lager (artikelnummer, name, ek_netto, vk_netto, eingekauft, verkauft, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${SELECT_FIELDS}`
    ).bind(item.artikelnummer, item.name, item.ek_netto, item.vk_netto, item.eingekauft, item.verkauft, now, data.username),
    logStatement(env.DB, {
      lagerId: null, // = die gerade eingefügte ID
      item,
      aktion: "erstellt",
      aenderungen: diffItems(null, item),
      kommentar,
      username: data.username,
      at: now,
    }),
  ]);
  return json({ item: { ...inserted.results[0], log_count: 1 } }, 201);
}

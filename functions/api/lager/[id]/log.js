// GET /api/lager/:id/log  -> Verlauf eines Artikels, neueste Einträge zuerst
import { json } from "../../../lib/admin-auth.js";

export async function onRequestGet({ env, params }) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return json({ error: "Ungültige ID" }, 400);

  const { results } = await env.DB.prepare(
    `SELECT id, aktion, aenderungen, kommentar, username, created_at
     FROM lager_log WHERE lager_id = ? ORDER BY created_at DESC, id DESC LIMIT 500`
  )
    .bind(id)
    .all();

  const entries = results.map((r) => {
    let aenderungen = [];
    try {
      aenderungen = JSON.parse(r.aenderungen);
    } catch {}
    return { ...r, aenderungen };
  });
  return json({ entries });
}

// Prüft und bereinigt einen Lager-Eintrag aus dem Browser.
export function cleanItem(body) {
  const text = (v, max) => String(v ?? "").trim().slice(0, max);
  const num = (v) => {
    const n = Number(String(v ?? "").replace(",", "."));
    return Number.isFinite(n) ? n : NaN;
  };

  const item = {
    artikelnummer: text(body.artikelnummer, 40),
    name: text(body.name, 120),
    ek_netto: num(body.ek_netto),
    vk_netto: num(body.vk_netto),
    eingekauft: num(body.eingekauft),
    verkauft: num(body.verkauft),
  };

  if (!item.artikelnummer) return { error: "Artikelnummer fehlt" };
  if (!item.name) return { error: "Produktname fehlt" };
  for (const key of ["ek_netto", "vk_netto"]) {
    if (!(item[key] >= 0)) return { error: "Preise müssen Zahlen ab 0 sein" };
    item[key] = Math.round(item[key] * 100) / 100;
  }
  for (const key of ["eingekauft", "verkauft"]) {
    if (!(item[key] >= 0) || !Number.isInteger(item[key])) return { error: "Stückzahlen müssen ganze Zahlen ab 0 sein" };
  }
  return { item };
}

export const SELECT_FIELDS =
  "id, artikelnummer, name, ek_netto, vk_netto, eingekauft, verkauft, updated_at, updated_by";

const FIELDS = ["artikelnummer", "name", "ek_netto", "vk_netto", "eingekauft", "verkauft"];

// Pflichttext: was ist passiert?
export function cleanKommentar(body) {
  const kommentar = String(body?.kommentar ?? "").trim().slice(0, 500);
  if (kommentar.length < 3) return { error: "Bitte kurz beschreiben, was passiert ist (mind. 3 Zeichen)." };
  return { kommentar };
}

// Liste der geänderten Felder. "bestand" (Eingekauft − Verkauft) kommt dazu, wenn er sich ändert.
// Für neue Artikel ist alt = null, für gelöschte ist neu = null.
export function diffItems(alt, neu) {
  const changes = [];
  for (const feld of FIELDS) {
    const a = alt ? alt[feld] : null;
    const n = neu ? neu[feld] : null;
    if (a !== n) changes.push({ feld, alt: a, neu: n });
  }
  const bestand = (x) => (x ? x.eingekauft - x.verkauft : null);
  if (bestand(alt) !== bestand(neu)) changes.push({ feld: "bestand", alt: bestand(alt), neu: bestand(neu) });
  return changes;
}

// INSERT für den Verlauf. Mit onlyIfChanged wird der Eintrag nur geschrieben, wenn die
// Anweisung direkt davor (im selben db.batch) wirklich eine Zeile geändert hat.
export function logStatement(db, { lagerId, item, aktion, aenderungen, kommentar, username, at, onlyIfChanged }) {
  const idExpr = lagerId == null ? "last_insert_rowid()" : "?";
  const sql = `INSERT INTO lager_log (lager_id, artikelnummer, name, aktion, aenderungen, kommentar, username, created_at)
     SELECT ${idExpr}, ?, ?, ?, ?, ?, ?, ?${onlyIfChanged ? " WHERE changes() = 1" : ""}`;
  const values = [item.artikelnummer, item.name, aktion, JSON.stringify(aenderungen), kommentar, username, at];
  return db.prepare(sql).bind(...(lagerId == null ? values : [lagerId, ...values]));
}

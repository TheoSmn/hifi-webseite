-- Verlauf (Log) für die Lagerliste. Einmalig ausführen:
--   npx wrangler d1 execute hifi-chat --remote --file=db/lager-log.sql
--
-- Jede Änderung an der Lagerliste wird hier mit einem Pflicht-Kommentar gespeichert.
-- aktion:      erstellt | bearbeitet | eingekauft | verkauft | geloescht | startbestand
-- aenderungen: JSON-Liste [{ "feld": "verkauft", "alt": 2, "neu": 3 }, ...]
-- Einträge bleiben auch erhalten, wenn der Artikel gelöscht wird.

CREATE TABLE IF NOT EXISTS lager_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lager_id      INTEGER NOT NULL,
  artikelnummer TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  aktion        TEXT    NOT NULL,
  aenderungen   TEXT    NOT NULL DEFAULT '[]',
  kommentar     TEXT    NOT NULL,
  username      TEXT    NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS lager_log_by_item ON lager_log (lager_id, created_at DESC);

-- Erster Eintrag für jeden vorhandenen Artikel: der Stand bei Einführung des Verlaufs.
INSERT INTO lager_log (lager_id, artikelnummer, name, aktion, aenderungen, kommentar, username, created_at)
SELECT id, artikelnummer, name, 'startbestand',
       json_array(
         json_object('feld', 'eingekauft', 'alt', NULL, 'neu', eingekauft),
         json_object('feld', 'verkauft',   'alt', NULL, 'neu', verkauft),
         json_object('feld', 'bestand',    'alt', NULL, 'neu', eingekauft - verkauft)
       ),
       'Stand bei Einführung des Verlaufs. Ältere Änderungen wurden nicht protokolliert.',
       'System', strftime('%s', 'now') * 1000
FROM lager
WHERE NOT EXISTS (SELECT 1 FROM lager_log WHERE lager_log.lager_id = lager.id);

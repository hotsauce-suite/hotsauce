import type Database from 'better-sqlite3'

/**
 * Forward-only migrations; entry N takes the schema from version N to N+1. Never edit a shipped
 * entry, append a new one. The index is a rebuildable cache, so a migration may drop and
 * recreate tables and leave `hotsauce reindex` to refill them.
 */
export const MIGRATIONS: readonly string[] = [
  `
  -- rowid is an explicit INTEGER PRIMARY KEY so VACUUM can never renumber rows under files_fts.
  -- mtime is when this row was last indexed; git log has the real edit times.
  CREATE TABLE files (
    rowid    INTEGER PRIMARY KEY,
    space    TEXT NOT NULL,
    path     TEXT NOT NULL,
    id       TEXT,
    kind     TEXT NOT NULL,
    title    TEXT NOT NULL,
    body     TEXT NOT NULL,
    blob_oid TEXT NOT NULL,
    size     INTEGER NOT NULL,
    mtime    TEXT NOT NULL,
    UNIQUE (space, path)
  );

  -- External content over files, kept in sync by the triggers below.
  CREATE VIRTUAL TABLE files_fts USING fts5(
    title, body,
    content = 'files', content_rowid = 'rowid',
    tokenize = 'porter unicode61'
  );

  CREATE TRIGGER files_ai AFTER INSERT ON files BEGIN
    INSERT INTO files_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
  END;
  CREATE TRIGGER files_ad AFTER DELETE ON files BEGIN
    INSERT INTO files_fts (files_fts, rowid, title, body)
      VALUES ('delete', old.rowid, old.title, old.body);
  END;
  CREATE TRIGGER files_au AFTER UPDATE ON files BEGIN
    INSERT INTO files_fts (files_fts, rowid, title, body)
      VALUES ('delete', old.rowid, old.title, old.body);
    INSERT INTO files_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
  END;

  CREATE TABLE sync_state (
    space     TEXT PRIMARY KEY,
    head_oid  TEXT NOT NULL,
    synced_at TEXT NOT NULL
  );

  CREATE TABLE conflicts (
    space      TEXT NOT NULL,
    ref        TEXT NOT NULL,
    path       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (space, ref)
  );

  CREATE TABLE recents (
    user      TEXT NOT NULL,
    space     TEXT NOT NULL,
    path      TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    PRIMARY KEY (user, space, path)
  );

  CREATE TABLE stars (
    user  TEXT NOT NULL,
    space TEXT NOT NULL,
    path  TEXT NOT NULL,
    PRIMARY KEY (user, space, path)
  );

  -- Who owns each personal space. Handles are a lossy function of the email, so access is
  -- decided by owner_email (lowercased), never by the space name alone.
  CREATE TABLE spaces (
    name        TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('team', 'personal')),
    owner_email TEXT,
    created_at  TEXT NOT NULL,
    CHECK ((kind = 'personal') = (owner_email IS NOT NULL))
  );
  `,
  `
  -- Meetings (ARCHITECTURE §7.1): each file's parsed frontmatter as JSON, so meeting lists need no
  -- git reads, and the meetings kind split into a note (meeting) and its transcript.
  ALTER TABLE files ADD COLUMN frontmatter TEXT;
  UPDATE files
    SET kind = CASE WHEN lower(path) LIKE '%.transcript.md' THEN 'transcript' ELSE 'meeting' END
    WHERE kind = 'meetings';
  -- Rows indexed before this migration have no frontmatter. Forgetting every sync point makes the
  -- next sync of each space (the poller's first pass, at startup) re-index it in full.
  DELETE FROM sync_state;
  `,
  `
  -- Hotsauce Tasks (ARCHITECTURE §12.1): one task per file under tasks/, its own kind. Forgetting the
  -- sync points re-indexes every space on its next sync, which fills in what this UPDATE can't.
  UPDATE files SET kind = 'task' WHERE path LIKE 'tasks/%';
  DELETE FROM sync_state;
  `,
  `
  -- Hotsauce Notes (ARCHITECTURE §14.1): one note per file under notes/, its own kind.
  UPDATE files SET kind = 'note' WHERE path LIKE 'notes/%';
  DELETE FROM sync_state;
  `,
  `
  -- Hotsauce Whiteboard (ARCHITECTURE §15.1): one board per file under boards/, its own kind.
  UPDATE files SET kind = 'board' WHERE path LIKE 'boards/%';
  DELETE FROM sync_state;
  `,
  `
  -- Today (ARCHITECTURE §16): where each body starts in its file, so line numbers read from the
  -- index (meeting to-dos) match the file's. Re-indexing fills it in.
  ALTER TABLE files ADD COLUMN body_line INTEGER NOT NULL DEFAULT 1;
  DELETE FROM sync_state;
  `,
  `
  -- Hotsauce Files (ARCHITECTURE §18.1): one pointer per stored file under files/, its own kind.
  UPDATE files SET kind = 'file' WHERE path LIKE 'files/%';
  DELETE FROM sync_state;
  `,
  `
  -- The apps each member pinned to their rail, in order, as a JSON array of app ids. No row: the
  -- member never changed them, and the app shows the default pins. Kept by reindex, like stars.
  CREATE TABLE pins (
    user TEXT PRIMARY KEY,
    apps TEXT NOT NULL
  );
  `,
  `
  -- Secondary indexes for space/kind listings, id lookups and read-only share-token lookups.
  CREATE INDEX IF NOT EXISTS files_space_kind_path ON files (space, kind, path);
  CREATE INDEX IF NOT EXISTS files_space_id ON files (space, id) WHERE id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS files_share_token
    ON files (json_extract(frontmatter, '$.share'))
    WHERE json_extract(frontmatter, '$.share') IS NOT NULL;
  `,
  `
  -- Search by meaning (docs/PLAN-search-by-meaning.md): each file's body cut into passages, and one
  -- vector per passage text and model. Vectors are keyed by a hash of the text they embed, so a
  -- reindex or a moved file embeds nothing again. Forgetting the sync points fills passages in.
  CREATE TABLE file_passages (
    file_rowid INTEGER NOT NULL,
    seq        INTEGER NOT NULL,
    hash       TEXT NOT NULL,
    context    TEXT NOT NULL,
    text       TEXT NOT NULL,
    PRIMARY KEY (file_rowid, seq)
  ) WITHOUT ROWID;
  CREATE INDEX file_passages_hash ON file_passages (hash);
  CREATE TABLE embeddings (
    hash   TEXT NOT NULL,
    model  TEXT NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (hash, model)
  ) WITHOUT ROWID;
  CREATE TRIGGER files_ad_passages AFTER DELETE ON files BEGIN
    DELETE FROM file_passages WHERE file_rowid = old.rowid;
  END;
  DELETE FROM sync_state;
  `,
  `
  -- Settings the index was last opened with, e.g. whether it kept passages for search by meaning.
  CREATE TABLE index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
  `,
  `
  -- What each page links to (docs/PLAN-double-bracket-links.md): one row per link in the text, by
  -- the ways it can be looked up from the item it points at. files.linked is 0 until a file's links
  -- are read; forgetting the sync points reads them all.
  CREATE TABLE file_links (
    file_rowid INTEGER NOT NULL,
    seq        INTEGER NOT NULL,
    relative   INTEGER NOT NULL,
    target     TEXT NOT NULL,
    label      TEXT,
    pos_from   INTEGER NOT NULL,
    pos_to     INTEGER NOT NULL,
    key_target TEXT NOT NULL,
    key_slug   TEXT,
    key_label  TEXT,
    PRIMARY KEY (file_rowid, seq)
  ) WITHOUT ROWID;
  CREATE INDEX file_links_target ON file_links (key_target);
  CREATE INDEX file_links_slug ON file_links (key_slug) WHERE key_slug IS NOT NULL;
  CREATE INDEX file_links_label ON file_links (key_label) WHERE key_label IS NOT NULL;
  CREATE TRIGGER files_ad_links AFTER DELETE ON files BEGIN
    DELETE FROM file_links WHERE file_rowid = old.rowid;
  END;
  ALTER TABLE files ADD COLUMN linked INTEGER NOT NULL DEFAULT 0;
  DELETE FROM sync_state;
  `,
  `
  -- Links in comments and task titles count too, so those files are read again.
  UPDATE files SET linked = 0 WHERE kind IN ('comment', 'task');
  DELETE FROM sync_state;
  `,
  `
  -- Secondary and partial indexes for Sign waitingOn, Send link lookups, embeddings by model,
  -- and comment thread joins. Index-only migration: no reindex needed.
  CREATE INDEX IF NOT EXISTS files_envelopes_sent
    ON files (space)
    WHERE kind = 'envelope' AND json_extract(frontmatter, '$.status') = 'sent';
  CREATE INDEX IF NOT EXISTS files_decks
    ON files (space, path)
    WHERE kind = 'deck';
  CREATE INDEX IF NOT EXISTS embeddings_model ON embeddings (model);
  CREATE INDEX IF NOT EXISTS files_comments_item
    ON files (space, json_extract(frontmatter, '$.item'))
    WHERE kind = 'comment';
  `,
]

/** Applies pending migrations in one IMMEDIATE transaction, so a second process waits instead of racing. */
export function migrate(db: Database.Database, migrations: readonly string[] = MIGRATIONS): void {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
    const row = db.prepare<[], { version: number }>('SELECT version FROM schema_version').get()
    if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run()
    const current = row?.version ?? 0
    // A newer release migrated this file and the updater then put this one back.
    if (current > migrations.length) {
      rebuildForThisBuild(db, migrations)
      return
    }
    for (const sql of migrations.slice(current)) db.exec(sql)
    db.prepare('UPDATE schema_version SET version = ?').run(migrations.length)
  }).immediate()
}

/**
 * What the index holds that Git can't give back, or that nothing refills on its own. Stars, pins
 * and recents moved to account.sqlite; the index keeps an older release's copy (AccountStore.syncFromIndex).
 */
const KEPT = ['spaces', 'recents', 'stars', 'pins', 'conflicts']

/**
 * The index as this build makes it, from one a newer release left behind: everything rebuildable
 * is dropped and made again (an empty sync state has every space indexed afresh on start), and
 * the rows of `KEPT` are carried over by the columns this build knows. So this release never runs
 * on a shape it doesn't know, and the newer one migrates from here as usual when it returns.
 */
function rebuildForThisBuild(db: Database.Database, migrations: readonly string[]): void {
  const columns = (schema: string, table: string) =>
    db
      .prepare<[], { name: string }>(`SELECT name FROM ${schema}.pragma_table_info('${table}')`)
      .all()
      .map((c) => c.name)
  const kept = KEPT.filter((t) => columns('main', t).length > 0)
  for (const t of kept) db.exec(`CREATE TEMP TABLE keep_${t} AS SELECT * FROM main.${t}`)

  const objects = db
    .prepare<[], { type: string; name: string; sql: string | null }>(
      "SELECT type, name, sql FROM main.sqlite_master WHERE name NOT LIKE 'sqlite_%'",
    )
    .all()
  const drop = (kind: string, name: string) => db.exec(`DROP ${kind} IF EXISTS main."${name}"`)
  for (const o of objects) if (o.type === 'trigger') drop('TRIGGER', o.name)
  for (const o of objects) if (o.type === 'view') drop('VIEW', o.name)
  // Virtual tables first: dropping one drops the plain tables it keeps its data in.
  const virtual = (o: { sql: string | null }) => /^CREATE VIRTUAL TABLE/i.test(o.sql ?? '')
  for (const o of objects) if (o.type === 'table' && virtual(o)) drop('TABLE', o.name)
  for (const o of objects) {
    if (o.type === 'table' && !virtual(o) && o.name !== 'schema_version') drop('TABLE', o.name)
  }

  for (const sql of migrations) db.exec(sql)
  for (const t of kept) {
    const known = new Set(columns('main', t))
    const shared = columns('temp', `keep_${t}`).filter((c) => known.has(c))
    if (shared.length > 0) {
      const list = shared.map((c) => `"${c}"`).join(', ')
      db.exec(`INSERT OR IGNORE INTO main.${t} (${list}) SELECT ${list} FROM temp.keep_${t}`)
    }
    db.exec(`DROP TABLE temp.keep_${t}`)
  }
  db.prepare('UPDATE schema_version SET version = ?').run(migrations.length)
}

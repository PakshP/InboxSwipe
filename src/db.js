const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data', 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('wal_checkpoint(TRUNCATE)');

db.exec(`
    CREATE TABLE IF NOT EXISTS tokens (
                                          id INTEGER PRIMARY KEY CHECK (id = 1),
        refresh_token TEXT NOT NULL,
        updated_at INTEGER NOT NULL
        );

    CREATE TABLE IF NOT EXISTS messages (
                                            id TEXT PRIMARY KEY,
                                            thread_id TEXT,
                                            from_addr TEXT,
                                            subject TEXT,
                                            snippet TEXT,
                                            internal_date INTEGER,
                                            list_unsubscribe TEXT,
                                            decision TEXT,
                                            decided_at INTEGER,
                                            synced INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_undecided
        ON messages (internal_date DESC) WHERE decision IS NULL;

    CREATE TABLE IF NOT EXISTS meta (
                                        key TEXT PRIMARY KEY,
                                        value TEXT
    );
`);

// migrations
const cols = db.prepare(`PRAGMA table_info(messages)`).all().map(c => c.name);
if (!cols.includes('sender_email')) {
    db.exec(`ALTER TABLE messages ADD COLUMN sender_email TEXT`);
}
if (!cols.includes('batch_id')) {
    db.exec(`ALTER TABLE messages ADD COLUMN batch_id TEXT`);
}
if (cols.includes('thread_id')) {
    db.exec(`ALTER TABLE messages DROP COLUMN thread_id`);
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_sender ON messages (sender_email)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_batch ON messages (batch_id)`);

module.exports = db;
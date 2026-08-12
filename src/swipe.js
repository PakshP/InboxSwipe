const { google } = require('googleapis');
const db = require('./db');
const { getAuthedClient } = require('./auth');

const LABELS = {
    delete: 'Swipe/Delete',
    unsub: 'Swipe/Unsubscribe',
};

// label setup

async function ensureLabels(gmail) {
    const cached = db.prepare("SELECT value FROM meta WHERE key = 'label_ids'").get();
    if (cached) return JSON.parse(cached.value);

    const { data } = await gmail.users.labels.list({ userId: 'me' });
    const existing = Object.fromEntries((data.labels || []).map(l => [l.name, l.id]));

    const ids = {};
    for (const [key, name] of Object.entries(LABELS)) {
        if (existing[name]) {
            ids[key] = existing[name];
        } else {
            const { data: created } = await gmail.users.labels.create({
                userId: 'me',
                requestBody: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
            });
            ids[key] = created.id;
        }
    }
    db.prepare(`INSERT INTO meta (key, value) VALUES ('label_ids', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(JSON.stringify(ids));
    return ids;
}

// decisions

function nextCards(limit = 10) {
    return db.prepare(`
    SELECT m.id, m.from_addr, m.subject, m.snippet, m.internal_date, m.list_unsubscribe,
      (SELECT COUNT(*) FROM messages x WHERE x.sender_email = m.sender_email AND x.decision = 'unsub') AS senderUnsubCount,
      (SELECT COUNT(*) FROM messages x WHERE x.sender_email = m.sender_email) AS senderTotal
    FROM messages m
    WHERE m.decision IS NULL
    ORDER BY m.internal_date DESC
    LIMIT ?
  `).all(limit);
}

function decide(id, decision) {
    if (!['keep', 'delete', 'unsub'].includes(decision)) throw new Error('bad decision');
    const r = db.prepare(`
    UPDATE messages SET decision = ?, decided_at = ?, synced = 0
    WHERE id = ? AND decision IS NULL
  `).run(decision, Date.now(), id);
    return r.changes === 1;
}

function undo() {
    const last = db.prepare(`
    SELECT id, decision, synced FROM messages
    WHERE decision IS NOT NULL
    ORDER BY decided_at DESC LIMIT 1
  `).get();
    if (!last) return null;
    db.prepare(`UPDATE messages SET decision = NULL, decided_at = NULL, synced = 0 WHERE id = ?`)
        .run(last.id);
    return last;
}

// flush labels to GMAIL

async function flush() {
    const client = await getAuthedClient();
    if (!client) throw new Error('Not connected');
    const gmail = google.gmail({ version: 'v1', auth: client });
    const labelIds = await ensureLabels(gmail);

    let pushed = 0;
    for (const key of ['delete', 'unsub']) {
        const rows = db.prepare(
            `SELECT id FROM messages WHERE decision = ? AND synced = 0`
        ).all(key).map(r => r.id);

        for (let i = 0; i < rows.length; i += 1000) {
            const ids = rows.slice(i, i + 1000);
            await gmail.users.messages.batchModify({
                userId: 'me',
                requestBody: { ids, addLabelIds: [labelIds[key]] },
            });
            const mark = db.prepare(`UPDATE messages SET synced = 1 WHERE id = ?`);
            db.transaction(list => list.forEach(id => mark.run(id)))(ids);
            pushed += ids.length;
        }
    }
    return pushed;
}

async function removeLabel(id, decision) {
    const client = await getAuthedClient();
    if (!client) return;
    const gmail = google.gmail({ version: 'v1', auth: client });
    const labelIds = await ensureLabels(gmail);
    await gmail.users.messages.modify({
        userId: 'me',
        id,
        requestBody: { removeLabelIds: [labelIds[decision]] },
    });
}

function stats() {
    const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(decision IS NOT NULL) AS decided,
      SUM(decision = 'keep') AS kept,
      SUM(decision = 'delete') AS deleted,
      SUM(decision = 'unsub') AS unsubbed,
      SUM(decision IN ('delete','unsub') AND synced = 0) AS pendingFlush
    FROM messages
  `).get();
    return row;
}

module.exports = { nextCards, decide, undo, flush, removeLabel, stats };
const { google } = require('googleapis');
const db = require('./db');
const { getAuthedClient } = require('./auth');
const { extractEmail } = require('./sender');

const sleep = ms => new Promise(r => setTimeout(r, ms));

let state = { running: false, fetched: 0, total: 0, error: null, done: false };

function getHeader(headers, name) {
    const h = (headers || []).find(x => x.name.toLowerCase() === name.toLowerCase());
    return h ? h.value : null;
}

const insert = db.prepare(`
    INSERT OR IGNORE INTO messages (id, thread_id, from_addr, subject, snippet, internal_date, list_unsubscribe, sender_email)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const insertMany = db.transaction(rows => rows.forEach(r => insert.run(...r)));

async function fetchMeta(gmail, id) {
    const { data } = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'List-Unsubscribe'],
    });
    const h = data.payload && data.payload.headers;
    const from = getHeader(h, 'From');
    return [
        data.id,
        data.threadId,
        from,
        getHeader(h, 'Subject'),
        data.snippet || '',
        Number(data.internalDate),
        getHeader(h, 'List-Unsubscribe'),
        extractEmail(from),
    ];
}

async function runSync() {
    if (state.running) return;
    state = { running: true, fetched: 0, total: 0, error: null, done: false };
    try {
        const client = await getAuthedClient();
        if (!client) throw new Error('Not connected to Gmail');
        const gmail = google.gmail({ version: 'v1', auth: client });

        const profile = await gmail.users.getProfile({ userId: 'me' });
        state.total = profile.data.messagesTotal;
        state.fetched = db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;

        const fullSyncDone = db.prepare("SELECT value FROM meta WHERE key='full_sync_done'").get()?.value === '1';
        // resume token is ONLY for continuing an interrupted initial sync
        let pageToken = fullSyncDone
            ? undefined
            : (db.prepare("SELECT value FROM meta WHERE key='sync_page_token'").get()?.value || undefined);

        while (true) {
            const { data } = await gmail.users.messages.list({ userId: 'me', maxResults: 100, pageToken });
            const listed = (data.messages || []).map(m => m.id);
            let ids = [];
            if (listed.length) {
                const known = new Set(
                    db.prepare(`SELECT id FROM messages WHERE id IN (${listed.map(() => '?').join(',')})`)
                        .all(...listed).map(r => r.id)
                );
                ids = listed.filter(id => !known.has(id));
            }

            if (ids.length) {
                const rows = [];
                for (let i = 0; i < ids.length; i += 10) {
                    const chunk = ids.slice(i, i + 10);
                    const settled = await Promise.allSettled(chunk.map(id => fetchMetaRetry(gmail, id)));
                    for (const s of settled) {
                        if (s.status === 'fulfilled') rows.push(s.value);
                        else {
                            state.failed = (state.failed || 0) + 1;
                            if (state.failed <= 3) console.error('fetch failed:', s.reason && s.reason.message);
                        }
                    }
                    await sleep(1500);
                }
                insertMany(rows);
                state.fetched = db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
            }

            pageToken = data.nextPageToken;

            // incremental fast path: initial sync already complete and this whole page
            // was known -> everything older is known too, stop
            if (fullSyncDone && listed.length && ids.length === 0) break;

            if (!fullSyncDone) {
                db.prepare(`INSERT INTO meta (key,value) VALUES ('sync_page_token',?)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(pageToken || '');
            }
            if (!pageToken) break;
        }

        db.prepare(`INSERT INTO meta (key,value) VALUES ('full_sync_done','1')
                ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run();
        db.prepare(`DELETE FROM meta WHERE key='sync_page_token'`).run();
        state.done = true;
    } catch (e) {
        state.error = e.message;
    } finally {
        state.running = false;
    }
}

async function fetchMetaRetry(gmail, id, attempts = 5) {
    for (let i = 0; i < attempts; i++) {
        try {
            return await fetchMeta(gmail, id);
        } catch (e) {
            const code = e.code || e.status;
            if ((code === 429 || code === 403) && i < attempts - 1) {
                await sleep(2000 * Math.pow(2, i));
                continue;
            }
            throw e;
        }
    }
}

function getState() {
    return { ...state, inDb: db.prepare('SELECT COUNT(*) AS n FROM messages').get().n };
}

module.exports = { runSync, getState };
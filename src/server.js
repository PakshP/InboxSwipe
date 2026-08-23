require('dotenv').config();
const express = require('express');
const { google } = require('googleapis');
const db = require('./db');
const { getAuthUrl, handleCallback, getAuthedClient } = require('./auth');
const { runSync, getState } = require('./sync');
const swipe = require('./swipe');

const app = express();

app.use(express.json());
app.use(express.static('public'));

// GET
app.get('/oauth/callback', async (req, res) => {
    try {
        await handleCallback(req.query.code);
        res.redirect('/');
    } catch (e) {
        res.status(500).send(`OAuth failed: ${e.message}`);
    }
});

app.get('/api/next', (req, res) => {
    res.json({ cards: swipe.nextCards(10), stats: swipe.stats() });
});

app.get('/api/health', (req, res) => {
    res.json({ ok: true, messages: db.prepare('SELECT COUNT(*) AS n FROM messages').get().n });
});

app.get('/oauth/login', (req, res) => res.redirect(getAuthUrl()));

app.get('/oauth/callback', async (req, res) => {
    try {
        await handleCallback(req.query.code);
        res.send('Connected. You can close this tab.');
    } catch (e) {
        res.status(500).send(`OAuth failed: ${e.message}`);
    }
});

app.get('/api/status', async (req, res) => {
    const client = await getAuthedClient();
    if (!client) return res.json({ connected: false });
    const gmail = google.gmail({ version: 'v1', auth: client });
    const profile = await gmail.users.getProfile({ userId: 'me' });
    res.json({ connected: true, email: profile.data.emailAddress, totalMessages: profile.data.messagesTotal });
});

app.get('/api/sync/status', (req, res) => res.json(getState()));

// POST
app.post('/api/sync', (req, res) => {
    const force = req.body && req.body.force === true;
    const last = Number(db.prepare("SELECT value FROM meta WHERE key = 'last_sync_at'").get()?.value || 0);
    const DAY = 24 * 60 * 60 * 1000;

    if (!force && Date.now() - last < DAY) {
        const retryIn = Math.ceil((last + DAY - Date.now()) / 60000);
        return res.status(429).json({ error: 'sync_cooldown', retryInMinutes: retryIn });
    }

    db.prepare(`INSERT INTO meta (key, value) VALUES ('last_sync_at', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(Date.now()));
    runSync();
    res.json({ started: true });
});

app.post('/api/swipe', (req, res) => {
    const { id, decision } = req.body;
    try {
        const ok = swipe.decide(id, decision);
        const s = swipe.stats();
        const info = ok && decision === 'unsub' ? swipe.senderInfo(id) : null;
        res.json({ ok, stats: s, sweepOffer: info && info.undecided > 0 ? info : null });
        if (s.pendingFlush >= 50) swipe.flush().catch(e => console.error('flush:', e.message));
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/sweep', (req, res) => {
    const { exceptId, includeSelf } = req.body;
    const r = swipe.sweepSender(exceptId, includeSelf === true);
    const s = swipe.stats();
    res.json({ ...r, stats: s });
    if (s.pendingFlush >= 50) swipe.flush().catch(e => console.error('flush:', e.message));
});

app.post('/api/undo', async (req, res) => {
    const rows = swipe.undo();
    if (!rows) return res.json({ undone: null });
    const syncedRows = rows.filter(r => r.synced && r.decision !== 'keep');
    if (syncedRows.length) {
        swipe.removeLabelsBatch(syncedRows).catch(e => console.error('unlabel:', e.message));
    }
    res.json({ undone: rows.length });
});

app.post('/api/flush', async (req, res) => {
    try {
        res.json({ pushed: await swipe.flush() });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.listen(process.env.PORT, () => {
    console.log(`Listening on ${process.env.BASE_URL}`);
});
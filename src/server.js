require('dotenv').config();
const express = require('express');
const { google } = require('googleapis');
const db = require('./db');
const { getAuthUrl, handleCallback, getAuthedClient } = require('./auth');

const app = express();
app.use(express.json());
app.use(express.static('public'));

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

app.listen(process.env.PORT, () => {
    console.log(`Listening on ${process.env.BASE_URL}`);
});
const { google } = require('googleapis');
const db = require('./db');

const SCOPES = ['https://www.googleapis.com/auth/gmail.modify'];

function makeClient() {
    return new google.auth.OAuth2(
        process.env.GOOGLE_CLIENT_ID,
        process.env.GOOGLE_CLIENT_SECRET,
        `${process.env.BASE_URL}/oauth/callback`
    );
}

function getAuthUrl() {
    return makeClient().generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: SCOPES,
    });
}

async function handleCallback(code) {
    const client = makeClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) throw new Error('No refresh token returned');
    db.prepare(`
    INSERT INTO tokens (id, refresh_token, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET refresh_token = excluded.refresh_token, updated_at = excluded.updated_at
  `).run(tokens.refresh_token, Date.now());
}

async function getAuthedClient() {
    const row = db.prepare('SELECT refresh_token FROM tokens WHERE id = 1').get();
    if (!row) return null;
    const client = makeClient();
    client.setCredentials({ refresh_token: row.refresh_token });
    try {
        await client.getAccessToken();
        return client;
    } catch {
        return null;
    }
}

module.exports = { getAuthUrl, handleCallback, getAuthedClient };
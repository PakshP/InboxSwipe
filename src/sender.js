function extractEmail(fromAddr) {
    if (!fromAddr) return null;
    const m = fromAddr.match(/<([^>]+)>/);
    const email = (m ? m[1] : fromAddr).trim().toLowerCase();
    return email.includes('@') ? email : null;
}
module.exports = { extractEmail };
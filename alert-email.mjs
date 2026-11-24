const recipients = ['u4073637@uel.ac.uk', 'u4074222@uel.ac.uk'];

export function createAlertEmailer(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS alert_email_outbox(
    eventKey TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    sentAt TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  )`);
  const add = db.prepare('INSERT OR IGNORE INTO alert_email_outbox(eventKey,payload,createdAt) VALUES(?,?,?)');
  const pending = db.prepare('SELECT eventKey,payload,attempts FROM alert_email_outbox WHERE sentAt IS NULL ORDER BY createdAt LIMIT 10');
  const markSent = db.prepare('UPDATE alert_email_outbox SET sentAt=?,attempts=attempts+1 WHERE eventKey=? AND sentAt IS NULL');
  const markFailed = db.prepare('UPDATE alert_email_outbox SET attempts=attempts+1 WHERE eventKey=? AND sentAt IS NULL');
  const apiKey = process.env.BREVO_API_KEY || '';
  const from = process.env.ALERT_EMAIL_FROM || '';
  const match = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  const sender = {
    name: match?.[1]?.trim() || 'Data Centre NOC',
    email: (match?.[2] || from).trim(),
  };
  let sending = false;

  const configured = () => Boolean(apiKey && sender.email.includes('@'));
  const enqueue = (eventKey, details) => {
    if (!configured()) return;
    add.run(eventKey, JSON.stringify(details), new Date().toISOString());
    void flush();
  };
  const flush = async () => {
    if (!configured() || sending) return;
    sending = true;
    try {
      for (const item of pending.all()) {
        if (item.attempts >= 12) continue;
        const details = JSON.parse(item.payload);
        const body = {
          sender,
          to: recipients.map(email => ({ email })),
          subject: details.subject,
          textContent: details.text,
        };
        try {
          const response = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'api-key': apiKey, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(8000),
          });
          if (!response.ok) throw Error(`Email provider returned HTTP ${response.status}`);
          markSent.run(new Date().toISOString(), item.eventKey);
        } catch {
          markFailed.run(item.eventKey);
        }
      }
    } finally {
      sending = false;
    }
  };
  return { enqueue, flush, configured };
}

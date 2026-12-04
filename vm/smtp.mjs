// A small SMTP sender for the owner's mails (MailApp on the VM): Gmail over implicit TLS (smtp.gmail.com:465), AUTH
// PLAIN with an app password (config smtp.user / smtp.pass, /etc/chwisik-api/config.json). Text mails, UTF-8 subject
// and body. Node standard library only.
import tls from 'node:tls';

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const head = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=';

/** resolves when the server took the mail; rejects with the server's line otherwise */
export function sendMail({ host = 'smtp.gmail.com', port = 465, user, pass, from, to, subject, text, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, servername: host });
    let buf = '', step = 0, done = false;
    const body = b64(text || '').replace(/.{1,76}/g, '$&\r\n');
    const msg = [
      'From: ' + from, 'To: ' + to, 'Subject: ' + head(subject || ''), 'Date: ' + new Date().toUTCString(),
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body
    ].join('\r\n').replace(/\r\n\./g, '\r\n..');
    const cmds = [
      [220, 'EHLO chwisik-vm'], [250, 'AUTH PLAIN ' + b64('\0' + user + '\0' + pass)], [235, 'MAIL FROM:<' + from + '>'],
      [250, 'RCPT TO:<' + to + '>'], [250, 'DATA'], [354, msg + '\r\n.'], [250, 'QUIT']
    ];
    const finish = (err) => { if (done) return; done = true; clearTimeout(timer); try { sock.end(); } catch (e) { /* gone */ } err ? reject(err) : resolve(); };
    const timer = setTimeout(() => finish(new Error('smtp timeout')), timeoutMs);
    sock.on('error', finish);
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      for (;;) {
        const lines = buf.split('\r\n');
        // a reply ends with a line "NNN text" (a "NNN-" line continues it)
        const endIdx = lines.findIndex((l, i) => i < lines.length - 1 && /^\d{3} /.test(l));
        if (endIdx < 0) return;
        const line = lines[endIdx];
        buf = lines.slice(endIdx + 1).join('\r\n');
        const code = Number(line.slice(0, 3));
        if (step >= cmds.length) { finish(); return; }
        const [want, cmd] = cmds[step];
        if (code !== want) { finish(new Error('smtp ' + line.slice(0, 120))); return; }
        step++;
        sock.write(cmd + '\r\n');
        if (step === cmds.length) { setTimeout(() => finish(), 200); }
      }
    });
  });
}

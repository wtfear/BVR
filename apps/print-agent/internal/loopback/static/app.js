/* global document */
// Nagaraju Print Agent loopback page. Every call carries the per-boot token from the page's meta tag.
// All text goes in through textContent, never innerHTML.
'use strict';
const token = document.querySelector('meta[name="agent-token"]').content;
const $ = (id) => document.getElementById(id);
const say = (text, ok) => { const el = $('live'); el.textContent = text; el.className = ok ? 'ok' : 'bad'; };

async function call(method, path, body) {
  const init = { method, headers: { 'X-Agent-Local-Token': token }, credentials: 'omit', cache: 'no-store' };
  if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const MESSAGES = {
  FORBIDDEN: 'Refused: use a private LAN address (10.x, 172.16-31.x, 192.168.x).',
  BAD_REQUEST: 'Please check the values and try again.',
  TOKEN_REJECTED: 'The server rejected this token. The old token is still in use.',
  BUSY: 'Another operation is running. Try again in a moment.',
  DEV_TOKEN: 'This agent uses a development token: edit config.json instead.',
  INTERNAL_ERROR: 'Something went wrong. See the agent log.',
};
const explain = (r) => MESSAGES[r.data.error] || ('Error ' + r.status);

async function refresh() {
  const r = await call('GET', '/api/status');
  if (!r.ok) { say(explain(r), false); return; }
  $('conn').textContent = r.data.connected ? 'connected' : 'not connected';
  $('conn').className = r.data.connected ? 'ok' : 'bad';
  $('ver').textContent = r.data.version + (r.data.devToken ? ' (dev token)' : '');
  const body = $('printers');
  body.replaceChildren();
  for (const p of r.data.printers) {
    const tr = document.createElement('tr');
    for (const v of [p.role === 'COUNTER_BILL' ? 'Counter Bill' : 'Kitchen KOT', p.addr, p.status]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    body.append(tr);
  }
}

async function busy(button, fn) {
  button.disabled = true;
  try { await fn(); } catch { say('The agent did not answer.', false); } finally { button.disabled = false; }
}

document.addEventListener('DOMContentLoaded', () => {
  for (const b of document.querySelectorAll('button[data-test]')) {
    b.addEventListener('click', () => busy(b, async () => {
      const r = await call('POST', '/api/test-print', { role: b.dataset.test });
      if (!r.ok) say(explain(r), false);
      else say(r.data.printed ? 'Test slip printed.' : 'Not printed: ' + r.data.errorCode, r.data.printed);
      refresh();
    }));
  }
  $('printer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await call('POST', '/api/printer', { role: $('p-role').value, ip: $('p-ip').value.trim(), port: Number($('p-port').value) });
      say(r.ok ? 'Address saved.' : explain(r), r.ok);
      refresh();
    });
  });
  $('token-form').addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      say('Trying the new token with the server…', true);
      const r = await call('POST', '/api/token', { token: $('t-new').value.trim() });
      $('t-new').value = '';
      say(r.ok ? 'Token rotated and stored. Revoke the old token in Admin.' : explain(r), r.ok);
      refresh();
    });
  });
  $('scan').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    say('Scanning the LAN (up to a minute)…', true);
    const r = await call('POST', '/api/scan', {});
    if (!r.ok) { say(explain(r), false); return; }
    const list = $('found');
    list.replaceChildren();
    for (const p of r.data.printers) { const li = document.createElement('li'); li.textContent = p.ip + ' (' + p.status + ')'; list.append(li); }
    say(r.data.printers.length + ' printer(s) found.', true);
  }));
  refresh();
  setInterval(refresh, 10000);
});

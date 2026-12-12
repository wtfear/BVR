// The virtual printers behind AT-14 (DX §6 item 1): two independent TCP sockets, real status bytes, per-printer faults.
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from 'node:net';
import { startMockPrinter, type MockPrinter } from '../src/index.js';

const CUT = '\x1DVB\x00';
const open: MockPrinter[] = [];
const start = async () => { const p = await startMockPrinter({ role: 'KITCHEN_KOT', port: 0 }); open.push(p); return p; };
afterEach(async () => { for (const p of open.splice(0)) await p.close(); });

const send = (port: number, bytes: string, waitMs = 60) => new Promise<string>((resolve, reject) => {
  let got = '';
  const s = connect(port, '127.0.0.1', () => { s.write(Buffer.from(bytes, 'latin1')); setTimeout(() => { s.destroy(); resolve(got); }, waitMs); });
  s.on('data', (d) => { got += d.toString('latin1'); });
  s.on('error', reject);
});

describe('mock printer', () => {
  it('captures one slip per partial cut, with its beeps and its plain text', async () => {
    const p = await start();
    await send(p.port, `\x1B@\x1BE\x01KOT 1\x1BE\x00\n\x1BB\x03\x02${CUT}\x1B@BILL\n${CUT}`);
    expect(p.slips.map((s) => [s.text, s.beeps])).toEqual([['KOT 1\n', 3], ['BILL\n', 0]]);
  });
  it('answers DLE EOT with the fault that is set (RT-13): online, paper out, cover open', async () => {
    const p = await start();
    expect(await send(p.port, '\x10\x04\x01\x10\x04\x02\x10\x04\x04')).toBe('\x12\x12\x12');
    p.setFault('PAPER_OUT');
    expect(await send(p.port, '\x10\x04\x02\x10\x04\x04')).toBe('\x32\x72');
    p.setFault('COVER_OPEN');
    expect(await send(p.port, '\x10\x04\x02')).toBe('\x16');
  });
  it('HUNG accepts the connection and never answers or prints; OFFLINE refuses the connection', async () => {
    const p = await start();
    p.setFault('HUNG');
    expect(await send(p.port, `\x10\x04\x01x${CUT}`)).toBe('');
    expect(p.slips).toEqual([]);
    const { port } = p;
    await p.close();
    open.length = 0;
    await expect(send(port, 'x')).rejects.toThrow(/ECONNREFUSED/);
  });
});

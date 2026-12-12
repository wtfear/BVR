// Both virtual printers as a process: `node tools/mock-printer/dist/cli.js [--counter-port n] [--kitchen-port n]`.
// One JSON line per event on stdout: LISTENING with the real ports, then one SLIP per cut.
import { parseArgs } from 'node:util';
import { PORTS, startMockPrinter, type Slip } from './index.js';

const { values } = parseArgs({ options: { 'counter-port': { type: 'string' }, 'kitchen-port': { type: 'string' } } });
const print = (o: unknown) => { process.stdout.write(`${JSON.stringify(o)}\n`); };
const onSlip = (s: Slip) => print({ event: 'SLIP', role: s.role, beeps: s.beeps, text: s.text });
const counter = await startMockPrinter({ role: 'COUNTER_BILL', port: Number(values['counter-port'] ?? PORTS.COUNTER_BILL), onSlip });
const kitchen = await startMockPrinter({ role: 'KITCHEN_KOT', port: Number(values['kitchen-port'] ?? PORTS.KITCHEN_KOT), onSlip });
print({ event: 'LISTENING', ports: { COUNTER_BILL: counter.port, KITCHEN_KOT: kitchen.port } });

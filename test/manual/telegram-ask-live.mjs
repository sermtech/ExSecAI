/**
 * MANUAL, NOT A GATE: one real Telegram ask through a running dashboard, answered
 * by the owner tapping a button on his phone.
 *
 *   node test/manual/telegram-ask-live.mjs [--url http://127.0.0.1:3001] [--timeout 5]
 *
 * It creates a REAL ask (a message to the owner, and a record in that dashboard's
 * <DATA_ROOT>/CAPABILITIES/telegram-asks.json), then long-polls until the tap,
 * expiry or cancel, and prints the final record. Nothing else is touched.
 * Plan: docs/plans/2026-10-02-telegram-approval-buttons.md, step 10.
 */
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const base = `${flag('--url', 'http://127.0.0.1:3001')}/api/channels/telegram/asks`;
const timeoutMinutes = Number(flag('--timeout', '5'));

const route = await (await fetch(`${base}/route`)).json();
console.log('route:', JSON.stringify(route));
if (!route.polling) {
  console.error('That dashboard is not polling Telegram; nothing was asked.');
  process.exit(1);
}

const created = await fetch(base, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    question: `ExSecAI live test (${new Date().toISOString()}): tap a button.`,
    choices: [{ label: 'Approve', value: 'approve' }, { label: 'Deny', value: 'deny' }, { label: 'Later', value: 'later' }],
    timeoutMinutes,
    source: { kind: 'http', label: 'test/manual/telegram-ask-live.mjs' },
  }),
});
const body = await created.json();
console.log('create:', created.status, JSON.stringify(body));
if (!created.ok) process.exit(1);

let ask = body.ask;
const started = Date.now();
while (ask.status === 'pending') {
  const res = await fetch(`${base}/${ask.id}?waitSeconds=55`);
  ask = (await res.json()).ask;
  console.log(`  ${Math.round((Date.now() - started) / 1000)}s: ${ask.status}`);
}
console.log('final:', JSON.stringify(ask, null, 2));
process.exit(ask.status === 'answered' ? 0 : 2);

/**
 * LIVE smoke for parallel main chats + robust delete against a RUNNING dashboard
 * (docs/plans/2026-10-01-main-chat-parallel-and-delete.md). Drives /ws/chat with two
 * real sockets; never prompts a model.
 *
 *   node test/manual/main-chat-parallel-smoke.mjs <port> <dataRoot>
 *
 * Point it at a THROWAWAY server (EXSECAI_DATA_DIR=<temp> PORT=<spare>), never the
 * live root: it creates and deletes chats.
 */
import WebSocket from 'ws';
import fs from 'fs';
import path from 'path';

const [port, dataRoot] = process.argv.slice(2);
if (!port || !dataRoot) throw new Error('usage: main-chat-parallel-smoke.mjs <port> <dataRoot>');
const chatsDir = path.join(dataRoot, 'CHAT-SESSIONS');
const listIds = () => fs.readdirSync(chatsDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

function open() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/chat`);
    ws.msgs = [];
    ws.on('message', (d) => { try { ws.msgs.push(JSON.parse(d.toString())); } catch { /* binary */ } });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const last = (ws, type) => [...ws.msgs].reverse().find((m) => m.type === type);
const shown = (ws) => last(ws, 'chat_history')?.chatId;
async function until(pred, what) {
  for (let i = 0; i < 100; i++) { if (pred()) return; await sleep(50); }
  throw new Error(`timed out: ${what}`);
}
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`); };

const t1 = await open();
const t2 = await open();
await until(() => shown(t1) && shown(t2), 'both tabs land on a chat');
const landing = shown(t1);
check('two tabs connect and land on a chat', shown(t1) === shown(t2), landing);

// Give the landing chat content so New chat must create a second one.
fs.writeFileSync(path.join(chatsDir, `${landing}.json`), JSON.stringify({
  ...JSON.parse(fs.readFileSync(path.join(chatsDir, `${landing}.json`), 'utf8')),
  messages: [{ id: 'msg-1', role: 'user', content: 'hello', timestamp: Date.now() }],
}, null, 2));

const t1Histories = t1.msgs.filter((m) => m.type === 'chat_history').length;
t2.send(JSON.stringify({ type: 'new_session' }));
await until(() => shown(t2) && shown(t2) !== landing, 'tab 2 on a new chat');
await sleep(200);
check('New chat moves only the tab that asked', t1.msgs.filter((m) => m.type === 'chat_history').length === t1Histories && shown(t1) === landing);
const fresh = shown(t2);

t2.send(JSON.stringify({ type: 'new_session' }));
t2.send(JSON.stringify({ type: 'new_session' }));
await sleep(400);
check('repeated New chat reuses the empty chat', listIds().length === 2, `${listIds().length} chats on disk`);

t1.send(JSON.stringify({ type: 'delete_chat', id: landing }));
await until(() => last(t1, 'delete_result'), 'delete_result');
const dr = last(t1, 'delete_result');
check('delete_result names the deleted chat', dr.deleted.length === 1 && dr.deleted[0] === landing && dr.failed.length === 0, JSON.stringify(dr));
await until(() => shown(t1) !== landing, 'tab 1 moved off the deleted chat');
check('the tab that showed it moves to the remaining chat, nothing created', shown(t1) === fresh && listIds().length === 1, `shows ${shown(t1)}, ${listIds().length} on disk`);
check('the deleted chat file is gone', !listIds().includes(landing));

t1.send(JSON.stringify({ type: 'delete_chat', ids: [fresh, '../nope'] }));
await until(() => last(t1, 'delete_result')?.deleted?.includes(fresh), 'second delete_result');
const dr2 = last(t1, 'delete_result');
check('a bad id is reported, not swallowed', dr2.failed.length === 1 && /invalid chat id/.test(dr2.failed[0].error));
await sleep(300);
check('deleting the last chat leaves exactly one empty chat', listIds().length === 1 && !listIds().includes(fresh), listIds().join(','));

t1.close();
t2.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

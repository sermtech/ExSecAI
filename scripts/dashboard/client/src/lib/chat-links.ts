/**
 * CHAT ADDRESSES IN A REPLY ARE LINKS (2026-11-09). Chief's notices end each line
 * with the chat's address, `[<kind>/<projectId>/<chatId>]` -- the handle the
 * server prints (fleet-updates.js) and the fleet tools take (capabilities/fleet.js)
 * -- and Chief is told to name chats the same way. `remarkChatHandles` turns each
 * chat address into a link to `#chat=<projectId>/<chatId>`, the navigator key
 * (nav-adapter#chatNavKey); the chat draws it as a chip (`chat/ChatLink`). Only
 * the two CHAT kinds link: a thread or project handle opens nothing in the panel.
 * A remark plugin rather than a string replace, so an address inside code stays text.
 */
const HANDLE = /\[(general|workspace)\/([^\s/[\]]+)\/([^\s/[\]]+)\]/g;
const HREF_PREFIX = '#chat=';

/** The slice of an mdast node this walks (no @types/mdast dependency for one plugin). */
interface MdNode { type: string; value?: string; url?: string; children?: MdNode[] }

/** A piece of text: plain, or one chat address with its navigator key. */
export type ChatTextPart = string | { chatKey: string; raw: string };

/**
 * The ONE place a chat address is recognised: the remark plugin (replies) and
 * plain-text messages (a delivered [Fleet update] is a USER message) both use it.
 */
export function splitChatHandles(value: string): ChatTextPart[] {
  const out: ChatTextPart[] = [];
  let last = 0;
  for (const m of value.matchAll(HANDLE)) {
    if (m.index > last) out.push(value.slice(last, m.index));
    out.push({ chatKey: `${m[2]}/${m[3]}`, raw: m[0] });
    last = m.index + m[0].length;
  }
  if (last < value.length) out.push(value.slice(last));
  return out;
}

/** The href of a chat link: the navigator key, each part escaped. */
export function chatHref(chatKey: string): string {
  const [projectId, chatId] = chatKey.split('/');
  return `${HREF_PREFIX}${encodeURIComponent(projectId)}/${encodeURIComponent(chatId)}`;
}

function splitText(value: string): MdNode[] {
  return splitChatHandles(value).map((part) => (typeof part === 'string'
    ? { type: 'text', value: part }
    : { type: 'link', url: chatHref(part.chatKey), children: [{ type: 'text', value: part.raw }] }));
}

function walk(node: MdNode): void {
  // A link's own text never nests another link.
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((c) => {
    if (c.type === 'text') return splitText(c.value ?? '');
    walk(c);
    return [c];
  });
}

export function remarkChatHandles() {
  return (tree: MdNode) => { walk(tree); };
}

/**
 * The navigator key a chat link points at, or null for any other href. A model
 * writes the links in a reply, so a malformed escape is "not a chat link" rather
 * than a URIError thrown in the middle of rendering the chat.
 */
export function chatKeyOfHref(href: string): string | null {
  if (!href.startsWith(HREF_PREFIX)) return null;
  const [projectId, chatId] = href.slice(HREF_PREFIX.length).split('/');
  if (!projectId || !chatId) return null;
  try {
    return `${decodeURIComponent(projectId)}/${decodeURIComponent(chatId)}`;
  } catch {
    return null;
  }
}

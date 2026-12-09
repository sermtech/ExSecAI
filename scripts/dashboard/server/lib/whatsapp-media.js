/**
 * whatsapp-media.js -- how a file goes OUT on WhatsApp.
 *
 * The one builder for an outbound Baileys content object, used by the guarded
 * send route and the notification adapter alike. Kind and MIME come from
 * `file-types.js` (the app's one type rule) -- the adapter used to carry its own
 * eight-entry MIME map, the last one `docs/plans/2026-10-01-one-file-system.md`
 * left behind.
 *
 * Inline only for formats WhatsApp renders inline; everything else is a
 * document, which always arrives. Audio carries no caption on WhatsApp, so a
 * captioned audio file is sent as a document rather than losing the caption.
 */
import { kindOf, mimeOf } from './file-types.js';

const INLINE_IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const INLINE_VIDEO = new Set(['video/mp4']);
const INLINE_AUDIO = new Set(['audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/aac']);

/**
 * @param {{ buffer: Buffer, fileName: string, caption?: string, text?: string }} input
 * @returns {object} Baileys `sendMessage` content
 */
export function buildOutboundContent({ buffer, fileName, caption, text }) {
  if (!fileName) throw new Error('buildOutboundContent: fileName is required');
  if (!buffer || buffer.length === 0) throw new Error(`buildOutboundContent: ${fileName} is empty`);
  const mimetype = mimeOf(fileName);
  const kind = kindOf(fileName);
  const cap = caption || text || undefined;
  const withCaption = (obj) => (cap ? { ...obj, caption: cap } : obj);

  if (kind === 'image' && INLINE_IMAGE.has(mimetype)) return withCaption({ image: buffer, mimetype });
  if (kind === 'video' && INLINE_VIDEO.has(mimetype)) return withCaption({ video: buffer, mimetype });
  if (kind === 'audio' && INLINE_AUDIO.has(mimetype) && !cap) return { audio: buffer, mimetype };
  return withCaption({ document: buffer, mimetype, fileName });
}

/**
 * "chat N" voice numbering -- RE-EXPORT ONLY. The rule lives in
 * `scripts/core/voice-chat-number.js` so the finalize, the delivery and the
 * navigator badge cannot number a workspace's chats differently.
 */
export {
  parseChatNumber, numberChats, chatByNumber, chatCountLine,
  type ChatNumberPick,
} from '../../../../core/voice-chat-number.js';

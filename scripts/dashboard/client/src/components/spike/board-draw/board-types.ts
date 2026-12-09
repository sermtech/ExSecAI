// Shared vocabulary for the Excalidraw-native board spike (SPIKE B).
//
// Deliberately free of any @excalidraw/excalidraw import. The page imports these
// types and the controller interface, and the ~14MB Excalidraw chunk has to stay
// behind the React.lazy boundary -- the same rule ExcalidrawCanvas.tsx states and
// the same rule vite.config.ts's manualChunks comment was written to protect.

/**
 * What a board element IS, recorded on the element so the structure survives a
 * round-trip through the scene file. See board-custom-data.ts.
 *
 * There is deliberately no 'image' member. Images arrive through Excalidraw's
 * own paste handler, which this spike does not wrap (see BoardController
 * .pasteImageFromClipboard), so nothing would ever write that tag and a reader
 * counting it would always get zero. Image count comes from scene.files instead,
 * which is where images actually live.
 */
export type BoardKind = 'note' | 'link-card' | 'video';

/** A demo/programmatic item before it becomes Excalidraw geometry. */
export type BoardItemSpec =
  | { kind: 'heading'; id: string; x: number; y: number; text: string; fontSize: number; color: string }
  | { kind: 'note'; id: string; x: number; y: number; width: number; height: number; text: string; fill: string; stroke: string }
  | { kind: 'link-card'; id: string; x: number; y: number; width: number; height: number; title: string; url: string }
  | { kind: 'video'; id: string; x: number; y: number; url: string };

export interface BoardArrowSpec {
  from: string;
  to: string;
}

/** The one heading size the board uses. Named here because two modules need it:
 *  demo-board.ts writes it onto the title, and board-elements.ts lists it among
 *  the fonts that must be loaded before any text can be measured. */
export const HEADING_FONT_SIZE = 28;

/**
 * The imperative surface the page drives the canvas through.
 *
 * It exists because the toolbar lives in the page (eager chunk) while every
 * action needs Excalidraw (lazy chunk). The lazy module hands one of these up
 * through onController, exactly as WorkspaceDrawPanel receives an ExcalidrawApi.
 *
 * Every method FAILS LOUDLY: addVideo throws with the resolver's own reason for
 * an unsupported URL rather than drawing a card that will never render.
 */
export interface BoardController {
  addNote(text: string): void;
  addLinkCard(input: { url: string; title: string }): void;
  addVideo(url: string): void;
  /** Reads the system clipboard and hands the image to Excalidraw's OWN paste
   *  handler, so the resize/dedupe/undo pipeline stays single-sourced. */
  pasteImageFromClipboard(): Promise<void>;
  seedDemo(): void;
  clear(): void;
}

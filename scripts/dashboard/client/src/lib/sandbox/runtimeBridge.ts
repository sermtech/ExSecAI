// Parent-side postMessage bridge: forwards tagged requests from a widget
// iframe's window.exsecai client to the server, then posts the response back
// to the originating window, correlated by id. Untagged messages are ignored
// (do not forward arbitrary postMessage traffic to the server).

import { EXSECAI_TAG } from './widgetSrcdoc';

export { EXSECAI_TAG };

export interface BridgeRequest {
  id: string;
  method: string;
  params: unknown;
}

export interface BridgeResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface CreateBridgeOptions {
  send: (request: BridgeRequest) => Promise<BridgeResponse>;
}

export interface Bridge {
  onMessage: (event: MessageEvent) => Promise<void>;
}

export function createBridge({ send }: CreateBridgeOptions): Bridge {
  async function onMessage(event: MessageEvent): Promise<void> {
    const data = event.data as Record<string, unknown> | null | undefined;
    if (!data || !data[EXSECAI_TAG]) {
      return;
    }

    const { id, method, params } = data as { id: string; method: string; params: unknown };
    const source = event.source as { postMessage: (msg: unknown) => void } | null;

    try {
      const response = await send({ id, method, params });
      source?.postMessage({ [EXSECAI_TAG]: true, id, ...response });
    } catch (err) {
      source?.postMessage({ [EXSECAI_TAG]: true, id, ok: false, error: String(err) });
    }
  }

  return { onMessage };
}

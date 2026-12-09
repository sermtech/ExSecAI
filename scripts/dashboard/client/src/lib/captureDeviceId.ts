/**
 * This origin's declared capture device id, and a way to notice it changing.
 *
 * Two unrelated things need it: `useCaptureDevice` (which owns declaring it) and
 * the chat socket (which puts it on the WS URL so a Phoenix turn can be marked
 * in whatever capture is running on THIS device). They are in different parts of
 * the tree with no common owner above them, so the value travels through
 * localStorage plus one event rather than through props.
 *
 * The event is why this is a module instead of two `localStorage.getItem` calls:
 * the id is declared for the first time DURING a session, on the first
 * Phoenix or Rec tap. Without a notification the chat socket would keep the URL it
 * connected with and the whole of that first capture -- the long one, the one
 * the user just started -- would get no markers until a page reload.
 *
 * localStorage is right here despite the per-origin lesson from the voice
 * overrides: this value is DELIBERATELY per-origin. It is a pointer into the
 * server-side registry, and binding each origin to a device is the entire point.
 */
import { useEffect, useState } from 'react';

const KEY = 'exsecai.capture.deviceId';

/** Fired on this window when the declared device changes. */
export const CAPTURE_DEVICE_EVENT = 'exsecai:capture-device';

export function readCaptureDeviceId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(KEY);
}

/** Persist the declaration and tell anything listening. */
export function publishCaptureDeviceId(deviceId: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(KEY, deviceId);
  window.dispatchEvent(new CustomEvent(CAPTURE_DEVICE_EVENT, { detail: deviceId }));
}

/** The declared device id, re-read whenever it is published. */
export function useCaptureDeviceId(): string | null {
  const [deviceId, setDeviceId] = useState<string | null>(() => readCaptureDeviceId());

  useEffect(() => {
    const onChange = () => setDeviceId(readCaptureDeviceId());
    window.addEventListener(CAPTURE_DEVICE_EVENT, onChange);
    // `storage` fires for OTHER tabs on this origin. A second tab that declared
    // the device should not leave this one's socket unmarked.
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(CAPTURE_DEVICE_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  return deviceId;
}

/**
 * Ask the app shell to NAME this browser, through the one declare flow that
 * exists: Layout's `captureDevice.ensure` and its `CaptureDevicePicker`. A
 * setting deep in a chat surface ("Speak replies on this device") needs a
 * declared device before it can be saved, and the picker lives in Layout, so the
 * request travels as a window event -- the pattern of `requestStartRecording`.
 *
 * Resolves with the device id, or null when the owner abandoned the picker.
 * REJECTS when nothing handled the request, so a surface mounted outside the
 * shell says so instead of waiting forever.
 */
export const DECLARE_DEVICE_EVENT = 'exsecai:declare-device';

export interface DeclareDeviceDetail {
  /** Set synchronously by the handler; with it, `answer`. */
  handled: boolean;
  /** The device id, null when abandoned; rejects when declaring failed. */
  answer: Promise<string | null> | null;
}

export function requestDeviceDeclaration(): Promise<string | null> {
  const detail: DeclareDeviceDetail = { handled: false, answer: null };
  window.dispatchEvent(new CustomEvent(DECLARE_DEVICE_EVENT, { detail }));
  if (!detail.handled || !detail.answer) {
    return Promise.reject(new Error('Nothing in this window can name this device'));
  }
  return detail.answer;
}

/**
 * The Captures data hooks.
 *
 * The LIST is SSE-backed on the shared multiplexed connection: the REC
 * indicator has to be right on a device that is not the one recording, and the
 * transcription watermark moves on a background tick that no user action
 * corresponds to. Polling would either be slow or spend one of the origin's six
 * connections. Everything else is an ordinary query -- a transcript changes only
 * when a tick lands, and the list already tells us when that happened.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  listCaptures, fetchCapture, fetchCaptureNotes, fetchCaptureTranscript,
  listCaptureDevices, renameCaptureDevice,
  organizeCapture, buildCaptureDigest, listCaptureDigests, fetchCaptureDigestFile,
  patchCapture, deleteCapture, stopCapture, retranscribeCapture, transcribeCaptureNow,
} from '../lib/api/captures';
import { STREAM_TOPICS } from '../lib/stream-topics';
import { useSSEBackedQuery } from './useSSESnapshot';
import { useToast } from './useToast';
import type { CapturePatch } from '../lib/types/capture';

export const capturesKey = ['captures'] as const;

/** Every capture, newest first, kept live by the `captures` stream topic. */
export function useCaptures() {
  return useSSEBackedQuery({
    queryKey: capturesKey,
    queryFn: listCaptures,
    topic: STREAM_TOPICS.captures,
  });
}

/** The full record: tracks, segments, the things the summary deliberately omits. */
export function useCapture(id: string | null) {
  return useQuery({
    queryKey: ['capture', id],
    queryFn: () => fetchCapture(id as string),
    enabled: !!id,
  });
}

export function useCaptureNotes(id: string | null) {
  return useQuery({
    queryKey: ['capture-notes', id],
    queryFn: () => fetchCaptureNotes(id as string),
    enabled: !!id,
  });
}

/** With no trackId this is the MERGED view -- every lane interleaved by time. */
export function useCaptureTranscript(id: string | null, trackId?: string) {
  return useQuery({
    queryKey: ['capture-transcript', id, trackId ?? 'merged'],
    queryFn: () => fetchCaptureTranscript(id as string, trackId),
    enabled: !!id,
  });
}

export function useCaptureDevices() {
  return useQuery({ queryKey: ['capture-devices'], queryFn: listCaptureDevices });
}

export function useCaptureDigests() {
  return useQuery({ queryKey: ['capture-digests'], queryFn: listCaptureDigests });
}

export function useCaptureDigestFile(name: string | null) {
  return useQuery({
    queryKey: ['capture-digest', name],
    queryFn: () => fetchCaptureDigestFile(name as string),
    enabled: !!name,
  });
}

export function useCaptureCommands() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const invalidateList = () => qc.invalidateQueries({ queryKey: capturesKey });
  const errToast = (action: string) => (err: unknown) =>
    showToast('error', `${action} failed: ${(err as Error).message || 'Unknown error'}`);

  const patch = useMutation({
    mutationFn: ({ id, patch: p }: { id: string; patch: CapturePatch }) => patchCapture(id, p),
    onSettled: (_d, _e, vars) => {
      invalidateList();
      qc.invalidateQueries({ queryKey: ['capture', vars.id] });
    },
    onError: errToast('Update capture'),
  });

  const stop = useMutation({
    mutationFn: (id: string) => stopCapture(id),
    onSettled: invalidateList,
    onError: errToast('Stop capture'),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteCapture(id),
    onSettled: invalidateList,
    onError: errToast('Delete capture'),
  });

  const organize = useMutation({
    mutationFn: ({ id, fromScratch }: { id: string; fromScratch?: boolean }) =>
      organizeCapture(id, { fromScratch }),
    onSuccess: (result) => {
      // The button is worth pressing only when it did something; a capture
      // already organized to its ceiling reports zero calls, and saying nothing
      // would read as a failure.
      showToast('success', result.calls
        ? `Organized ${result.calls} block(s)${result.archived ? `, archived ${result.archived}` : ''}`
        : 'Already up to date with what has been transcribed');
    },
    onSettled: (_d, _e, vars) => {
      invalidateList();
      qc.invalidateQueries({ queryKey: ['capture-notes', vars.id] });
    },
    onError: errToast('Organize'),
  });

  const transcribeNow = useMutation({
    mutationFn: (id: string) => transcribeCaptureNow(id),
    onSuccess: (r) => showToast(
      r.failed ? 'error' : 'success',
      r.windows || r.measured
        // Named precisely, because "done" over a partial pass is a lie: a pass
        // is bounded (maxWindows), so a long capture needs several.
        ? `Transcribed ${r.windows} window(s)${r.failed ? `, ${r.failed} failed` : ''}`
        : 'Nothing left to transcribe in this capture'),
    onSettled: (_d, _e, id) => {
      invalidateList();
      qc.invalidateQueries({ queryKey: ['capture-transcript', id] });
      qc.invalidateQueries({ queryKey: ['capture', id] });
    },
    onError: errToast('Transcribe'),
  });

  const retranscribe = useMutation({
    mutationFn: (id: string) => retranscribeCapture(id),
    onSuccess: () => showToast('success',
      'Transcript cleared. The next background pass will read the audio again.'),
    onSettled: (_d, _e, id) => {
      invalidateList();
      qc.invalidateQueries({ queryKey: ['capture-transcript', id] });
    },
    onError: errToast('Re-transcribe'),
  });

  const digest = useMutation({
    mutationFn: ({ fromMs, toMs }: { fromMs: number; toMs: number }) =>
      buildCaptureDigest(fromMs, toMs),
    onError: errToast('Digest'),
  });

  const rename = useMutation({
    mutationFn: ({ deviceId, name }: { deviceId: string; name: string }) =>
      renameCaptureDevice(deviceId, name),
    // Only the registry changes. Existing captures keep the `deviceName` they
    // were recorded under -- the record is not rewritten -- so the page resolves
    // the CURRENT name through the registry by deviceId (resolveDeviceName in
    // lib/capture-view.ts) rather than this invalidating anything else.
    onSettled: () => qc.invalidateQueries({ queryKey: ['capture-devices'] }),
    onError: errToast('Rename device'),
  });

  return { patch, stop, remove, organize, transcribeNow, retranscribe, digest, rename };
}

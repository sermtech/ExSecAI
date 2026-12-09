/**
 * The ONE pinned pocket-tts release. The installer downloads exactly this asset
 * and checks this SHA256; the engine refuses a binary reporting another version.
 * Upgrading is a deliberate re-pin plus a re-measure (spikes/pocket-tts/), because
 * the Rust binary lags the Python package and its audio is not bit-identical.
 *
 * Note the release tag and the asset version differ: release v4.0.1 ships the
 * Rust binary built as 3.3.0 (checked 2026-10-29).
 */
export const POCKET_RELEASE = Object.freeze({
  repo: 'kyutai-labs/pocket-tts',
  tag: 'v4.0.1',
  asset: 'pocket-tts-3.3.0-x86_64-pc-windows-msvc.zip',
  sha256: '98753041f2e65744b989776f87bccb93f1f574a08afe1890c5427ec94cd6309c',
  version: '3.3.0',
});

/** Under CODE_ROOT, gitignored: a tool the app ships with, not user data. */
export const POCKET_INSTALL_DIR = ['vendor', 'pocket-tts'];

export const POCKET_INSTALL_COMMAND = 'node scripts/install-pocket-tts.js';

/**
 * The Hugging Face files the pinned binary loads, at the revisions compiled into
 * it (read out of pocket-tts.exe 3.3.0, 2026-10-30). Per language it tries the
 * GATED voice-cloning model first and falls back to the ungated one, so BOTH must
 * be cached or a failed gated load reaches for the network (incident 2026-10-30).
 * Voices are `languages/<lang>/embeddings/<voice>.safetensors` at `voicesRev`.
 * The installer fetches all of it; re-pinning the binary means re-reading these.
 */
export const POCKET_WEIGHTS = Object.freeze({
  gatedRepo: 'kyutai/pocket-tts',
  repo: 'kyutai/pocket-tts-without-voice-cloning',
  voicesRev: 'a3055dcb533cf2ec90458008a01e7cef550bae2a',
  languages: Object.freeze({
    english: { gatedRev: 'db04f0e653473e5c7333c69686ac92b7460b0c1d', rev: 'a7056f505a4a8ca72d8b5fb1440071d6f1a35739', tokenizer: 'tokenizer.json', tokenizerRev: '00eac05ed3d16bdc3f6b5d598874019c34a89214' },
    portuguese: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '4e1e0a3e611c51c0b4ed8174fc10f32a54644303' },
    spanish: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '4e1e0a3e611c51c0b4ed8174fc10f32a54644303' },
    french: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '8843db76457a91db32077edf8dfcd1c0e3e755fd' },
    german: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '4e1e0a3e611c51c0b4ed8174fc10f32a54644303' },
    italian: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '4e1e0a3e611c51c0b4ed8174fc10f32a54644303' },
    dutch: { gatedRev: '3e82814a68665eec246ff649b14c71331f955c06', rev: '1e08e6a23401048648a9fdcfde2f89348215c2a7', tokenizer: 'tokenizer.json', tokenizerRev: '4e1e0a3e611c51c0b4ed8174fc10f32a54644303' },
  }),
  /** Loaded by name with no revision (so through refs/main): the clone reference clip. */
  extra: Object.freeze([
    { repo: 'kyutai/pocket-tts-without-voice-cloning', rev: '00eac05ed3d16bdc3f6b5d598874019c34a89214', path: 'tokenizer.json' },
    { repo: 'kyutai/tts-voices', rev: '323332d33f997de8394f24a193e1a76df720e01a', path: 'alba-mackenna/casual.wav', ref: 'main' },
  ]),
});

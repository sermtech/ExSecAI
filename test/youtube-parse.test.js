import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseYouTubeInput,
  thumbnailUrl,
  buildActionSpec,
  kbFilename,
  extractPlaylistId,
  parseDownloadOutput,
  markdownToWatchSummary,
  transcriptTextFromJson,
} from '../scripts/dashboard/server/lib/youtube-parse.js';

// ---- parseYouTubeInput: videos ----

test('parses a standard watch URL as a video', () => {
  const r = parseYouTubeInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(r.kind, 'video');
  assert.equal(r.videoId, 'dQw4w9WgXcQ');
});

test('parses a youtu.be short link as a video', () => {
  const r = parseYouTubeInput('https://youtu.be/dQw4w9WgXcQ?t=30');
  assert.equal(r.kind, 'video');
  assert.equal(r.videoId, 'dQw4w9WgXcQ');
});

test('parses a bare 11-char id as a video', () => {
  const r = parseYouTubeInput('dQw4w9WgXcQ');
  assert.equal(r.kind, 'video');
  assert.equal(r.videoId, 'dQw4w9WgXcQ');
});

test('parses a /shorts/ URL as a video', () => {
  const r = parseYouTubeInput('https://www.youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(r.kind, 'video');
  assert.equal(r.videoId, 'dQw4w9WgXcQ');
});

test('a watch URL that also carries a list= is still a video (specific video wins)', () => {
  const r = parseYouTubeInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123DEF45');
  assert.equal(r.kind, 'video');
  assert.equal(r.videoId, 'dQw4w9WgXcQ');
});

// ---- parseYouTubeInput: playlists ----

test('parses a /playlist?list= URL as a playlist', () => {
  const r = parseYouTubeInput('https://www.youtube.com/playlist?list=PLabc123DEF456');
  assert.equal(r.kind, 'playlist');
  assert.equal(r.playlistId, 'PLabc123DEF456');
});

// ---- parseYouTubeInput: invalid ----

test('rejects empty input', () => {
  assert.equal(parseYouTubeInput('').kind, 'invalid');
  assert.equal(parseYouTubeInput('   ').kind, 'invalid');
});

test('rejects a non-YouTube URL', () => {
  assert.equal(parseYouTubeInput('https://example.com/watch?v=dQw4w9WgXcQ').kind, 'invalid');
});

test('rejects a random string that is not an id', () => {
  assert.equal(parseYouTubeInput('not a url at all').kind, 'invalid');
});

// ---- thumbnailUrl ----

test('thumbnailUrl builds the ytimg hqdefault URL', () => {
  assert.equal(thumbnailUrl('dQw4w9WgXcQ'), 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
});

// ---- buildActionSpec ----

const OUT = 'C:/tmp/out';
const YTI = 'C:/proj/.pi/skills/yt-intelligence/yti.cmd';
const URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

test('transcript spec runs yti process --no-summary --format txt', () => {
  const s = buildActionSpec('transcript', { url: URL, outputDir: OUT, ytiPath: YTI });
  assert.equal(s.cmd, YTI);
  assert.deepEqual(s.args, ['process', URL, '--no-summary', '--format', 'txt', '--output-dir', OUT]);
});

test('kb spec fetches a plain txt transcript (route writes the note)', () => {
  const s = buildActionSpec('kb', { url: URL, outputDir: OUT, ytiPath: YTI });
  assert.deepEqual(s.args, ['process', URL, '--no-summary', '--format', 'txt', '--output-dir', OUT]);
});

test('watch spec fetches transcript JSON (route runs build-html next)', () => {
  const s = buildActionSpec('watch', { url: URL, outputDir: OUT, ytiPath: YTI });
  assert.deepEqual(s.args, ['process', URL, '--no-summary', '--format', 'json', '--output-dir', OUT]);
});

test('summarize spec fetches a plain txt transcript (the chat agent summarizes it)', () => {
  const s = buildActionSpec('summarize', { url: URL, outputDir: OUT, ytiPath: YTI });
  assert.deepEqual(s.args, ['process', URL, '--no-summary', '--format', 'txt', '--output-dir', OUT]);
});

test('buildActionSpec throws on an unknown action (fail-fast)', () => {
  assert.throws(() => buildActionSpec('delete-everything', { url: URL, outputDir: OUT, ytiPath: YTI }), /unknown action/i);
});

// ---- kbFilename ----

test('kbFilename is a safe, id-suffixed markdown name', () => {
  const name = kbFilename('dQw4w9WgXcQ', 'Rick Astley - Never Gonna Give You Up (Video)');
  assert.match(name, /\.md$/);
  assert.match(name, /dQw4w9WgXcQ/);
  // no path separators or unsafe chars
  assert.doesNotMatch(name, /[\\/:*?"<>|]/);
});

test('kbFilename tolerates an empty title', () => {
  const name = kbFilename('dQw4w9WgXcQ', '');
  assert.match(name, /dQw4w9WgXcQ\.md$/);
});

// ---- extractPlaylistId ----

test('extractPlaylistId reads the list= from a /playlist URL', () => {
  assert.equal(extractPlaylistId('https://www.youtube.com/playlist?list=PLabc123DEF456'), 'PLabc123DEF456');
});

test('extractPlaylistId reads the list= even from a watch URL', () => {
  assert.equal(extractPlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLq7B4mXGdNc'), 'PLq7B4mXGdNc');
});

test('extractPlaylistId accepts a bare PL-style id', () => {
  assert.equal(extractPlaylistId('PLq7B4mXGdNcRw1xYp3hVzJa8eT5uSk2LF'), 'PLq7B4mXGdNcRw1xYp3hVzJa8eT5uSk2LF');
});

test('extractPlaylistId returns null for a video without a list', () => {
  assert.equal(extractPlaylistId('https://youtu.be/dQw4w9WgXcQ'), null);
});

test('extractPlaylistId returns null for garbage', () => {
  assert.equal(extractPlaylistId('garbage'), null);
});

// ---- parseDownloadOutput ----

const OUT_480 = `--- download link (muxed mp4, resumable self-hosted) ---
link:    http://host:3001/dl/my-video-abcd1234.mp4
delete:  http://host:3001/dl/my-video-abcd1234.mp4/del
size:    42.0 MB
expires: 24h`;

// A CDN link is not a file we host: nothing after the last slash is a servable
// filename, so servedName must be null (the executor turns that into a throw).
const OUT_CDN = `--- direct link ---
link:    https://rr3---sn-xyz.googlevideo.com/videoplayback?foo=bar
note:    expires in ~6h`;

test('parseDownloadOutput reads the saved /dl link and its served filename', () => {
  const r = parseDownloadOutput(OUT_480);
  assert.equal(r.downloadUrl, 'http://host:3001/dl/my-video-abcd1234.mp4');
  assert.equal(r.servedName, 'my-video-abcd1234.mp4');
});

test('parseDownloadOutput yields servedName null for a link we do not host', () => {
  const r = parseDownloadOutput(OUT_CDN);
  assert.match(r.downloadUrl, /googlevideo/);
  assert.equal(r.servedName, null);
});

test('parseDownloadOutput returns null url when no link line is present', () => {
  const r = parseDownloadOutput('ERROR: something broke');
  assert.equal(r.downloadUrl, null);
  assert.equal(r.servedName, null);
});

// ---- markdownToWatchSummary ----

test('markdownToWatchSummary wraps rendered markdown in a single Summary section', () => {
  const s = markdownToWatchSummary('## TL;DR\n\n- point one\n- point two');
  assert.equal(s.sections.length, 1);
  assert.equal(s.sections[0].heading, 'Summary');
  // marked renders headings and bullets to HTML -> guaranteed non-empty body
  assert.match(s.sections[0].body_html, /<h/);
  assert.match(s.sections[0].body_html, /<li>/);
});

test('markdownToWatchSummary yields a non-empty section even for plain text', () => {
  const s = markdownToWatchSummary('just a sentence');
  assert.equal(s.sections[0].heading, 'Summary');
  assert.match(s.sections[0].body_html, /just a sentence/);
});

test('markdownToWatchSummary tolerates empty/nullish input without throwing', () => {
  assert.equal(markdownToWatchSummary('').sections[0].heading, 'Summary');
  assert.equal(markdownToWatchSummary(null).sections[0].heading, 'Summary');
});

// ---- transcriptTextFromJson ----

test('transcriptTextFromJson joins segment text (array, .transcript, .segments shapes)', () => {
  assert.equal(transcriptTextFromJson([{ text: 'a' }, { text: 'b' }]), 'a b');
  assert.equal(transcriptTextFromJson({ transcript: [{ text: 'x' }, { text: 'y' }] }), 'x y');
  assert.equal(transcriptTextFromJson({ segments: [{ text: 'm' }] }), 'm');
});

test('transcriptTextFromJson finds a nested array of {text}', () => {
  assert.equal(transcriptTextFromJson({ meta: {}, items: [{ text: 'deep' }] }), 'deep');
});

test('transcriptTextFromJson caps length', () => {
  const big = [{ text: 'z'.repeat(100) }];
  assert.equal(transcriptTextFromJson(big, 10).length, 10);
});

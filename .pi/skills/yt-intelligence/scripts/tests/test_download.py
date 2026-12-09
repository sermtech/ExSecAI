"""Tests for the `download` command (yt-intelligence).

Covers the PURE, network-free pieces:
  - media_source._video_format(max_height) : exact -f selector string
  - transcriptai.sanitize_slug             : charset + collapsing rules
  - transcriptai.build_download_filename    : final served filename shape

Plus the download_cmd routing decisions, driven through the real CLI parser
with every network call stubbed out:
  - every resolution (360 included) takes the self-hosting mux path
  - --instant-link prints the CDN link and writes nothing
  - --instant-link with --audio is rejected

Run:
  uv --directory "C:\\Users\\user\\.pi\\agent\\skills\\yt-intelligence" \\
     run python -X utf8 -m pytest scripts/tests/test_download.py -q
"""
import os
import re
import sys

import pytest

SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import media_source
import transcriptai


# -- _video_format --------------------------------------------------------

def test_video_format_480():
    assert media_source._video_format(480) == "bv*[height<=480]+ba/b[height<=480]/b"


def test_video_format_720():
    assert media_source._video_format(720) == "bv*[height<=720]+ba/b[height<=720]/b"


def test_video_format_1080():
    assert media_source._video_format(1080) == "bv*[height<=1080]+ba/b[height<=1080]/b"


# -- sanitize_slug --------------------------------------------------------

SAFE_CHARS = re.compile(r'^[A-Za-z0-9._-]+$')


def test_sanitize_slug_only_safe_chars():
    out = transcriptai.sanitize_slug("Hello World! (2026) - Channel & Co.")
    assert SAFE_CHARS.match(out), out


def test_sanitize_slug_collapses_underscores():
    out = transcriptai.sanitize_slug("a   b???c")
    assert "__" not in out
    assert out == "a_b_c"


def test_sanitize_slug_trims_and_caps_length():
    out = transcriptai.sanitize_slug("___" + ("x" * 200) + "___")
    assert len(out) <= 60
    assert not out.startswith("_")
    assert not out.endswith("_")


def test_sanitize_slug_empty_falls_back():
    assert transcriptai.sanitize_slug("***") == "video"
    assert transcriptai.sanitize_slug("") == "video"


# -- build_download_filename ---------------------------------------------

FILENAME_RE = re.compile(r'^[A-Za-z0-9._-]+\.mp4$')


def test_build_filename_matches_dashboard_regex():
    name = transcriptai.build_download_filename("My Great Video", "Some Uploader")
    assert FILENAME_RE.match(name), name


def test_build_filename_has_8_hex_token():
    name = transcriptai.build_download_filename("Title", "Uploader")
    stem = name[:-len(".mp4")]
    token = stem.rsplit("-", 1)[-1]
    assert re.fullmatch(r'[0-9a-f]{8}', token), token


def test_build_filename_survives_hostile_title():
    name = transcriptai.build_download_filename("../../etc/passwd <script>", "a/b\\c")
    assert FILENAME_RE.match(name), name
    assert "/" not in name and "\\" not in name


AUDIO_FILENAME_RE = re.compile(r'^[A-Za-z0-9._-]+\.mp3$')


def test_build_filename_audio_ext():
    name = transcriptai.build_download_filename("My Song", "Some Uploader", ext="mp3")
    assert AUDIO_FILENAME_RE.match(name), name
    token = name[:-len(".mp3")].rsplit("-", 1)[-1]
    assert re.fullmatch(r'[0-9a-f]{8}', token), token


# -- download_cmd routing (CLI-level, every network call stubbed) ---------

TEST_URL = "https://youtu.be/abcdefghijk"
FAKE_CDN_URL = "https://rr1---sn-fake.googlevideo.com/videoplayback?itag=18"


def _stub_network(monkeypatch, calls):
    """Replace every network/binary dependency of download_cmd.

    Appends a ('meta'|'mux'|'direct', payload) tuple per call to `calls`, so a
    test can assert BOTH which path ran and that the others did not.
    """
    def fake_fetch_metadata(url):
        calls.append(('meta', url))
        return {'title': 'My Video', 'uploader': 'Chan', 'source_id': 'vid1'}

    def fake_download_media(url, output_path_base, **kwargs):
        calls.append(('mux', kwargs))
        ext = '.mp3' if kwargs.get('media_type') == 'audio' else '.mp4'
        path = output_path_base + ext
        with open(path, 'wb') as handle:
            handle.write(b'x' * 1024)
        return path

    def fake_get_direct_url(url, cookies_from_browser=None):
        calls.append(('direct', url))
        return FAKE_CDN_URL

    monkeypatch.setattr(transcriptai, 'fetch_metadata', fake_fetch_metadata)
    monkeypatch.setattr(transcriptai, 'download_media', fake_download_media)
    monkeypatch.setattr(transcriptai, 'get_direct_url', fake_get_direct_url)
    monkeypatch.setattr(transcriptai.shutil, 'which', lambda name: '/fake/bin/' + name)
    monkeypatch.setenv('PUBLIC_BASE_URL', 'http://example.test:3001')


def _run_cli(monkeypatch, argv):
    monkeypatch.setattr(sys, 'argv', ['transcriptai'] + argv)
    transcriptai.main()


def test_download_360_takes_mux_path_and_writes_file(monkeypatch, tmp_path, capsys):
    calls = []
    _stub_network(monkeypatch, calls)

    _run_cli(monkeypatch, ['download', TEST_URL, '--resolution', '360',
                           '--output-dir', str(tmp_path)])

    kinds = [kind for kind, _ in calls]
    assert 'direct' not in kinds, calls
    mux = [payload for kind, payload in calls if kind == 'mux']
    assert len(mux) == 1, calls
    assert mux[0]['media_type'] == 'video'
    assert mux[0]['max_height'] == 360

    written = sorted(p.name for p in tmp_path.iterdir() if p.suffix == '.mp4')
    assert len(written) == 1, written

    out = capsys.readouterr().out
    assert '/dl/' + written[0] in out
    assert 'instant direct link' not in out


def test_instant_link_prints_cdn_link_and_writes_nothing(monkeypatch, tmp_path, capsys):
    calls = []
    _stub_network(monkeypatch, calls)

    _run_cli(monkeypatch, ['download', TEST_URL, '--instant-link',
                           '--output-dir', str(tmp_path)])

    kinds = [kind for kind, _ in calls]
    assert 'mux' not in kinds, calls
    assert ('direct', TEST_URL) in calls, calls
    assert list(tmp_path.iterdir()) == []

    out = capsys.readouterr().out
    assert 'instant direct link' in out
    assert FAKE_CDN_URL in out


def test_instant_link_with_audio_exits_nonzero(monkeypatch, tmp_path, capsys):
    calls = []
    _stub_network(monkeypatch, calls)

    with pytest.raises(SystemExit) as excinfo:
        _run_cli(monkeypatch, ['download', TEST_URL, '--instant-link', '--audio',
                               '--output-dir', str(tmp_path)])

    assert excinfo.value.code != 0
    assert calls == [], calls
    assert list(tmp_path.iterdir()) == []
    err = capsys.readouterr().err
    assert '--instant-link' in err
    assert '--audio' in err


# -- download_media audio format selection (subprocess stubbed) -----------

def _capture_audio_cmd(monkeypatch, tmp_path, url):
    seen = {}
    monkeypatch.setattr(media_source, 'require_current_ytdlp', lambda: 'yt-dlp')

    class _Done:
        returncode = 0
        stderr = ''

    def fake_run(cmd, **kwargs):
        seen['cmd'] = cmd
        open(str(tmp_path / 'a.mp3'), 'wb').close()
        return _Done()

    monkeypatch.setattr(media_source.subprocess, 'run', fake_run)
    media_source.download_media(url, str(tmp_path / 'a'), media_type='audio')
    return seen['cmd']


def test_youtube_audio_requests_m3u8_audio_formats(monkeypatch, tmp_path):
    # The direct https audio (itag 140) was refused with 403 on 2026-10-09 while the
    # m3u8 audio-only streams (233/234) still downloaded. Some videos offer NO
    # audio-only stream, only the muxed 360p format 18 (2 of 18 tested on
    # 2026-10-10), so 18 is the last choice. 140 is never requested.
    cmd = _capture_audio_cmd(monkeypatch, tmp_path, 'https://www.youtube.com/watch?v=7gBYH5Y9hsc')
    assert cmd[cmd.index('-f') + 1] == 'ba[format_id^=233][format_note*=original]/ba[format_id^=234][format_note*=original]/233/234/18'


def test_generic_audio_keeps_default_format(monkeypatch, tmp_path):
    cmd = _capture_audio_cmd(monkeypatch, tmp_path, 'https://x.com/someone/status/123')
    assert '-f' not in cmd


# -- native audio mode (no transcode) -------------------------------------

YT_URL = 'https://www.youtube.com/watch?v=_TEqgU4LpnA'


def _capture_native_cmd(monkeypatch, tmp_path, url, ext='webm'):
    seen = {}
    monkeypatch.setattr(media_source, 'require_current_ytdlp', lambda: 'yt-dlp')

    class _Done:
        returncode = 0
        stderr = ''

    def fake_run(cmd, **kwargs):
        seen['cmd'] = cmd
        open(str(tmp_path / ('a.' + ext)), 'wb').close()
        return _Done()

    monkeypatch.setattr(media_source.subprocess, 'run', fake_run)
    path = media_source.download_media(url, str(tmp_path / 'a'), media_type='audio', native=True)
    return seen['cmd'], path


def test_native_audio_has_no_transcode_flags(monkeypatch, tmp_path):
    cmd, path = _capture_native_cmd(monkeypatch, tmp_path, YT_URL)
    assert '-x' not in cmd
    assert '--audio-format' not in cmd
    assert '--audio-quality' not in cmd
    assert cmd[cmd.index('-f') + 1] == 'ba[acodec=opus][format_note*=original]/ba[acodec=opus]/ba'
    assert path.endswith('a.webm')


def test_native_audio_returns_m4a_when_that_is_delivered(monkeypatch, tmp_path):
    _, path = _capture_native_cmd(monkeypatch, tmp_path, YT_URL, ext='m4a')
    assert path.endswith('a.m4a')


def test_default_audio_argv_unchanged(monkeypatch, tmp_path):
    cmd = _capture_audio_cmd(monkeypatch, tmp_path, YT_URL)
    assert cmd[cmd.index('--audio-format') + 1] == 'mp3'
    assert '-x' in cmd and '--audio-quality' in cmd
    assert cmd[cmd.index('-f') + 1] == 'ba[format_id^=233][format_note*=original]/ba[format_id^=234][format_note*=original]/233/234/18'


def test_native_audio_refusal_raises(monkeypatch, tmp_path):
    monkeypatch.setattr(media_source, 'require_current_ytdlp', lambda: 'yt-dlp')

    class _Refused:
        returncode = 1
        stderr = 'ERROR: unable to download video data: HTTP Error 403: Forbidden'

    monkeypatch.setattr(media_source.subprocess, 'run', lambda cmd, **kw: _Refused())
    with pytest.raises(RuntimeError, match='403'):
        media_source.download_media(YT_URL, str(tmp_path / 'a'), media_type='audio', native=True)


def test_cli_native_audio_passes_native_and_prints_probe(monkeypatch, tmp_path, capsys):
    calls = []
    _stub_network(monkeypatch, calls)

    def fake_download_media(url, output_path_base, **kwargs):
        calls.append(('mux', kwargs))
        path = output_path_base + '.webm'
        with open(path, 'wb') as handle:
            handle.write(b'x' * 1024)
        return path

    monkeypatch.setattr(transcriptai, 'download_media', fake_download_media)
    monkeypatch.setattr(transcriptai, 'describe_audio', lambda path: 'opus, 135 kbps, 48000 Hz')

    _run_cli(monkeypatch, ['download', TEST_URL, '--audio', '--native',
                           '--output-dir', str(tmp_path)])

    mux = [payload for kind, payload in calls if kind == 'mux']
    assert len(mux) == 1 and mux[0]['native'] is True
    written = [p.name for p in tmp_path.iterdir() if p.suffix == '.webm']
    assert len(written) == 1, written
    out = capsys.readouterr().out
    assert 'native audio' in out
    assert 'opus, 135 kbps, 48000 Hz' in out
    assert '/dl/' + written[0] in out


def test_cli_default_audio_does_not_pass_native(monkeypatch, tmp_path):
    calls = []
    _stub_network(monkeypatch, calls)
    _run_cli(monkeypatch, ['download', TEST_URL, '--audio', '--output-dir', str(tmp_path)])
    mux = [payload for kind, payload in calls if kind == 'mux']
    assert not mux[0].get('native')


def test_native_without_audio_exits_nonzero(monkeypatch, tmp_path, capsys):
    calls = []
    _stub_network(monkeypatch, calls)
    with pytest.raises(SystemExit) as excinfo:
        _run_cli(monkeypatch, ['download', TEST_URL, '--native', '--output-dir', str(tmp_path)])
    assert excinfo.value.code != 0
    assert calls == [], calls
    assert '--native' in capsys.readouterr().err

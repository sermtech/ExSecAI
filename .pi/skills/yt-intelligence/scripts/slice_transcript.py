#!/usr/bin/env python3
"""Slice a timestamped transcript between two times.

Transcripts written by this skill prefix every line with a bracketed
timestamp, and the format CHANGES at the one hour mark: `[38:59]` before it,
`[1:04:52]` after. Hand-written greps routinely miss one of the two forms and
silently return nothing, so this does the parsing once, correctly.

Usage:
    python -X utf8 slice_transcript.py INPUT --from 38:59 --to 1:04:52 \
        [--output OUT.md] [--header "# Title"]

Writes to stdout when --output is omitted. Reports the real first and last
timestamps it kept on stderr, so a wrong boundary is visible immediately
rather than showing up as a truncated translation later.
"""
import argparse
import io
import re
import sys

TIMESTAMP_RE = re.compile(r"^\[(\d{1,2}(?::\d{1,2}){1,2})\]")


def parse_time(text):
    """'38:59' or '1:04:52' -> seconds. Raises ValueError on anything else."""
    parts = text.strip().split(":")
    if not 2 <= len(parts) <= 3:
        raise ValueError(f"expected MM:SS or H:MM:SS, got {text!r}")
    if not all(p.isdigit() for p in parts):
        raise ValueError(f"non-numeric component in {text!r}")
    nums = [int(p) for p in parts]
    if len(nums) == 2:
        return nums[0] * 60 + nums[1]
    return nums[0] * 3600 + nums[1] * 60 + nums[2]


def line_seconds(line):
    """Seconds for a transcript line, or None if it carries no timestamp."""
    match = TIMESTAMP_RE.match(line)
    if not match:
        return None
    try:
        return parse_time(match.group(1))
    except ValueError:
        return None


def slice_lines(lines, start_sec, end_sec):
    """Keep timestamped lines in [start_sec, end_sec], inclusive at both ends.

    Untimestamped lines (headers, blank lines, '---') are dropped: a slice is
    a span of speech, and the caller supplies its own header.
    """
    kept = []
    for line in lines:
        sec = line_seconds(line)
        if sec is not None and start_sec <= sec <= end_sec:
            kept.append(line)
    return kept


def main():
    parser = argparse.ArgumentParser(description="Slice a timestamped transcript by time range.")
    parser.add_argument("input", help="Transcript file (.md or .txt) with [MM:SS] or [H:MM:SS] lines")
    parser.add_argument("--from", dest="start", required=True, help="Start timestamp, e.g. 38:59")
    parser.add_argument("--to", dest="end", required=True, help="End timestamp, e.g. 1:04:52")
    parser.add_argument("--output", default=None, help="Output file (default: stdout)")
    parser.add_argument("--header", default=None, help="Optional header line written above the slice")
    args = parser.parse_args()

    try:
        start_sec = parse_time(args.start)
        end_sec = parse_time(args.end)
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)

    if end_sec < start_sec:
        print(f"ERROR: --to ({args.end}) is before --from ({args.start})", file=sys.stderr)
        sys.exit(1)

    with io.open(args.input, "r", encoding="utf-8") as f:
        lines = f.read().splitlines()

    kept = slice_lines(lines, start_sec, end_sec)
    if not kept:
        print(f"ERROR: no timestamped lines between {args.start} and {args.end} in {args.input}",
              file=sys.stderr)
        sys.exit(1)

    body = "\n".join(kept)
    if args.header:
        body = args.header + "\n\n" + body

    if args.output:
        with io.open(args.output, "w", encoding="utf-8") as f:
            f.write(body + "\n")
        target = args.output
    else:
        sys.stdout.write(body + "\n")
        target = "stdout"

    first = TIMESTAMP_RE.match(kept[0]).group(1)
    last = TIMESTAMP_RE.match(kept[-1]).group(1)
    print(f"{len(kept)} lines, [{first}] to [{last}] -> {target}", file=sys.stderr)


if __name__ == "__main__":
    main()

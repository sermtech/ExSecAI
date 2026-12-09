"""Attribute generated JS bytes to source modules using a Vite/Rollup sourcemap.

Throwaway measurement script (see docs/plans first-load investigation 2026-07-28).
Usage: python -X utf8 attribute.py <chunk.js.map>
"""
import json
import sys
import os
from collections import Counter

B64 = {c: i for i, c in enumerate(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")}


def decode_vlq(seg):
    out, shift, val = [], 0, 0
    for ch in seg:
        d = B64[ch]
        cont = d & 32
        d &= 31
        val += d << shift
        if cont:
            shift += 5
        else:
            neg = val & 1
            val >>= 1
            out.append(-val if neg else val)
            val, shift = 0, 0
    return out


def main(mappath):
    m = json.load(open(mappath, encoding='utf-8'))
    sources = m['sources']
    gen = open(mappath[:-4], encoding='utf-8').read()
    # byte offset of the start of each generated line
    line_starts = [0]
    for line in gen.split('\n'):
        line_starts.append(line_starts[-1] + len(line.encode('utf-8')) + 1)

    # collect (abs_offset, source_index) for every mapping, in order
    marks = []
    src_i = 0
    for gline, linemap in enumerate(m['mappings'].split(';')):
        gcol = 0
        if not linemap:
            continue
        for seg in linemap.split(','):
            if not seg:
                continue
            f = decode_vlq(seg)
            gcol += f[0]
            if len(f) >= 4:
                src_i += f[1]
                marks.append((line_starts[gline] + gcol, src_i))
            else:
                marks.append((line_starts[gline] + gcol, None))

    total_bytes = len(gen.encode('utf-8'))
    per_source = Counter()
    unattributed = 0
    for i, (off, si) in enumerate(marks):
        end = marks[i + 1][0] if i + 1 < len(marks) else total_bytes
        span = max(0, end - off)
        if si is None:
            unattributed += span
        else:
            per_source[sources[si]] += span
    if marks:
        unattributed += marks[0][0]

    print(f"file: {os.path.basename(mappath[:-4])}  total {total_bytes/1024:.0f} KB")
    print(f"unattributed (rollup glue / no mapping): {unattributed/1024:.1f} KB")
    print()

    # group by package / app area
    def bucket(s):
        s = s.replace('\\', '/')
        if 'node_modules/' in s:
            rest = s.split('node_modules/')[-1].split('/')
            return 'npm:' + ('/'.join(rest[:2]) if rest[0].startswith('@') else rest[0])
        if '/src/' in s:
            p = s.split('/src/')[-1]
            return 'app:' + p
        return s

    groups = Counter()
    for s, b in per_source.items():
        groups[bucket(s)] += b

    print("=== TOP 40 BUCKETS ===")
    for name, b in groups.most_common(40):
        print(f"{b/1024:9.1f} KB  {100*b/total_bytes:5.1f}%  {name}")

    print()
    print("=== TOP 30 INDIVIDUAL SOURCE FILES ===")
    for s, b in per_source.most_common(30):
        print(f"{b/1024:9.1f} KB  {s}")

    print()
    print("=== APP (src/) ROLLUP BY TOP-LEVEL DIR ===")
    app = Counter()
    for s, b in per_source.items():
        s2 = s.replace('\\', '/')
        if '/src/' in s2:
            app[s2.split('/src/')[-1].split('/')[0]] += b
        elif 'node_modules' in s2:
            app['(node_modules)'] += b
        else:
            app['(other)'] += b
    for k, b in app.most_common():
        print(f"{b/1024:9.1f} KB  {k}")


if __name__ == '__main__':
    main(sys.argv[1])

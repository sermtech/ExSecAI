import sys, json, collections
sys.path.insert(0, 'test/manual/_perf')
import attribute as A

MAP = sys.argv[1]
m = json.load(open(MAP, encoding='utf-8'))
gen = open(MAP[:-4], encoding='utf-8').read()
ls = [0]
for line in gen.split('\n'):
    ls.append(ls[-1] + len(line.encode('utf-8')) + 1)
marks = []
si = 0
for gl, lm in enumerate(m['mappings'].split(';')):
    gc = 0
    if not lm:
        continue
    for seg in lm.split(','):
        if not seg:
            continue
        f = A.decode_vlq(seg)
        gc += f[0]
        if len(f) >= 4:
            si += f[1]
            marks.append((ls[gl] + gc, si))
        else:
            marks.append((ls[gl] + gc, None))
tb = len(gen.encode('utf-8'))
per = collections.Counter()
for i, (o, s) in enumerate(marks):
    e = marks[i + 1][0] if i + 1 < len(marks) else tb
    if s is not None:
        per[m['sources'][s]] += max(0, e - o)

MD_PREFIX = ('micromark', 'mdast', 'hast', 'remark', 'rehype', 'unist', 'character-entities')
MD_EXACT = {'vfile', 'vfile-message', 'property-information', 'space-separated-tokens',
            'comma-separated-tokens', 'html-void-elements', 'decode-named-character-reference',
            'zwitch', 'longest-streak', 'markdown-table', 'ccount', 'trim-lines',
            'stringify-entities', 'devlop', 'bail', 'extend', 'is-plain-obj', 'trough',
            'unified', 'style-to-object', 'inline-style-parser', 'react-markdown',
            'web-namespaces', 'html-url-attributes', 'estree-util-is-identifier-name'}
fam = collections.Counter()
for s, b in per.items():
    s = s.replace('\\', '/')
    if 'node_modules/' not in s:
        fam['APP src/'] += b
        continue
    n = s.split('node_modules/')[-1].split('/')[0]
    if n.startswith(MD_PREFIX) or n in MD_EXACT:
        fam['MARKDOWN (react-markdown/remark/micromark)'] += b
    elif n in ('onnxruntime-web', '@ricky0123'):
        fam['ONNX runtime + VAD'] += b
    elif n == 'pdfjs-dist':
        fam['pdfjs-dist'] += b
    elif n == '@xterm':
        fam['@xterm terminal'] += b
    else:
        fam['npm: ' + n] += b
for k, v in fam.most_common(30):
    print(f'{v/1024:9.1f} KB {100*v/tb:5.1f}%  {k}')
print(f'{tb/1024:9.1f} KB TOTAL')

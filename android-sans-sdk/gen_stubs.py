"""Génère un stub .so (C + version script) à partir d'un fichier *.map.txt de bionic, pour arm64."""
import re, sys
src, out_c, out_map = sys.argv[1:4]
ARCHES = {'arm', 'arm64', 'x86', 'x86_64', 'riscv64'}
blocks = []  # (name, [(sym, is_var)], parent)
cur = None
for raw in open(src):
    line = raw.rstrip('\n')
    code, _, tag = line.partition('#')
    tags = tag.split()
    code = code.strip()
    if not code:
        continue
    m = re.match(r'^([A-Za-z0-9_]+)\s*\{$', code)
    if m:
        cur = [m.group(1), [], None]
        continue
    m = re.match(r'^\}\s*([A-Za-z0-9_]*)\s*;$', code)
    if m:
        cur[2] = m.group(1) or None
        blocks.append(cur)
        cur = None
        continue
    if code in ('global:', 'local:') or code == '*;':
        continue
    m = re.match(r'^([A-Za-z0-9_$.]+);$', code)
    if not m or cur is None:
        continue
    arch = ARCHES & set(tags)
    if arch and 'arm64' not in arch:
        continue
    if any(t in ('platform-only', 'apex', 'systemapi') for t in tags) and 'llndk' not in tags:
        # API non publique : inutile pour une appli
        continue
    intro = [t for t in tags if t.startswith('introduced')]
    if any(t.split('=')[1] in ('future',) for t in intro if '=' in t):
        continue
    cur[1].append((m.group(1), 'var' in tags))
seen = set()
with open(out_c, 'w') as c, open(out_map, 'w') as v:
    for name, syms, parent in blocks:
        v.write(name + ' {\n  global:\n')
        for s, is_var in syms:
            if s in seen:
                continue
            seen.add(s)
            v.write(f'    {s};\n')
            c.write(f'int {s} = 0;\n' if is_var else f'void {s}(void) {{}}\n')
        if blocks and name == blocks[0][0]:
            v.write('  local:\n    *;\n')
        v.write('}' + (f' {parent}' if parent else '') + ';\n')
print(len(seen), 'symboles')

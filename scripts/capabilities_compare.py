"""Integration of Briefs 130-139: compare two capabilities_regression.mts outputs (main first, this branch second).
Every value main has must be identical on this branch; keys only this branch has are listed (the new capabilities'
own outputs). Exit 1 on any difference.  Usage: python3 capabilities_compare.py main.json branch.json"""
import json, sys

a, b = (json.load(open(p)) for p in sys.argv[1:3])
diffs, added = [], set()

def walk(x, y, path):
    if isinstance(x, dict) and isinstance(y, dict):
        for k in y.keys() - x.keys():
            added.add(f"{path.split('/')[0]}: {path.split('/', 1)[1] if '/' in path else ''}/{k}".replace('[', '').replace(']', ''))
        for k in x:
            if k not in y: diffs.append(f"{path}/{k}: missing on branch")
            else: walk(x[k], y[k], f"{path}/{k}")
    elif isinstance(x, list) and isinstance(y, list):
        if len(x) != len(y): diffs.append(f"{path}: list length {len(x)} vs {len(y)}"); return
        for i, (p, q) in enumerate(zip(x, y)): walk(p, q, f"{path}[{i}]")
    elif x != y: diffs.append(f"{path}: {str(x)[:80]} vs {str(y)[:80]}")

walk(a, b, '')
import re
print('values compared; differences:', len(diffs))
for d in diffs[:60]: print('  DIFF', d)
print('keys only on the branch (deduplicated by shape):')
for k in sorted({re.sub(r'\d+', 'n', k) for k in added}): print('  +', k)
sys.exit(1 if diffs else 0)

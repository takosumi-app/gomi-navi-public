# public/ の index.html・css・js を1ファイルにまとめて prototype/index.html を作る
# （テスト（tests/*.test.js）と、Claudeのアーティファクト上での試し用。public を直したら毎回実行する）
#   python3 tools/build_prototype.py
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
pub = root / 'public'
s = (pub / 'index.html').read_text()
s = re.sub(r'<link rel="stylesheet" href="/css/([\w.-]+)\?v=\w+">',
           lambda m: '<style>\n' + (pub / 'css' / m.group(1)).read_text() + '</style>', s)
s = re.sub(r'<script src="/js/([\w.-]+)\?v=\w+"></script>',
           lambda m: '<script>\n' + (pub / 'js' / m.group(1)).read_text() + '</script>', s)
(root / 'prototype' / 'index.html').write_text(s)
print('prototype/index.html を作りました')

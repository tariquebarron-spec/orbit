#!/usr/bin/env python3
"""
build-single.py — fold the whole app into one orbit.html that runs from file://

ES modules are blocked on file:// URLs, so the modular build (which GitHub
Pages serves happily) cannot simply be double-clicked. This concatenates every
module into one classic <script>, strips the import/export syntax, and inlines
the CSS and icons. Run it after changing anything:

    python3 build-single.py
"""
import base64, pathlib, re, sys

ROOT = pathlib.Path(__file__).parent

# Dependency order. Function declarations hoist, so only top-level const
# initialisation order actually matters.
ORDER = ['config', 'store', 'llm', 'memory', 'persona', 'tools',
         'character', 'voice', 'brain', 'proactive', 'ui', 'app']

# Namespace objects rebuilt by hand, since `import * as x` has no equivalent
# once everything shares one scope.
NAMESPACES = {
    'db': ['openDB', 'put', 'add', 'get', 'all', 'del', 'clear', 'byIndex', 'recent',
           'getSetting', 'setSetting', 'allSettings', 'todayKey', 'daysBetween',
           'daysAgo', 'exportAll', 'importAll', 'usage'],
    'llm': ['getConfig', 'invalidate', 'setProvider', 'setKey', 'getKey', 'setModels',
            'setProxy', 'getProxy', 'NoKeyError', 'callLLM', 'streamLLM', 'listModels',
            'testConnection'],
    'proactive': ['checkRituals', 'housekeeping', 'askNotificationPermission', 'notify',
                  'scheduleLocalReminders', 'pendingCards'],
    'ui': ['$', '$$', 'toast', 'formModal', 'confirmModal', 'addBubble', 'scrollTranscript',
           'renderTranscript', 'renderToday', 'renderPeople', 'renderPipeline',
           'personDetail', 'renderJournal', 'renderDials', 'renderFormPicker',
           'renderLatency', 'renderMemoryStats', 'renderMemoryBrowser', 'renderUsage',
           'showView', 'esc', 'CADENCE_LABELS', 'CADENCE', 'PIPELINE_STAGES', 'dashboard'],
}

IMPORT_RE = re.compile(r'^\s*import\s[\s\S]*?from\s+[\'"][^\'"]+[\'"];\s*$', re.M)
BARE_EXPORT_RE = re.compile(r'^\s*export\s*\{[^}]*\}\s*;\s*$', re.M)


def strip_module(src: str) -> str:
    src = IMPORT_RE.sub('', src)
    src = BARE_EXPORT_RE.sub('', src)          # drop `export { a, b };` re-export lines
    src = re.sub(r'^\s*export\s+default\s+', '', src, flags=re.M)
    src = re.sub(r'^(\s*)export\s+', r'\1', src, flags=re.M)
    return src.strip()


def main() -> int:
    parts = []
    for name in ORDER:
        path = ROOT / 'js' / f'{name}.js'
        if not path.exists():
            print(f'missing {path}', file=sys.stderr)
            return 1
        parts.append(f'\n/* ===== {name}.js ===== */\n' + strip_module(path.read_text()))
        # Emit namespace objects right after the module that provides them.
        if name == 'store':
            parts.append(ns('db'))
        elif name == 'llm':
            parts.append(ns('llm'))
        elif name == 'proactive':
            parts.append(ns('proactive'))
        elif name == 'ui':
            parts.append(ns('ui'))

    css = (ROOT / 'css' / 'app.css').read_text()
    html = (ROOT / 'index.html').read_text()

    # Inline the stylesheet.
    html = html.replace('<link rel="stylesheet" href="./css/app.css">',
                        '<style>\n' + css + '\n</style>')
    # Inline the icons as data URLs so the single file is genuinely standalone.
    for icon in ['icon-192', 'icon-512', 'maskable-512', 'apple-touch-icon', 'favicon-64']:
        p = ROOT / 'icons' / f'{icon}.png'
        if p.exists():
            uri = 'data:image/png;base64,' + base64.b64encode(p.read_bytes()).decode()
            html = html.replace(f'./icons/{icon}.png', uri)
    # The manifest and service worker are meaningless from file://.
    html = html.replace('<link rel="manifest" href="./manifest.webmanifest">', '')
    html = html.replace('<script type="module" src="./js/app.js"></script>',
                        '<script>\n' + '\n'.join(parts) + '\n</script>')

    out = ROOT / 'orbit.html'
    out.write_text(html)
    print(f'wrote {out} ({out.stat().st_size/1024:.0f}KB)')
    return 0


def ns(key: str) -> str:
    names = NAMESPACES[key]
    body = ', '.join(names)
    return f'\nconst {key} = {{ {body} }};\n'


if __name__ == '__main__':
    raise SystemExit(main())

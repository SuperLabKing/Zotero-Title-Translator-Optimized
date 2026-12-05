"""Install/restore a same-ID XPI only while the Windows Zotero profile is closed."""
from pathlib import Path
from datetime import datetime
import argparse, ctypes, hashlib, json, os, shutil, zipfile

ROOT = Path(__file__).resolve().parents[1]
ID = 'zotero-title-translator@zhouyi654.github.io'
parser = argparse.ArgumentParser()
parser.add_argument('--profile', required=True)
parser.add_argument('--xpi', default=str(ROOT / 'dist/zotero-title-translator-0.3.12.1.xpi'))
parser.add_argument('--check', action='store_true')
parser.add_argument('--daily-limit', type=int, choices=range(1, 1001), metavar='1..1000')
args = parser.parse_args()
profile = Path(args.profile).resolve()
if os.name != 'nt': raise SystemExit('This installer is for Windows only')
if not (profile / 'prefs.js').is_file() or not (profile / 'extensions').is_dir():
    raise SystemExit('Not an existing Zotero profile; nothing changed')
xpi = Path(args.xpi).resolve()
with zipfile.ZipFile(xpi) as archive:
    if archive.testzip() is not None: raise SystemExit('XPI integrity check failed')
    manifest = json.loads(archive.read('manifest.json'))
    if manifest['applications']['zotero']['id'] != ID: raise SystemExit('Unexpected add-on ID')
kernel = ctypes.WinDLL('kernel32', use_last_error=True)
kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
kernel.CreateFileW.restype = ctypes.c_void_p
kernel.CloseHandle.argtypes = [ctypes.c_void_p]
handle = kernel.CreateFileW(str(profile / 'parent.lock'), 0x80000000 | 0x40000000, 0, None, 4, 0x80, None)
if handle == ctypes.c_void_p(-1).value:
    raise SystemExit('Zotero profile is in use (or inaccessible). Close Zotero first; nothing changed.')
try:
    if args.check:
        print('Profile is closed; background installation is available. No plugin changes made.')
    else:
        target = profile / 'extensions' / (ID + '.xpi')
        if not target.is_file(): raise SystemExit('Expected original plugin not installed; refusing to add another plugin')
        backup = ROOT.parent / 'backups' / datetime.now().strftime('%Y%m%d-%H%M%S')
        backup.mkdir(parents=True, exist_ok=False)
        (backup / '.gitignore').write_text('*\n', encoding='utf-8')
        for name in ['prefs.js', 'extensions.json']:
            if (profile / name).exists(): shutil.copy2(profile / name, backup / (name + '.private'))
        shutil.copy2(target, backup / target.name)
        temporary = target.with_suffix('.xpi.installing')
        shutil.copy2(xpi, temporary)
        os.replace(temporary, target)
        if args.daily_limit is not None:
            import re
            prefs = profile / 'prefs.js'
            text = prefs.read_text(encoding='utf-8')
            pattern = r'^user_pref\("extensions\.zotero\.titleTranslator\.rssDailyLimit",[^\r\n]*\);\r?$'
            line = f'user_pref("extensions.zotero.titleTranslator.rssDailyLimit", {args.daily_limit});'
            text, count = re.subn(pattern, line, text, flags=re.MULTILINE)
            if not count: text += '\n' + line + '\n'
            prefs.write_text(text, encoding='utf-8')
        print(json.dumps({'version': manifest['version'], 'installed': str(target), 'backup': str(backup), 'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}, ensure_ascii=False))
finally:
    kernel.CloseHandle(handle)

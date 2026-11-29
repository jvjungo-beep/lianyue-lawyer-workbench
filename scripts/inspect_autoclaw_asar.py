import json
import struct
from pathlib import Path

asar_path = Path('/Applications/AutoClaw.app/Contents/Resources/app.asar')
with asar_path.open('rb') as handle:
    first = struct.unpack('<I', handle.read(4))[0]
    header_string_size = struct.unpack('<I', handle.read(4))[0]
    header_size = struct.unpack('<I', handle.read(4))[0]
    header_length = struct.unpack('<I', handle.read(4))[0]
    header = json.loads(handle.read(header_length).decode('utf-8'))

records = []
all_files = []
def walk(files, prefix=''):
    for name, meta in files.items():
        current = f'{prefix}/{name}' if prefix else name
        if 'files' in meta:
            yield from walk(meta['files'], current)
        else:
            yield current, meta

extract_dir = Path('.tmp/autoclaw-out')
with asar_path.open('rb') as handle:
    for name, meta in walk(header.get('files', {})):
        all_files.append(name)
        if any(key in name.lower() for key in ('preview', 'editor', 'office', 'docx', 'zwork', 'pdf')):
            records.append({'path': name, 'size': meta.get('size'), 'offset': meta.get('offset')})
        if name == 'out/renderer/index.html' or (name.startswith('out/') and name.endswith('.js')):
            target = extract_dir / name
            target.parent.mkdir(parents=True, exist_ok=True)
            handle.seek(16 + header_length + int(meta['offset']))
            target.write_bytes(handle.read(int(meta['size'])))

print(json.dumps({'first': first, 'headerStringSize': header_string_size, 'headerSize': header_size, 'headerLength': header_length, 'fileCount': len(all_files), 'sample': all_files[:80], 'matches': records[:500]}, ensure_ascii=False, indent=2))

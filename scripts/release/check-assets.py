"""Check old updater feeds against the files GitHub will serve."""
import base64
import hashlib
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path('artifacts')
version = json.loads((root / 'latest.json').read_text())['version']
base = f'https://github.com/rrbe/AMDM/releases/download/v{version}/'


def check(name):
    path = root / name
    assert path.is_file() and path.stat().st_size > 0, name
    return path


def digest(path):
    with path.open('rb') as file:
        return base64.b64encode(hashlib.file_digest(file, 'sha512').digest()).decode()


for arch in ('arm64', 'x64'):
    stem = f'AMDM-{version}-{arch}-mac'
    check(stem + '.dmg')
    for suffix in ('', '-cn'):
        feed = ET.parse(check(f'appcast-{arch}{suffix}.xml'))
        ns = '{http://www.andymatuschak.org/xml-namespaces/sparkle}'
        item = feed.find('./channel/item')
        assert item.findtext(ns + 'version') == version
        assert item.find('enclosure').get('url') == base + stem + '.zip'
        assert item.findtext('description')
        for file in item.iter('enclosure'):
            url = file.get('url')
            assert url.startswith(base) and file.get(ns + 'edSignature')
            assert check(url[len(base):]).stat().st_size == int(file.get('length'))

exe = f'AMDM.Setup.{version}.exe'
check(exe + '.blockmap')
for feed, name in [('latest.yml', exe), ('latest-linux.yml', f'AMDM-{version}.AppImage')]:
    text = check(feed).read_text()
    path = check(name)
    for field, value in [('version', version), ('url', name), ('sha512', digest(path)), ('size', path.stat().st_size)]:
        assert re.search(r'^[ -]*' + field + ': ' + re.escape(str(value)) + '$', text, re.M), field

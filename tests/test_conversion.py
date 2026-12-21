#!/usr/bin/env python3
"""Run the actual worker in a Node web API sandbox and validate its ZIP/XLSX with the Python standard library."""
from __future__ import annotations
from io import BytesIO
from pathlib import Path
import os
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile
from xlsx_zip_contract import assert_excel_zip32

ROOT = Path(__file__).resolve().parents[1]

def main():
    with tempfile.TemporaryDirectory() as tmp:
        archive_file=Path(tmp)/'out.zip'
        env={**os.environ,'CSV_XLSX_TEST_ZIP':str(archive_file)}
        subprocess.run(['node',str(ROOT/'tests/test_convert_worker.js')],check=True,env=env)
        with ZipFile(archive_file) as archive:
            names=sorted(archive.namelist())
            assert names==['accounts (2).xlsx','accounts.xlsx','empty.xlsx','semicolon.xlsx','streamed.xlsx','utf16.xlsx'],names
            for name in names:
                payload=archive.read(name)
                assert_excel_zip32(payload)
                data=BytesIO(payload)
                with ZipFile(data) as components:
                    assert '[Content_Types].xml' in components.namelist()
                    assert 'xl/worksheets/sheet1.xml' in components.namelist()
                    sheet_data=components.read('xl/worksheets/sheet1.xml')
                    style_data=components.read('xl/styles.xml')
                    ET.fromstring(sheet_data)
                    ET.fromstring(style_data)
                    assert b'<f>' not in sheet_data and b'<f ' not in sheet_data
                    assert b'numFmtId="49"' in style_data
                    if name=='accounts.xlsx':
                        assert b'_x005F_x0041_' in sheet_data, 'Literal OOXML escape text must be protected for Excel'
                ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
                cells = {cell.attrib['r']: cell for cell in ET.fromstring(sheet_data).findall('.//s:c', ns)}
                assert all(cell.attrib.get('t') == 'inlineStr' for cell in cells.values())
                def text(ref):
                    return cells[ref].find('s:is/s:t', ns).text or ''
                expected = {
                    'accounts.xlsx': {'A2':'0000123','B2':'1E20','C2':'12/18/2026','D2':'=SUM(1,2)','E2':'with, comma','F2':'line 1\r\nline 2','G2':'Élève','H2':'_x005F_x0041_'},
                    'accounts (2).xlsx': {'A2':'000009','B2':'999999999999999999999'},
                    'semicolon.xlsx': {'A2':'A;B','B2':'0004'},
                    'utf16.xlsx': {'A2':'Z','B2':'0001'},
                    'streamed.xlsx': {'A2':'000000','A3001':'002999','B3001':'Sample text 2999'},
                    'empty.xlsx': {},
                }
                for ref, value in expected[name].items():
                    assert text(ref) == value, (name, ref, text(ref), value)
                if name == 'empty.xlsx': assert not cells
    print('Generated ZIP/XLSX: ZIP32 local/central metadata, CRCs and XML text fidelity PASS')

if __name__ == '__main__':main()

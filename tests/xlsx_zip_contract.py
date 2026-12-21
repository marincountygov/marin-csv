"""Check the actual XLSX archive bytes, not just the parsed workbook contents."""
from io import BytesIO
from struct import unpack_from
from zipfile import ZipFile


def assert_excel_zip32(payload: bytes) -> None:
    """All inner XLSX parts must have measured sizes and CRCs in ZIP32 local headers."""
    with ZipFile(BytesIO(payload)) as archive:
        assert archive.testzip() is None, 'Entry CRC check failed'
        # No archive comment: the ordinary EOCD must be the last 22 bytes.
        signature, disk, cd_disk, disk_count, count, cd_size, cd_offset, comment = unpack_from(
            '<4s4H2IH', payload, len(payload) - 22)
        assert signature == b'PK\x05\x06' and disk == cd_disk == comment == 0
        assert disk_count == count == len(archive.infolist())
        assert cd_offset + cd_size == len(payload) - 22, 'Unexpected ZIP64 or other end record'
        entries = sorted(archive.infolist(), key=lambda info: info.header_offset)
        for index, info in enumerate(entries):
            offset = info.header_offset
            sig, ver, flags, method, _, _, crc, csize, size, name_len, extra_len = unpack_from(
                '<4s5H3I2H', payload, offset)
            assert sig == b'PK\x03\x04', info.filename
            assert ver <= 20 and info.extract_version <= 20, (info.filename, 'Unexpected ZIP64 version')
            assert not (flags & 0x08 or info.flag_bits & 0x08), (info.filename, 'Data descriptor present')
            assert flags == info.flag_bits and method == info.compress_type, info.filename
            assert (crc, csize, size) == (info.CRC, info.compress_size, info.file_size), (info.filename, 'Local/central metadata mismatch')
            assert extra_len == 0 and not info.extra, (info.filename, 'Unexpected extra fields')
            local_name = payload[offset + 30:offset + 30 + name_len]
            assert local_name.decode('ascii') == info.filename
            next_offset = entries[index + 1].header_offset if index + 1 < len(entries) else cd_offset
            assert offset + 30 + name_len + extra_len + csize == next_offset, (info.filename, 'Unexpected trailing entry data')

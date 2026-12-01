"""Point lookups in a bgzipped, tabix-indexed table (bgzip + tabix -s/-b/-e), in plain Python.

No pysam or htslib needed. Only what the site uses: the rows at one position of one chromosome,
and the header lines at the top of the file. The index's linear part (one file offset per 16 kb
window) says where to start reading; rows are read from there until the position is passed.
"""
import array
import gzip
import os
import struct
import sys
import threading
import zlib

_BGZF_MAGIC = b"\x1f\x8b\x08\x04"
_WINDOW_SHIFT = 14                 # tabix linear index: one entry per 16 kb


def _read_block(f):
    """Next BGZF block of an open file, decompressed; None at the end of the file."""
    head = f.read(12)
    if len(head) < 12:
        return None
    if head[:4] != _BGZF_MAGIC:
        raise ValueError(f"{f.name} is not bgzip-compressed")
    xlen = struct.unpack_from("<H", head, 10)[0]
    extra = f.read(xlen)
    bsize, i = None, 0
    while i + 4 <= len(extra):                     # find the BC subfield: total block size - 1
        slen = struct.unpack_from("<H", extra, i + 2)[0]
        if extra[i:i + 2] == b"BC" and slen == 2:
            bsize = struct.unpack_from("<H", extra, i + 4)[0]
        i += 4 + slen
    if bsize is None:
        raise ValueError(f"{f.name}: BGZF block without a size")
    rest = f.read(bsize + 1 - 12 - xlen)           # compressed data + CRC32 + ISIZE
    return zlib.decompress(rest[:-8], -15)


class _TabixFile:
    """One table and its .tbi index; fetch() returns rows as lists of strings."""

    def __init__(self, path):
        self.path = str(path)
        with gzip.open(self.path + ".tbi", "rb") as f:
            data = f.read()
        if data[:4] != b"TBI\x01":
            raise ValueError(f"{self.path}.tbi is not a tabix index")
        n_ref, fmt, col_seq, col_beg, col_end, meta, skip, l_nm = struct.unpack_from("<8i", data, 4)
        self.col_seq, self.col_beg = col_seq - 1, col_beg - 1      # 0-based columns
        self.zero_based = bool(fmt & 0x10000)
        self.meta = bytes([meta]) if meta else b""
        names = data[36:36 + l_nm].split(b"\x00")[:n_ref]
        off = 36 + l_nm
        self.linear = {}                            # chromosome -> file offset per 16 kb window
        for name in names:
            n_bin = struct.unpack_from("<i", data, off)[0]
            off += 4
            for _ in range(n_bin):                  # the binning index is not needed for points
                n_chunk = struct.unpack_from("<i", data, off + 4)[0]
                off += 8 + 16 * n_chunk
            n_intv = struct.unpack_from("<i", data, off)[0]
            off += 4
            offsets = array.array("Q")
            offsets.frombytes(data[off:off + 8 * n_intv])
            if sys.byteorder == "big":
                offsets.byteswap()                  # the index is little-endian
            off += 8 * n_intv
            self.linear[name.decode()] = offsets
        self.header = self._header()

    def _lines(self, voffset):
        """Lines from a virtual file offset on (bytes, without the newline)."""
        with open(self.path, "rb") as f:
            f.seek(voffset >> 16)
            skip, buf = voffset & 0xFFFF, b""
            while True:
                block = _read_block(f)
                if block is None:
                    break
                if skip:
                    block, skip = block[skip:], 0
                buf += block
                *lines, buf = buf.split(b"\n")
                yield from lines
            if buf:
                yield buf

    def _header(self):
        """The meta lines at the top of the file (e.g. '##source=...', '#chrom pos ...')."""
        out = []
        if not self.meta:
            return out
        for line in self._lines(0):
            if not line.startswith(self.meta):
                break
            out.append(line.decode("utf-8", "replace"))
            if len(out) > 1000:
                break
        return out

    def columns(self):
        """Column names from the last header line, without its leading '#'."""
        return self.header[-1].lstrip("#").split("\t") if self.header else []

    def fetch(self, chrom, pos):
        """Rows at one 1-based position of one chromosome."""
        offsets = self.linear.get(chrom)
        if not offsets or pos < 1:
            return []
        beg = pos - 1                               # 0-based start of the position
        window = beg >> _WINDOW_SHIFT
        if window >= len(offsets):                  # past the last row of this chromosome
            return []
        name, want, hits = chrom.encode(), beg if self.zero_based else pos, []
        for line in self._lines(offsets[window]):
            if not line or (self.meta and line.startswith(self.meta)):
                continue
            fields = line.split(b"\t", max(self.col_seq, self.col_beg) + 1)
            if fields[self.col_seq] != name:
                break
            p = int(fields[self.col_beg])
            if p > want:
                break
            if p == want:
                hits.append(line.decode("utf-8", "replace").split("\t"))
        return hits


_cache, _cache_lock = {}, threading.Lock()


def _open_tabix(path):
    """The table at `path`, its index read once and again whenever either file changes (so a new
    data version is picked up without restarting the server). None when it or its index is missing."""
    path = str(path)
    try:
        stamp = tuple((s.st_mtime_ns, s.st_size) for s in (os.stat(path), os.stat(path + ".tbi")))
    except OSError:
        return None
    with _cache_lock:
        hit = _cache.get(path)
        if hit and hit[0] == stamp:
            return hit[1]
    table = _TabixFile(path)                       # outside the lock: big indexes take a moment
    with _cache_lock:
        _cache[path] = (stamp, table)
    return table

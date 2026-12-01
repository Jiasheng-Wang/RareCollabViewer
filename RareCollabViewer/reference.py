"""Patient-independent reference data, read live from the dependence folder (gnomAD for now).

    <dependence>/gnomad/hg19/genomes.tsv.gz (+ .tbi)    one row per variant, made by gnomad_build.py
    <dependence>/gnomad/hg19/exomes.tsv.gz  (+ .tbi)
    <dependence>/gnomad/hg38/genomes.tsv.gz (+ .tbi)
    <dependence>/gnomad/hg38/exomes.tsv.gz  (+ .tbi)
    <dependence>/gnomad/constraint.tsv                  gnomAD v2.1.1 lof_metrics.by_gene (both builds)
    <dependence>/gnomad/versions.tsv                    which release each file holds, shown on the page

Files are read on request, and what is parsed from them is kept until the file changes, so putting a
new release in place shows up on the site without restarting the server. A missing file makes its
block say "not available" instead of failing.
"""
import csv
import os
import re
import threading
from pathlib import Path

from .config import GENOME_BUILDS
from .tabix import _open_tabix

_BUILD_DIRS = {"GRCh37": "hg19", "GRCh38": "hg38"}
_DATASETS = ["exomes", "genomes"]
# gnomAD's genetic ancestry groups, in the order and wording of the gnomAD v2/v3 browser.
# Each release has its own subset (v2 has no Amish or Middle Eastern; v2 genomes no South Asian).
POPULATIONS = [("afr", "African/African American"), ("amr", "Latino/Admixed American"),
               ("asj", "Ashkenazi Jewish"), ("eas", "East Asian"), ("fin", "European (Finnish)"),
               ("mid", "Middle Eastern"), ("nfe", "European (non-Finnish)"), ("sas", "South Asian"),
               ("ami", "Amish"), ("oth", "Other")]
# Display text for gnomAD's filters, region flags and constraint flags (shown on hover)
FILTERS = {
    "AC0": "Allele count is zero after removing low-confidence genotypes (GQ < 20, DP < 10, or allele "
           "balance < 0.2 for heterozygous calls)",
    "RF": "Failed gnomAD's random-forest variant filter (v2)",
    "AS_VQSR": "Failed gnomAD's allele-specific VQSR filter (v3)",
    "InbreedingCoeff": "Excess heterozygotes: inbreeding coefficient below -0.3, typical of a technical artifact",
}
FLAGS = {
    "lcr": ("Low-complexity region", "In a low-complexity region, where variant calls are less reliable"),
    "segdup": ("Segmental duplication", "In a segmental duplication, where reads may come from a paralogous copy"),
    "nonpar": ("Non-PAR", "On X or Y outside the pseudoautosomal regions, where XY individuals carry one copy"),
}
CONSTRAINT_FLAGS = {
    "no_variants": "No synonymous, missense or pLoF variants observed",
    "no_exp_lof": "No pLoF variants expected, so the pLoF metrics say little",
    "no_exp_mis": "No missense variants expected",
    "no_exp_syn": "No synonymous variants expected",
    "lof_too_many": "More pLoF variants observed than expected",
    "mis_too_many": "More missense variants observed than expected",
    "syn_outlier": "Many more or fewer synonymous variants than expected: the model may not fit this gene",
}
# gnomAD v2.1.1 lof_metrics.by_gene columns -> what the page shows (the names RareCollab reads too)
CONSTRAINT_COLUMNS = {
    "syn": {"obs": "obs_syn", "exp": "exp_syn", "oe": "oe_syn", "oe_lower": "oe_syn_lower",
            "oe_upper": "oe_syn_upper", "z": "syn_z"},
    "mis": {"obs": "obs_mis", "exp": "exp_mis", "oe": "oe_mis", "oe_lower": "oe_mis_lower",
            "oe_upper": "oe_mis_upper", "z": "mis_z"},
    "lof": {"obs": "obs_lof", "exp": "exp_lof", "oe": "oe_lof", "oe_lower": "oe_lof_lower",
            "oe_upper": "oe_lof_upper", "z": "lof_z", "pli": "pLI"},
}
_MISSING = {"", ".", "na", "nan", "none", "null"}
_VARIANT = re.compile(r"^(?:chr)?([0-9]{1,2}|X|Y|M|MT)[_:-]([0-9]{1,9})[_:-]([ACGTN]+)[_:-]([ACGTN*]+)$", re.IGNORECASE)
MAX_ALLELE = 1000                  # longer alleles are not looked up (gnomAD's short-variant files hardly have any)
_GENE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$")

_cache, _cache_lock = {}, threading.Lock()


def _cached(path, parse):
    """parse(path), kept until the file changes; None when the file is missing."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    stamp = (st.st_mtime_ns, st.st_size)
    with _cache_lock:
        hit = _cache.get(str(path))
        if hit and hit[0] == stamp:
            return hit[1]
    value = parse(path)
    with _cache_lock:
        _cache[str(path)] = (stamp, value)
    return value


def _value(v, kind=float):
    if v is None or v.strip().lower() in _MISSING:
        return None
    try:
        return int(float(v)) if kind is int else float(v)
    except ValueError:
        return None


def _read_versions(path):
    with open(path, newline="") as f:
        return {r["file"]: r for r in csv.DictReader(f, delimiter="\t") if r.get("file")}


def _version(gdir, name, table=None):
    """Release label of a file under gnomad/: versions.tsv, else the file's own ##source= line."""
    row = (_cached(gdir / "versions.tsv", _read_versions) or {}).get(name)
    if row and row.get("version"):
        return row["version"], row.get("source") or None
    for line in (table.header if table else []):
        if line.startswith("##source="):
            text = line[len("##source="):]
            return text.split(",")[0].strip(), text
    return None, None


def _build_dir(build):
    canon = GENOME_BUILDS.get(str(build).strip().lower())
    if canon not in _BUILD_DIRS:
        raise ValueError("build: GRCh37 or GRCh38")
    return canon, _BUILD_DIRS[canon]


def _trimmed(ref, alt):
    """Drop shared trailing bases (keeping one), so CTT>CT and CT>C compare equal at one position."""
    while len(ref) > 1 and len(alt) > 1 and ref[-1] == alt[-1]:
        ref, alt = ref[:-1], alt[:-1]
    return ref, alt


def _record(cols, row):
    """One gnomAD row (columns as written by gnomad_build.py) -> what the page shows."""
    r = dict(zip(cols, row))
    num = lambda k: _value(r.get(k))
    cnt = lambda k: _value(r.get(k), int)
    ac, an = cnt("ac"), cnt("an")
    af = num("af")
    if af is None and ac is not None and an:
        af = ac / an
    labels = dict(POPULATIONS)

    def group(suffix):
        g_ac, g_an = cnt(f"ac_{suffix}"), cnt(f"an_{suffix}")
        if g_an is None:
            return None                            # not in this release
        return {"ac": g_ac, "an": g_an, "nhom": cnt(f"nhom_{suffix}"),
                "af": (g_ac / g_an) if g_ac is not None and g_an else None}

    pops = []
    for key, label in POPULATIONS:
        g = group(key)
        if g:
            pops.append({"key": key, "label": label, **g})
    popmax_key = (r.get("popmax") or "").strip()
    popmax = None
    if popmax_key.lower() not in _MISSING:
        popmax = {"key": popmax_key, "label": labels.get(popmax_key, popmax_key), "af": num("af_popmax")}
    filters = (r.get("filter") or "").strip()
    rsid = (r.get("rsid") or "").strip()
    return {
        "variant": "-".join(r.get(k, "") for k in ("chrom", "pos", "ref", "alt")),
        "rsid": None if rsid.lower() in _MISSING else rsid,
        "filters": [] if filters.upper() in ("PASS", ".", "") else
                   [{"key": f, "label": f, "tip": FILTERS.get(f, f"gnomAD filter {f}")} for f in filters.split(";") if f],
        "ac": ac, "an": an, "af": af, "nhom": cnt("nhom"),
        "xx": group("xx"), "xy": group("xy"),
        "populations": pops,
        "popmax": popmax,
        "faf95": num("faf95"), "faf95_popmax": num("faf95_popmax"),
        "flags": [{"key": k, "label": label, "tip": tip} for k, (label, tip) in FLAGS.items()
                  if (r.get(k) or "").strip() in ("1", "true")],
    }


def _gnomad_variant(dependence_dir, build, variant):
    """gnomAD exome and genome rows of one variant (chrom_pos_ref_alt, as in RareCollab's varId)."""
    canon, bdir = _build_dir(build)
    m = _VARIANT.match(str(variant).strip())
    if not m:
        raise ValueError("variant: chrom_pos_ref_alt, e.g. 2_25470569_C_G")
    chrom, pos, ref, alt = m.group(1).upper(), int(m.group(2)), m.group(3).upper(), m.group(4).upper()
    chrom = "MT" if chrom == "M" else chrom
    skipped = f"an allele is longer than {MAX_ALLELE:,} bases" if max(len(ref), len(alt)) > MAX_ALLELE else None
    gdir = Path(dependence_dir) / "gnomad" if dependence_dir else None
    datasets = []
    for data in _DATASETS:
        name = f"{bdir}/{data}.tsv.gz"
        table = _open_tabix(gdir / name) if gdir else None
        version, source = _version(gdir, name, table) if table else (None, None)
        entry = {"data": data, "available": table is not None, "version": version, "source": source,
                 "record": None, "same_position": False}
        if table and not skipped:
            cols = table.columns()
            rows = table.fetch(chrom, pos)
            ri, ai = cols.index("ref"), cols.index("alt")
            hit = next((x for x in rows if x[ri] == ref and x[ai] == alt), None)
            if hit is None:                         # same variant written with longer alleles
                want = _trimmed(ref, alt)
                hit = next((x for x in rows if _trimmed(x[ri], x[ai]) == want), None)
            entry["record"] = _record(cols, hit) if hit else None
            entry["same_position"] = hit is None and bool(rows)   # other alleles at this position
        datasets.append(entry)
    return {"build": canon, "variant": f"{chrom}-{pos}-{ref}-{alt}", "datasets": datasets, "skipped": skipped}


def _read_constraint(path):
    """gene -> {column: text} for the columns the page shows. A gene listed more than once takes,
    column by column, its first non-empty value: what RareCollab's groupby("gene").first() does."""
    wanted = {"transcript", "gene_id", "constraint_flag"} | {c for cols in CONSTRAINT_COLUMNS.values() for c in cols.values()}
    genes = {}
    with open(path, newline="") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            gene = (row.get("gene") or "").strip()
            if not gene:
                continue
            have = genes.setdefault(gene, {})
            for col in wanted:
                v = row.get(col)
                if have.get(col) is None and v is not None and v.strip().lower() not in _MISSING:
                    have[col] = v.strip()
    return genes, {g.upper(): g for g in genes}        # the second for a lookup in any case


def _gene_constraint(dependence_dir, symbol):
    """gnomAD constraint of one gene (observed and expected variants, o/e with its 90% CI, Z, pLI)."""
    symbol = str(symbol).strip()
    if not _GENE.match(symbol):
        raise ValueError("symbol: a gene symbol")
    gdir = Path(dependence_dir) / "gnomad" if dependence_dir else None
    table = _cached(gdir / "constraint.tsv", _read_constraint) if gdir else None
    out = {"gene": symbol, "available": table is not None, "version": None, "source": None, "found": False}
    if table is None:
        return out
    out["version"], out["source"] = _version(gdir, "constraint.tsv")
    genes, upper = table
    row = genes.get(symbol) or genes.get(upper.get(symbol.upper(), ""))
    if row is None:
        return out
    flags = [x.strip() for x in re.split(r"[|,;]", row.get("constraint_flag") or "") if x.strip()]
    out.update(found=True, transcript=row.get("transcript"), gene_id=row.get("gene_id"),
               flags=[{"key": f, "label": f, "tip": CONSTRAINT_FLAGS.get(f, f"gnomAD constraint flag {f}")} for f in flags])
    for kind, cols in CONSTRAINT_COLUMNS.items():
        out[kind] = {k: _value(row.get(c), int if k == "obs" else float) for k, c in cols.items()}
    return out


def _reference_summary(dependence_dir):
    """One line per file the server can read, for the start-up message."""
    gdir = Path(dependence_dir) / "gnomad"
    lines = []
    for bdir in ("hg19", "hg38"):
        for data in _DATASETS:
            name = f"{bdir}/{data}.tsv.gz"
            ok = (gdir / name).is_file() and (gdir / (name + ".tbi")).is_file()
            lines.append(f"{name}: " + ((_version(gdir, name)[0] or "release not recorded") if ok else "missing"))
    ok = (gdir / "constraint.tsv").is_file()
    lines.append("constraint.tsv: " + ((_version(gdir, "constraint.tsv")[0] or "release not recorded") if ok else "missing"))
    return lines

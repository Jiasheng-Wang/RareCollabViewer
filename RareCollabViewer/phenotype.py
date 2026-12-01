"""Patient phenotype: sex and HPO terms per sample, and the organ systems the terms belong to.

The HPO term -> organ system table is made once per HPO release from hp.obo (dependence cell in the
README) and kept in a dependence folder outside the package. LoadOrganSystems copies it into the DB;
from then on importing and the web portal read it from the DB only. sample_systems (the organ
systems of each sample) is derived from that table and sample_hpo, and is refreshed here whenever
either changes.
"""
import csv
import json
import re
from pathlib import Path

from .config import HPO_ID_PATTERN, NULL_LIKE, SEX_VALUES
from .db import _now, _open_db

SYSTEMS_FILE = "organ_systems.tsv"
TERMS_FILE = "hpo_organ_systems.tsv"
META_FILE = "hpo_organ_systems.meta.json"

_HPO_RE = re.compile(HPO_ID_PATTERN)
_KEEP = object()            # "leave this field as it is" for _store_phenotype


# =====================================================================
# Public: load the organ-system table
# =====================================================================

def LoadOrganSystems(db_path, dependence_dir):
    """Load the HPO term -> organ system table into the DB, replacing the one loaded before.

    Parameters
    ----------
    db_path : str or Path
        Portal DB (must exist: run BuildPortal first).
    dependence_dir : str or Path
        Folder with organ_systems.tsv, hpo_organ_systems.tsv and hpo_organ_systems.meta.json,
        made from hp.obo by the dependence cell (see README).

    Run once after creating the DB, and again whenever the files are made from a new HPO release.
    The organ systems of every sample are recomputed.

    Returns
    -------
    dict
        {"hpo_version": str, "terms": int, "systems": int, "samples_with_terms": int,
         "unknown_terms": [HPO ids used by samples that are not in this HPO release]}
    """
    dep = Path(dependence_dir)
    systems = _read_tsv(dep / SYSTEMS_FILE, ["key", "label", "position", "in_list", "hpo_branches"])
    terms = _read_tsv(dep / TERMS_FILE, ["hpo_id", "name", "systems", "resolves_to", "status"])
    meta_path = dep / META_FILE
    version = (json.loads(meta_path.read_text(encoding="utf-8")).get("hpo_data_version", "")
               if meta_path.is_file() else "")

    # Check the files fit together before touching the DB
    keys = [s["key"] for s in systems]
    if len(keys) != len(set(keys)) or not keys:
        raise ValueError(f"{SYSTEMS_FILE}: organ-system keys must be unique and non-empty")
    try:
        system_rows = [(s["key"], s["label"], int(s["position"]), int(s["in_list"]), s["hpo_branches"] or None)
                       for s in systems]
    except ValueError:
        raise ValueError(f"{SYSTEMS_FILE}: position and in_list must be integers") from None
    unknown_keys = sorted({k for t in terms for k in t["systems"].split(";") if k} - set(keys))
    if unknown_keys:
        raise ValueError(f"{TERMS_FILE} uses organ systems not in {SYSTEMS_FILE}: {unknown_keys}")

    con = _open_db(db_path)
    try:
        with con:
            for table in ("organ_systems", "hpo_terms", "hpo_term_systems"):
                con.execute(f"DELETE FROM {table}")
            con.executemany("INSERT INTO organ_systems (key, label, position, in_list, hpo_branches) "
                            "VALUES (?, ?, ?, ?, ?)", system_rows)
            con.executemany("INSERT OR REPLACE INTO hpo_terms (hpo_id, name, resolves_to, status) VALUES (?, ?, ?, ?)",
                            [(t["hpo_id"], t["name"] or None, t["resolves_to"] or None, t["status"] or None)
                             for t in terms])
            con.executemany("INSERT OR IGNORE INTO hpo_term_systems (hpo_id, system) VALUES (?, ?)",
                            [(t["hpo_id"], k) for t in terms for k in t["systems"].split(";") if k])
            con.executemany("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                            [("hpo_data_version", version), ("organ_systems_loaded", _now()),
                             ("organ_systems_dir", str(dep.resolve()))])
            _refresh_sample_systems(con)
        n_samples = con.execute("SELECT COUNT(DISTINCT sample_id) FROM sample_hpo").fetchone()[0]
        unknown = [r[0] for r in con.execute(
            "SELECT DISTINCT hpo_id FROM sample_hpo WHERE hpo_id NOT IN (SELECT hpo_id FROM hpo_terms) "
            "ORDER BY hpo_id")]
    finally:
        con.close()

    print(f"Loaded organ systems from HPO {_short_version(version)}: {len(terms)} HPO ids, "
          f"{len(systems)} organ systems; recomputed for {n_samples} sample(s) with HPO terms")
    if unknown:
        print(f"[WARNING] {len(unknown)} HPO id(s) used by samples are not in this HPO release "
              f"(newer release or mistyped?): {unknown[:10]}{' ...' if len(unknown) > 10 else ''}")
    return {"hpo_version": version, "terms": len(terms), "systems": len(systems),
            "samples_with_terms": n_samples, "unknown_terms": unknown}


def _read_tsv(path, columns):
    if not path.is_file():
        raise FileNotFoundError(f"{path} not found. Make it from hp.obo with the dependence cell (see README).")
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    missing = [c for c in columns if rows and c not in rows[0]]
    if not rows or missing:
        raise ValueError(f"{path.name}: {'no rows' if not rows else f'missing columns {missing}'}")
    return rows


def _short_version(version):
    """'hp/releases/2026-09-01' -> '2026-09-01'."""
    return version.rstrip("/").rsplit("/", 1)[-1] if version else "(version unknown)"


def _refresh_sample_systems(con, sample_ids=None):
    """Recompute sample_systems for some samples, or for all (sample_ids=None). Caller commits."""
    sql = ("INSERT INTO sample_systems (sample_id, system, n_terms) "
           "SELECT sh.sample_id, ts.system, COUNT(DISTINCT sh.hpo_id) "
           "FROM sample_hpo sh JOIN hpo_term_systems ts ON ts.hpo_id = sh.hpo_id {where} "
           "GROUP BY sh.sample_id, ts.system")
    if sample_ids is None:
        con.execute("DELETE FROM sample_systems")
        con.execute(sql.format(where=""))
        return
    ids = list(sample_ids)
    for i in range(0, len(ids), 500):           # stay under SQLite's limit on query parameters
        chunk = ids[i:i + 500]
        marks = ", ".join("?" * len(chunk))
        con.execute(f"DELETE FROM sample_systems WHERE sample_id IN ({marks})", chunk)
        con.execute(sql.format(where=f"WHERE sh.sample_id IN ({marks})"), chunk)


# =====================================================================
# Values
# =====================================================================

def _normalize_sex(value):
    """male / female / unknown (any case); blank or null-like -> None."""
    if value is None:
        return None
    s = str(value).strip().lower()
    if s in NULL_LIKE:
        return None
    if s not in SEX_VALUES:
        raise ValueError(f"invalid sex {value!r}; allowed: {SEX_VALUES} or blank")
    return s


def _parse_hpo_terms(text):
    """'HP:0001250|Seizure; HP:0000256|Macrocephaly' -> [('HP:0001250', 'Seizure'), ...].

    Names are optional ('HP:0001250; HP:0000256'). Without any '|' or ';', IDs may also be separated
    by commas or spaces. Repeated IDs are kept once. Raises ValueError naming the items that are
    not HPO term IDs.
    """
    if text is None:
        return []
    s = str(text).strip()
    if s.lower() in NULL_LIKE:
        return []
    items = s.split(";") if ("|" in s or ";" in s) else re.split(r"[,\s]+", s)
    out, seen, bad = [], set(), []
    for item in items:
        item = item.strip()
        if not item:
            continue
        hpo_id, _, name = item.partition("|")
        hpo_id, name = hpo_id.strip().upper(), name.strip() or None
        if not _HPO_RE.match(hpo_id):
            bad.append(item)
        elif hpo_id not in seen:
            seen.add(hpo_id)
            out.append((hpo_id, name))
    if bad:
        raise ValueError(f"not HPO term IDs (expected HP:0000000|name): {bad}")
    return out


def _format_hpo_terms(terms):
    """[('HP:0001250', 'Seizure'), ...] -> 'HP:0001250|Seizure; ...' (the viewer input format)."""
    return "; ".join(f"{i}|{n}" if n else i for i, n in terms)


# =====================================================================
# Per-sample phenotype
# =====================================================================

def _store_phenotype(con, sample_id, sex=_KEEP, terms=_KEEP):
    """Set a sample's sex and/or HPO terms ([(hpo_id, name or None), ...]). Caller commits.

    Names are stored as given; a term without one shows the name from the loaded HPO release.
    """
    if sex is not _KEEP:
        con.execute("UPDATE samples SET sex = ? WHERE sample_id = ?", (sex, sample_id))
    if terms is not _KEEP:
        con.execute("DELETE FROM sample_hpo WHERE sample_id = ?", (sample_id,))
        con.executemany("INSERT INTO sample_hpo (sample_id, position, hpo_id, name) VALUES (?, ?, ?, ?)",
                        [(sample_id, pos, t, n) for pos, (t, n) in enumerate(terms, 1)])
        _refresh_sample_systems(con, [sample_id])


def _stored_phenotype(con, sample_id):
    """(sex, [(hpo_id, name), ...]) as stored for a sample."""
    sex = con.execute("SELECT sex FROM samples WHERE sample_id = ?", (sample_id,)).fetchone()[0]
    terms = con.execute("SELECT hpo_id, name FROM sample_hpo WHERE sample_id = ? ORDER BY position",
                        (sample_id,)).fetchall()
    return sex, [tuple(t) for t in terms]


def _terms_differ(stored, new):
    """True when the new term list differs from the stored one (IDs, order, or a name given anew)."""
    if [t for t, _ in stored] != [t for t, _ in new]:
        return True
    stored_names = dict(stored)
    return any(n and n != stored_names.get(t) for t, n in new)


def _phenotype_payload(con, sample_id):
    """A sample's HPO terms for the web page, each with its organ systems and HPO status."""
    rows = con.execute(
        "SELECT sh.hpo_id, COALESCE(sh.name, t.name) AS name, t.status, t.resolves_to, "
        "  (SELECT GROUP_CONCAT(ts.system, ';') FROM hpo_term_systems ts WHERE ts.hpo_id = sh.hpo_id) AS systems "
        "FROM sample_hpo sh LEFT JOIN hpo_terms t ON t.hpo_id = sh.hpo_id "
        "WHERE sh.sample_id = ? ORDER BY sh.position", (sample_id,)).fetchall()
    return [{"id": r[0], "name": r[1], "status": r[2] or "unknown",
             "resolves_to": r[3] if r[3] and r[3] != r[0] else None,
             "systems": r[4].split(";") if r[4] else []} for r in rows]


def _organ_systems(con):
    """Organ systems in display order, and the HPO release they were made from (no server paths)."""
    systems = [{"key": r[0], "label": r[1], "position": r[2], "in_list": bool(r[3])} for r in con.execute(
        "SELECT key, label, position, in_list FROM organ_systems ORDER BY position")]
    row = con.execute("SELECT value FROM meta WHERE key = 'hpo_data_version'").fetchone()
    return {"systems": systems, "hpo_version": _short_version(row[0]) if row and row[0] else ""}

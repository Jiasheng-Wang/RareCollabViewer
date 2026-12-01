"""Building and maintaining the portal: DB + one JSON file per sample."""
import hashlib
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

from .config import DIAGNOSIS_OPTIONAL, GENE_COLUMN, NULL_LIKE, RANK_COLUMN, TOP_FIELDS
from .db import _check_source_name, _get_or_create_source, _normalize_build, _now, _open_db, _source_ids
from .phenotype import (_KEEP, _format_hpo_terms, _short_version, _store_phenotype, _stored_phenotype,
                        _terms_differ)
from .sampletable import ReadSampleTable, _read_annotation_table, _read_diagnosis_table, _read_phenotype_table


# =====================================================================
# Import RareCollab results
# =====================================================================

def BuildPortal(sample_table, data_source, db_path, out_dir, genome_build=None):
    """Import a RareCollab sample table into one data source.

    Parameters
    ----------
    sample_table : str or Path
        CSV/TSV with patient_id, output_path [, analysis_name, sex, hpo_terms]: RareCollab's
        RareCollabViewerInput.csv. See ReadSampleTable.
    data_source : str
        Data source to import into, e.g. "UDN". Created if new; otherwise samples are merged into it.
    db_path : str or Path
        SQLite DB file, created if missing.
    out_dir : str or Path
        Folder for JSON files: out_dir/<sample_id // 1000>/<sample_id>.json
    genome_build : str, optional
        Required for a new data source ("GRCh38", "GRCh37", "hg38", "hg19").
        For an existing one it may be omitted; if given it must match.

    A result whose file content is identical to one already stored for the same patient in the
    same data source is skipped, so importing the same table again adds nothing. If the table gives
    that result a different sex or different HPO terms than stored, those are updated.
    Any other result of an existing patient becomes the next replicate (2, 3, ...).
    Organ systems come from the table loaded with LoadOrganSystems (once per DB).

    Returns
    -------
    dict
        {"added": int, "identical": int, "phenotype_updated": int,
         "failed": [(line, patient_id, error), ...]}
    """
    out_dir = Path(out_dir)
    # Validate everything that does not need the DB first, so a bad call never creates an empty DB
    _check_source_name(data_source)
    if genome_build is not None:
        genome_build = _normalize_build(genome_build)
    elif not Path(db_path).exists():
        raise ValueError(f"Data source '{data_source}' is new: genome_build is required (e.g. 'GRCh38').")
    table = ReadSampleTable(sample_table)
    has_sex, has_terms = "sex" in table.columns, "hpo_terms" in table.columns

    con = _open_db(db_path, create=True)
    try:
        source_id, build = _get_or_create_source(con, data_source, genome_build)
        out_dir.mkdir(parents=True, exist_ok=True)

        # Existing results of this data source: patient -> {content_hash: (sample_id, replicate)}
        hashes, max_rep = defaultdict(dict), defaultdict(int)
        for sample_id, pid, h, rep in con.execute(
                "SELECT sample_id, patient_id, content_hash, replicate FROM samples WHERE source_id = ?",
                (source_id,)):
            hashes[pid][h] = (sample_id, rep)
            max_rep[pid] = max(max_rep[pid], rep)

        added, identical, updated, failed = 0, 0, 0, []
        for i, row in table.iterrows():
            line, pid = i + 2, row["patient_id"]
            sex = row["sex"] if has_sex else _KEEP
            terms = row["hpo_terms"] if has_terms else _KEEP
            try:
                digest = _sha256(row["output_path"])
                if digest in hashes[pid]:
                    identical += 1
                    sample_id, rep = hashes[pid][digest]
                    changed = _refresh_phenotype(con, sample_id, sex, terms)
                    if changed:
                        updated += 1
                        note = f" (replicate {rep})" if rep > 1 else ""
                        print(f"[UPDATED] {pid}{note}: {' and '.join(changed)} (same result, new viewer input)")
                    continue
                replicate = max_rep[pid] + 1
                info = _insert_sample(con, source_id, pid, replicate, row, digest, out_dir, sex, terms)
                hashes[pid][digest] = (info["sample_id"], replicate)
                max_rep[pid] = replicate
                added += 1
                note = f" (replicate {replicate})" if replicate > 1 else ""
                print(f"[OK] {pid}{note}: {info['n_variants']} variants, top {info['top_gene']}")
            except Exception as e:
                failed.append((line, pid, f"{type(e).__name__}: {e}"))
                print(f"[FAILED] line {line} {pid}: {type(e).__name__}: {e}")
        loaded = con.execute("SELECT COUNT(*) FROM organ_systems").fetchone()[0]
    finally:
        con.close()

    print(f"\n{data_source} ({build}): {added} added, {identical} skipped as identical"
          + (f" ({updated} with sex / HPO terms updated)" if updated else "") + f", {len(failed)} failed")
    if failed:
        print("Failed rows (line, patient_id, error):")
        for f in failed:
            print("  ", f)
    if has_terms and not loaded:
        print("[NOTE] Organ systems are not loaded in this DB yet: run LoadOrganSystems(db_path, dependence_dir).")
    return {"added": added, "identical": identical, "phenotype_updated": updated, "failed": failed}


def _sql(v):
    """pandas missing values (NaN / None / pd.NA) -> SQL NULL."""
    return None if pd.isna(v) else v


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(10 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _insert_sample(con, source_id, patient_id, replicate, row, digest, out_dir, sex=_KEEP, terms=_KEEP):
    """Insert one sample (with its gene index and phenotype) and write its JSON, in one transaction.

    The row is inserted first to get its sample_id (which names the JSON file); if writing the
    JSON fails, the transaction rolls back and the sample is not stored.
    """
    now = _now()
    with con:
        con.execute(
            "INSERT OR IGNORE INTO patients (source_id, patient_id, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (source_id, patient_id, now, now))
        cur = con.execute(
            "INSERT INTO samples (source_id, patient_id, replicate, analysis_name, source_file, "
            "content_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (source_id, patient_id, replicate, _sql(row["analysis_name"]), row["output_path"], digest, now, now))
        sample_id = cur.lastrowid
        info = _build_json(row["output_path"], sample_id, patient_id, out_dir)
        con.execute(
            "UPDATE samples SET json_path = ?, n_variants = ?, top_gene = ?, top_variant = ?, top_hgvsp = ? "
            "WHERE sample_id = ?",
            (info["json_path"], info["n_variants"], info["top_gene"], info["top_variant"], info["top_hgvsp"],
             sample_id))
        _store_genes(con, sample_id, info["genes"])
        _store_phenotype(con, sample_id, sex=sex, terms=terms)
    return {**info, "sample_id": sample_id}


def _refresh_phenotype(con, sample_id, sex, terms):
    """Update a stored sample's sex / HPO terms where the new values differ; return what changed."""
    old_sex, old_terms = _stored_phenotype(con, sample_id)
    new = {}
    if sex is not _KEEP and sex != old_sex:
        new["sex"] = sex
    if terms is not _KEEP and _terms_differ(old_terms, terms):
        new["terms"] = terms
    if new:
        with con:
            _store_phenotype(con, sample_id, sex=new.get("sex", _KEEP), terms=new.get("terms", _KEEP))
            con.execute("UPDATE samples SET updated_at = ? WHERE sample_id = ?", (_now(), sample_id))
    return [{"sex": "sex", "terms": "HPO terms"}[k] for k in new]


def _build_json(csv_path, sample_id, patient_id, out_dir):
    """Write one RareCollab result CSV as JSON; return the summary fields and gene index for the DB.

    Rows keep the CSV order (already RareCollab's final ranking). Stored as
    {"columns": [...], "data": [[...], ...]}, about half the size of one object per row.
    The data source name is not stored, so renaming a data source never touches JSON files.
    """
    df = pd.read_csv(csv_path, low_memory=False).replace([np.inf, -np.inf], np.nan)
    table = json.loads(df.to_json(orient="split", index=False))    # NaN -> null, numpy -> plain types

    # 1000 samples per sub-folder (0000/, 0001/, ...) so no folder grows too large
    rel_path = f"{sample_id // 1000:04d}/{sample_id}.json"
    payload = {"sample_id": sample_id, "patient_id": patient_id,
               "columns": table["columns"], "data": table["data"]}
    json_file = out_dir / rel_path
    json_file.parent.mkdir(parents=True, exist_ok=True)
    tmp_file = json_file.with_suffix(".json.tmp")
    with open(tmp_file, "w") as f:
        json.dump(payload, f, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    tmp_file.replace(json_file)    # atomic: never leaves a half-written JSON

    first = df.iloc[0] if len(df) else None
    top = {field: (None if first is None or col not in df.columns or pd.isna(first[col]) else str(first[col]))
           for field, col in TOP_FIELDS.items()}
    genes = _gene_index(table["columns"], table["data"])
    return {**top, "json_path": rel_path, "n_variants": int(len(df)), "genes": genes}


def _gene_index(columns, data):
    """{gene symbol: (best rank, rows)} of one result, from its gene and rank columns.

    Symbols differing only in case count as one gene (the first spelling is kept). A row without
    a rank takes its position in the file (the file is in final rank order).
    """
    if GENE_COLUMN not in columns:
        return {}
    gi = columns.index(GENE_COLUMN)
    ri = columns.index(RANK_COLUMN) if RANK_COLUMN in columns else None
    genes, spelling = {}, {}
    for pos, row in enumerate(data, 1):
        gene = row[gi]
        if gene is None or str(gene).strip().lower() in NULL_LIKE:
            continue
        gene = str(gene).strip()
        try:
            rank = int(float(row[ri])) if ri is not None else pos
        except (TypeError, ValueError):          # null / NaN / text rank
            rank = pos
        key = gene.upper()
        spelling.setdefault(key, gene)
        best, n = genes.get(key, (rank, 0))
        genes[key] = (min(best, rank), n + 1)
    return {spelling[k]: v for k, v in genes.items()}


def _store_genes(con, sample_id, genes):
    con.execute("DELETE FROM sample_genes WHERE sample_id = ?", (sample_id,))
    con.executemany("INSERT INTO sample_genes (gene, sample_id, best_rank, n_rows) VALUES (?, ?, ?, ?)",
                    [(g, sample_id, r, n) for g, (r, n) in genes.items()])


# =====================================================================
# Ground truth, annotations and phenotypes
# =====================================================================

def UpdateDiagnosis(table, db_path):
    """Write ground truth (status, disease_gene, disease_variant) for patients already in the DB.

    Table columns: data_source, patient_id, plus any of status, disease_gene, disease_variant.
    Columns not in the table are left unchanged. Rows whose data source or patient is not in the
    DB are skipped and reported.

    Returns {"updated": int, "skipped": [(data_source, patient_id, reason), ...]}
    """
    tbl = _read_diagnosis_table(table)
    cols = [c for c in DIAGNOSIS_OPTIONAL if c in tbl.columns]

    con = _open_db(db_path)
    try:
        sources = _source_ids(con)
        existing = set(con.execute("SELECT source_id, patient_id FROM patients").fetchall())
        rows, skipped = [], []
        for _, r in tbl.iterrows():
            sid = sources.get(r["data_source"])
            if sid is None:
                skipped.append((r["data_source"], r["patient_id"], "unknown data source"))
            elif (sid, r["patient_id"]) not in existing:
                skipped.append((r["data_source"], r["patient_id"], "patient not in DB"))
            else:
                rows.append([_sql(r[c]) for c in cols] + [_now(), sid, r["patient_id"]])

        set_sql = ", ".join(f"{c} = ?" for c in cols)
        with con:
            con.executemany(f"UPDATE patients SET {set_sql}, updated_at = ? WHERE source_id = ? AND patient_id = ?",
                            rows)
    finally:
        con.close()

    _report_skipped(len(rows), "patients updated", skipped)
    return {"updated": len(rows), "skipped": skipped}


def AnnotateSamples(table, db_path):
    """Write free-text annotations for samples (e.g. why a patient has several replicates).

    Table columns: data_source, patient_id, replicate, annotation. A blank annotation clears it.
    Rows whose sample is not in the DB are skipped and reported.

    Returns {"updated": int, "skipped": [(data_source, patient_id, replicate, reason), ...]}
    """
    tbl = _read_annotation_table(table)

    con = _open_db(db_path)
    try:
        sources = _source_ids(con)
        existing = set(con.execute("SELECT source_id, patient_id, replicate FROM samples").fetchall())
        rows, skipped = [], []
        for _, r in tbl.iterrows():
            sid = sources.get(r["data_source"])
            key = (sid, r["patient_id"], int(r["replicate"]))
            if sid is None:
                skipped.append((r["data_source"], r["patient_id"], int(r["replicate"]), "unknown data source"))
            elif key not in existing:
                skipped.append((r["data_source"], r["patient_id"], int(r["replicate"]), "sample not in DB"))
            else:
                rows.append((_sql(r["annotation"]), _now(), *key))
        with con:
            con.executemany("UPDATE samples SET annotation = ?, updated_at = ? "
                            "WHERE source_id = ? AND patient_id = ? AND replicate = ?", rows)
    finally:
        con.close()

    _report_skipped(len(rows), "samples annotated", skipped)
    return {"updated": len(rows), "skipped": skipped}


def UpdatePhenotype(table, db_path):
    """Set the sex and/or HPO terms of samples already in the DB.

    Table columns: data_source, patient_id, sex and/or hpo_terms, and optionally replicate (blank,
    or no replicate column = every replicate of the patient). sex: male / female / unknown.
    hpo_terms: "HP:0001250|Seizure; HP:0000256|Macrocephaly" (names optional). Columns not in the
    table are left unchanged; in a column that is present, a blank cell clears the value.
    Rows whose data source, patient or replicate is not in the DB are skipped and reported.
    ExportPhenotype writes this format.

    Results imported from RareCollab 3.0's viewer input rarely need this: BuildPortal takes sex and
    HPO terms from it, and updates them when the same result is imported again with new values.

    Returns {"updated": int, "skipped": [(data_source, patient_id, replicate, reason), ...]}
    """
    tbl = _read_phenotype_table(table)
    has_sex, has_terms = "sex" in tbl.columns, "hpo_terms" in tbl.columns

    con = _open_db(db_path)
    try:
        sources = _source_ids(con)
        samples = defaultdict(dict)          # (source_id, patient_id) -> {replicate: sample_id}
        for sid, pid, rep, sample_id in con.execute("SELECT source_id, patient_id, replicate, sample_id FROM samples"):
            samples[(sid, pid)][rep] = sample_id
        targets, skipped = [], []
        for _, r in tbl.iterrows():
            sid, rep = sources.get(r["data_source"]), r["replicate"]
            reps = samples.get((sid, r["patient_id"]), {})
            label = (r["data_source"], r["patient_id"], rep)
            if sid is None:
                skipped.append((*label, "unknown data source"))
            elif not reps:
                skipped.append((*label, "patient not in DB"))
            elif rep is not None and rep not in reps:
                skipped.append((*label, "replicate not in DB"))
            else:
                targets += [(sample_id, r) for sample_id in (reps.values() if rep is None else [reps[rep]])]

        now = _now()
        with con:
            for sample_id, r in targets:
                _store_phenotype(con, sample_id, sex=r["sex"] if has_sex else _KEEP,
                                 terms=r["hpo_terms"] if has_terms else _KEEP)
                con.execute("UPDATE samples SET updated_at = ? WHERE sample_id = ?", (now, sample_id))
    finally:
        con.close()

    _report_skipped(len(targets), "samples updated", skipped)
    return {"updated": len(targets), "skipped": skipped}


def _report_skipped(n, what, skipped, limit=20):
    print(f"{n} {what}, {len(skipped)} skipped")
    for s in skipped[:limit]:
        print("   skipped:", s)
    if len(skipped) > limit:
        print(f"   ... and {len(skipped) - limit} more")


def ExportDiagnosis(db_path, path, data_source=None):
    """Export ground truth as a table in UpdateDiagnosis format (patients with any ground truth)."""
    sql = ("SELECT d.name AS data_source, p.patient_id, p.status, p.disease_gene, p.disease_variant "
           "FROM patients p JOIN data_sources d USING (source_id) "
           "WHERE (p.status IS NOT NULL OR p.disease_gene IS NOT NULL OR p.disease_variant IS NOT NULL)")
    return _export(db_path, path, sql, data_source, "d.name, p.patient_id")


def ExportAnnotations(db_path, path, data_source=None):
    """Export sample annotations as a table in AnnotateSamples format (samples with an annotation)."""
    sql = ("SELECT d.name AS data_source, s.patient_id, s.replicate, s.annotation "
           "FROM samples s JOIN data_sources d USING (source_id) WHERE s.annotation IS NOT NULL")
    return _export(db_path, path, sql, data_source, "d.name, s.patient_id, s.replicate")


def ExportPhenotype(db_path, path, data_source=None):
    """Export every sample's sex and HPO terms as a table in UpdatePhenotype format.

    hpo_terms are written as "HP:0001250|Seizure; ..."; a term stored without a name gets the name
    from the loaded HPO release.
    """
    sql = ("SELECT s.sample_id, d.name AS data_source, s.patient_id, s.replicate, s.sex "
           "FROM samples s JOIN data_sources d USING (source_id) WHERE 1 = 1")
    params = []
    if data_source is not None:
        sql += " AND d.name = ?"
        params.append(data_source)
    con = _open_db(db_path)
    try:
        df = pd.read_sql(f"{sql} ORDER BY d.name, s.patient_id, s.replicate", con, params=params)
        terms = defaultdict(list)
        for sample_id, hpo_id, name in con.execute(
                "SELECT sh.sample_id, sh.hpo_id, COALESCE(sh.name, t.name) FROM sample_hpo sh "
                "LEFT JOIN hpo_terms t ON t.hpo_id = sh.hpo_id ORDER BY sh.sample_id, sh.position"):
            terms[sample_id].append((hpo_id, name))
    finally:
        con.close()
    df["hpo_terms"] = [_format_hpo_terms(terms.get(i, [])) for i in df.pop("sample_id")]
    _write_table(df, path)
    return df


def _export(db_path, path, sql, data_source, order):
    params = []
    if data_source is not None:
        sql += " AND d.name = ?"
        params.append(data_source)
    con = _open_db(db_path)
    try:
        df = pd.read_sql(f"{sql} ORDER BY {order}", con, params=params)
    finally:
        con.close()
    _write_table(df, path)
    return df


def _write_table(df, path):
    path = Path(path)
    df.to_csv(path, sep="\t" if path.suffix.lower() in (".tsv", ".txt") else ",", index=False)
    print(f"Exported {len(df)} rows -> {path}")


# =====================================================================
# Data sources
# =====================================================================

def RenameSource(db_path, old_name, new_name):
    """Rename a data source. Samples, ground truth and user access follow automatically."""
    _check_source_name(new_name)
    con = _open_db(db_path)
    try:
        sources = _source_ids(con)
        if old_name not in sources:
            raise ValueError(f"Data source '{old_name}' not found. Existing: {sorted(sources)}")
        if new_name in sources:
            raise ValueError(f"Data source '{new_name}' already exists")
        with con:
            con.execute("UPDATE data_sources SET name = ? WHERE source_id = ?", (new_name, sources[old_name]))
    finally:
        con.close()
    print(f"Renamed data source '{old_name}' -> '{new_name}'")


def ClearSource(db_path, out_dir, data_source, confirm=False):
    """Delete a data source completely. Cannot be undone.

    Removes its samples (with their sex, HPO terms and gene index) and their JSON files, its
    patients' ground truth, all annotations, the data source itself (with its genome build) and
    every user's access to it. User accounts stay.

    confirm=False (default): only report what would be deleted.
    confirm=True: delete.

    To keep hand-entered data, export it first with ExportDiagnosis / ExportAnnotations /
    ExportPhenotype (data_source=...). A data source created later with the same name starts from
    scratch: BuildPortal with genome_build, then UpdateDiagnosis, AnnotateSamples and GrantSources again.
    """
    out_dir = Path(out_dir)
    con = _open_db(db_path)
    try:
        sources = _source_ids(con)
        if data_source not in sources:
            raise ValueError(f"Data source '{data_source}' not found. Existing: {sorted(sources)}")
        sid = sources[data_source]
        n_samples, n_annotated = con.execute(
            "SELECT COUNT(*), COUNT(NULLIF(annotation, '')) FROM samples WHERE source_id = ?", (sid,)).fetchone()
        n_patients, n_truth = con.execute(
            "SELECT COUNT(*), COUNT(status) FROM patients WHERE source_id = ?", (sid,)).fetchone()
        users = [r[0] for r in con.execute(
            "SELECT u.username FROM user_sources us JOIN users u USING (user_id) WHERE us.source_id = ? "
            "ORDER BY u.username", (sid,))]
        what = (f"data source '{data_source}': {n_samples} samples ({n_annotated} annotated), "
                f"{n_patients} patients ({n_truth} with ground truth), access for {len(users)} user(s)"
                + (f" ({', '.join(users)})" if users else ""))
        summary = {"samples": n_samples, "patients": n_patients, "users": users, "deleted": False}
        if not confirm:
            print(f"Would delete {what}.")
            print("Nothing deleted. Run again with confirm=True (command line: --yes) to delete.")
            return summary

        files = [r[0] for r in con.execute(
            "SELECT json_path FROM samples WHERE source_id = ? AND json_path IS NOT NULL", (sid,))]
        with con:
            # Phenotypes, organ systems and gene index of the samples, and user access: ON DELETE CASCADE
            con.execute("DELETE FROM samples WHERE source_id = ?", (sid,))
            con.execute("DELETE FROM patients WHERE source_id = ?", (sid,))
            con.execute("DELETE FROM data_sources WHERE source_id = ?", (sid,))
    finally:
        con.close()

    # JSON files go after the DB commit: a failure here leaves only orphan files (see CheckPortal)
    removed, failed = 0, []
    for f in files:
        try:
            (out_dir / f).unlink(missing_ok=True)
            removed += 1
        except OSError as e:
            failed.append(f"{f}: {e}")
    print(f"Deleted {what}; removed {removed} JSON files.")
    if failed:
        print(f"[WARNING] {len(failed)} JSON files could not be removed:")
        for f in failed[:20]:
            print("  ", f)
    summary["deleted"] = True
    return summary


# =====================================================================
# Consistency check
# =====================================================================

def CheckPortal(db_path, out_dir, delete_missing=False):
    """Summarize the DB and check that every sample's JSON file exists.

    delete_missing=False: raise FileNotFoundError listing samples whose JSON is missing.
    delete_missing=True:  delete those samples from the DB instead (ground truth is kept).
    JSON files not referenced by any sample are reported as a warning.
    Samples imported before gene search existed get their gene index from their JSON file.

    Returns a per-data-source summary table.
    """
    out_dir = Path(out_dir)
    con = _open_db(db_path)
    try:
        summary = pd.read_sql(
            "SELECT d.name AS data_source, d.genome_build, "
            "  (SELECT COUNT(*) FROM patients p WHERE p.source_id = d.source_id) AS patients, "
            "  (SELECT COUNT(*) FROM samples s WHERE s.source_id = d.source_id) AS samples, "
            "  (SELECT COUNT(*) FROM patients p WHERE p.source_id = d.source_id AND p.status IS NOT NULL) "
            "    AS with_ground_truth, "
            "  (SELECT COUNT(*) FROM samples s WHERE s.source_id = d.source_id "
            "    AND EXISTS (SELECT 1 FROM sample_hpo h WHERE h.sample_id = s.sample_id)) AS with_hpo_terms "
            "FROM data_sources d ORDER BY d.name", con)
        print(summary.to_string(index=False) if len(summary) else "DB has no data sources yet.")
        _report_organ_systems(con)

        rows = con.execute("SELECT s.sample_id, d.name, s.patient_id, s.replicate, s.json_path "
                           "FROM samples s JOIN data_sources d USING (source_id)").fetchall()
        missing = [r for r in rows if r[4] is None or not (out_dir / r[4]).exists()]

        referenced = {r[4] for r in rows if r[4]}
        if out_dir.exists():
            orphans = [rel for rel in (p.relative_to(out_dir).as_posix() for p in out_dir.rglob("*.json"))
                       if rel not in referenced]
            if orphans:
                print(f"[WARNING] {len(orphans)} JSON file(s) not referenced in DB, e.g. {orphans[:5]}")

        _index_missing_genes(con, out_dir, {r[0] for r in missing})

        if not missing:
            print(f"All {len(rows)} sample(s) have their JSON file.")
            return summary

        preview = "\n".join(f"  {r[1]} {r[2]} replicate {r[3]} -> {r[4]}" for r in missing[:20])
        if len(missing) > 20:
            preview += f"\n  ... and {len(missing) - 20} more"
        if not delete_missing:
            raise FileNotFoundError(f"{len(missing)} of {len(rows)} sample(s) have no JSON file:\n{preview}\n"
                                    f"Re-run with delete_missing=True to remove these samples from the DB.")
        with con:
            con.executemany("DELETE FROM samples WHERE sample_id = ?", [(r[0],) for r in missing])
        print(f"Deleted {len(missing)} sample(s) whose JSON file was missing:\n{preview}")
        return summary
    finally:
        con.close()


def _report_organ_systems(con):
    meta = dict(con.execute("SELECT key, value FROM meta WHERE key IN "
                            "('hpo_data_version', 'organ_systems_loaded', 'organ_systems_dir')").fetchall())
    if not con.execute("SELECT COUNT(*) FROM organ_systems").fetchone()[0]:
        print("[NOTE] Organ systems not loaded: run LoadOrganSystems(db_path, dependence_dir).")
        return
    print(f"Organ systems: HPO {_short_version(meta.get('hpo_data_version', ''))}, loaded "
          f"{meta.get('organ_systems_loaded', '?')} from {meta.get('organ_systems_dir', '?')}")
    unknown = [r[0] for r in con.execute(
        "SELECT DISTINCT hpo_id FROM sample_hpo WHERE hpo_id NOT IN (SELECT hpo_id FROM hpo_terms) ORDER BY hpo_id")]
    if unknown:
        print(f"[WARNING] {len(unknown)} HPO id(s) used by samples are not in this HPO release: "
              f"{unknown[:10]}{' ...' if len(unknown) > 10 else ''}")


def _index_missing_genes(con, out_dir, skip):
    """Build the gene index of samples that have variants but no index yet (imported before 0.6)."""
    todo = [r for r in con.execute(
        "SELECT sample_id, json_path FROM samples s WHERE n_variants > 0 AND json_path IS NOT NULL "
        "AND NOT EXISTS (SELECT 1 FROM sample_genes g WHERE g.sample_id = s.sample_id)") if r[0] not in skip]
    done = 0
    for sample_id, json_path in todo:
        try:
            with open(out_dir / json_path) as f:
                payload = json.load(f)
        except (OSError, ValueError) as e:
            print(f"[WARNING] Could not read {json_path} to build its gene index: {e}")
            continue
        genes = _gene_index(payload["columns"], payload["data"])
        if genes:
            with con:
                _store_genes(con, sample_id, genes)
            done += 1
    if done:
        print(f"Built the gene index of {done} sample(s) imported before gene search existed.")

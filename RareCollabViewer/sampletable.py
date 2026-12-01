"""Reading and validating input tables (no DB access).

Line numbers in error messages are file line numbers: the header is line 1, data starts at line 2.
"""
from pathlib import Path

import pandas as pd

from .config import (ANNOTATION_REQUIRED, DIAGNOSIS_OPTIONAL, DIAGNOSIS_REQUIRED, NULL_LIKE,
                     PHENOTYPE_OPTIONAL, PHENOTYPE_REQUIRED, SAMPLE_OPTIONAL, SAMPLE_REQUIRED,
                     STATUS_VALUES)
from .phenotype import _normalize_sex, _parse_hpo_terms


def _lines(index):
    return (pd.Index(index) + 2).tolist()


def _read_table(path, required, optional=(), allow_blank=()):
    """Read a CSV/TSV as strings, strip whitespace, check required columns and blanks.

    allow_blank: required columns that must exist but may have empty cells.
    """
    path = Path(path)
    sep = "\t" if path.suffix.lower() in (".tsv", ".txt") else ","
    table = pd.read_csv(path, sep=sep, dtype=str, keep_default_na=False)
    table.columns = table.columns.str.strip()
    table = table.apply(lambda col: col.str.strip())
    print(f"Read {len(table)} rows from {path.name}")

    missing = [c for c in required if c not in table.columns]
    if missing:
        raise ValueError(f"{path.name}: missing required columns {missing}")
    for c in required:
        if c in allow_blank:
            continue
        blank = table.index[table[c] == ""]
        if len(blank):
            raise ValueError(f"{path.name}: column '{c}' is empty at line(s) {_lines(blank)}")

    extra = [c for c in table.columns if c not in required and c not in optional]
    if extra:
        print(f"Ignoring columns not used here: {extra}")
    return table[[c for c in table.columns if c in required or c in optional]].copy()


def _null_to_none(series):
    """Blank or null-like strings (NA, null, none...) -> None."""
    return series.mask(series.str.lower().isin(NULL_LIKE), None)


def _check_duplicates(table, keys, name):
    dup = table.duplicated(subset=keys, keep=False)
    if dup.any():
        report = (table[dup].assign(line=_lines(table.index[dup]))
                  .groupby(keys)["line"].apply(list).reset_index())
        raise ValueError(f"{name}: duplicate {tuple(keys)}:\n{report.to_string(index=False)}")


def _parse_phenotype_columns(table, name):
    """In place: sex -> male / female / unknown / None; hpo_terms -> [(hpo_id, name or None), ...].

    Columns the table does not have are left absent. Raises one error listing every invalid cell.
    """
    bad = []
    for column, parse in (("sex", _normalize_sex), ("hpo_terms", _parse_hpo_terms)):
        if column not in table.columns:
            continue
        values = []
        for line, value in zip(_lines(table.index), table[column]):
            try:
                values.append(parse(value))
            except ValueError as e:
                values.append(None)
                bad.append(f"line {line}, {column}: {e}")
        table[column] = pd.Series(values, index=table.index, dtype=object)
    if bad:
        more = f"\n  ... and {len(bad) - 20} more" if len(bad) > 20 else ""
        raise ValueError(f"{name}: {len(bad)} invalid value(s):\n  " + "\n  ".join(bad[:20]) + more)


# =====================================================================
# Public: sample table
# =====================================================================

def ReadSampleTable(path):
    """Read and validate a RareCollab sample table (RareCollabViewerInput.csv). Does not touch the DB.

    Required columns: patient_id, output_path. Optional: analysis_name, sex, hpo_terms (sex and
    hpo_terms come with RareCollab 3.0). Other columns are ignored.
    The same patient_id may appear several times (different RareCollab results of one patient).
    Relative output_path values are resolved against the table's own folder.

    sex: male / female / unknown (blank = not given).
    hpo_terms: "HP:0001250|Seizure; HP:0000256|Macrocephaly" (names optional; blank = none).
    In the returned table hpo_terms holds a list of (hpo_id, name) per row. A column the input does
    not have is absent from the returned table too, so BuildPortal leaves that field alone.
    """
    path = Path(path)
    table = _read_table(path, SAMPLE_REQUIRED, SAMPLE_OPTIONAL)
    if "analysis_name" not in table.columns:
        table["analysis_name"] = ""
    table["analysis_name"] = _null_to_none(table["analysis_name"])
    _parse_phenotype_columns(table, path.name)

    # Resolve output paths so the DB always stores absolute paths
    base = path.resolve().parent
    table["output_path"] = [str((base / p).resolve()) if not Path(p).is_absolute() else p
                            for p in table["output_path"]]

    # Same file listed twice for one patient: not an error (the copy is skipped as identical), but worth a note
    dup = table.duplicated(subset=["patient_id", "output_path"], keep="first")
    if dup.any():
        print(f"[WARNING] Same patient_id + output_path listed more than once at line(s) "
              f"{_lines(table.index[dup])}; the repeats will be skipped as identical.")

    extras = [c for c in ("sex", "hpo_terms") if c in table.columns]
    print(f"{len(table)} rows, {table['patient_id'].nunique()} patients"
          + (f" (with {' and '.join(extras)})" if extras else " (no sex / hpo_terms columns)"))
    return table


# =====================================================================
# Internal: diagnosis, annotation and phenotype tables
# =====================================================================

def _read_diagnosis_table(path):
    """Ground truth table: data_source, patient_id [, status, disease_gene, disease_variant].

    Optional columns that are absent are not touched in the DB. In the columns that are present:
    blank gene/variant -> NULL; blank status -> Solved if gene or variant is given, else Unsolved.
    """
    table = _read_table(path, DIAGNOSIS_REQUIRED, DIAGNOSIS_OPTIONAL)
    name = Path(path).name

    for c in ("disease_gene", "disease_variant"):
        if c in table.columns:
            table[c] = _null_to_none(table[c])

    if "status" in table.columns:
        has_dx = pd.Series(False, index=table.index)
        for c in ("disease_gene", "disease_variant"):
            if c in table.columns:
                has_dx |= table[c].notna()

        raw = table["status"]
        blank = raw.str.lower().isin(NULL_LIKE)
        status = raw.str.lower().map({s.lower(): s for s in STATUS_VALUES})   # solved / SOLVED -> Solved
        invalid = ~blank & status.isna()
        if invalid.any():
            bad = [(line, raw[i]) for line, i in zip(_lines(table.index[invalid]), table.index[invalid])]
            raise ValueError(f"{name}: invalid status (line, value): {bad}. Allowed: {STATUS_VALUES}")
        status[blank] = has_dx[blank].map({True: "Solved", False: "Unsolved"})
        table["status"] = status

        odd = (table["status"] == "Solved") & ~has_dx
        if odd.any():
            print(f"[WARNING] status is 'Solved' but no disease_gene/variant at line(s) {_lines(table.index[odd])}")
    elif any(c in table.columns for c in ("disease_gene", "disease_variant")):
        print("[NOTE] No status column: existing status values in the DB are kept.")

    if not any(c in table.columns for c in DIAGNOSIS_OPTIONAL):
        raise ValueError(f"{name}: nothing to update; provide at least one of {DIAGNOSIS_OPTIONAL}")

    _check_duplicates(table, ["data_source", "patient_id"], name)
    return table


def _read_annotation_table(path):
    """Annotation table: data_source, patient_id, replicate, annotation. Blank annotation clears it."""
    name = Path(path).name
    # annotation may be blank (= clear it); the key columns may not
    table = _read_table(path, ANNOTATION_REQUIRED, allow_blank=("annotation",))

    rep = pd.to_numeric(table["replicate"], errors="coerce")
    bad = rep.isna() | (rep < 1) | (rep != rep.round())
    if bad.any():
        raise ValueError(f"{name}: replicate must be a positive integer at line(s) {_lines(table.index[bad])}")
    table["replicate"] = rep.astype(int)
    table["annotation"] = table["annotation"].mask(table["annotation"] == "", None)

    _check_duplicates(table, ["data_source", "patient_id", "replicate"], name)
    return table[ANNOTATION_REQUIRED]


def _read_phenotype_table(path):
    """Phenotype table: data_source, patient_id [, replicate], and sex and/or hpo_terms.

    Blank replicate (or no replicate column) = every replicate of the patient. Absent sex / hpo_terms
    columns are not touched in the DB; in a column that is present, a blank cell clears the value.
    Returns replicate as int or None, and sex / hpo_terms parsed as in ReadSampleTable.
    """
    name = Path(path).name
    table = _read_table(path, PHENOTYPE_REQUIRED, PHENOTYPE_OPTIONAL)
    if not any(c in table.columns for c in ("sex", "hpo_terms")):
        raise ValueError(f"{name}: nothing to update; provide a sex and/or hpo_terms column")

    if "replicate" not in table.columns:
        table["replicate"] = ""
    blank = table["replicate"].str.lower().isin(NULL_LIKE)
    rep = pd.to_numeric(table["replicate"].where(~blank), errors="coerce")
    bad = ~blank & (rep.isna() | (rep < 1) | (rep != rep.round()))
    if bad.any():
        raise ValueError(f"{name}: replicate must be a positive integer or blank at line(s) "
                         f"{_lines(table.index[bad])}")
    table["replicate"] = pd.Series([None if b else int(r) for b, r in zip(blank, rep)],
                                   index=table.index, dtype=object)

    # One row per sample: no repeats, and a patient has either one blank-replicate row or single-replicate rows
    key = table.assign(replicate=["" if r is None else str(r) for r in table["replicate"]])
    _check_duplicates(key, ["data_source", "patient_id", "replicate"], name)
    mixed = key.groupby(["data_source", "patient_id"])["replicate"].agg(lambda s: len(s) > 1 and (s == "").any())
    if mixed.any():
        pts = [f"{d} {p}" for d, p in mixed.index[mixed]]
        raise ValueError(f"{name}: these patients have a blank-replicate row (= every replicate) as well as "
                         f"single-replicate rows; keep one or the other: {pts[:20]}")

    _parse_phenotype_columns(table, name)
    return table

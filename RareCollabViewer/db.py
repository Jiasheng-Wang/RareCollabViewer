"""Portal SQLite database: schema, versioned upgrades, and shared helpers.

The schema version is stored in SQLite's built-in `PRAGMA user_version`.
To change the schema later, append a step to MIGRATIONS (never edit an existing step):
opening an older DB then upgrades it in place, after saving a backup copy.
"""
import re
import shutil
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .config import GENOME_BUILDS, SOURCE_NAME_PATTERN, STATUS_VALUES

_STATUS_SQL = ", ".join(f"'{s}'" for s in STATUS_VALUES)
_BUILD_SQL = ", ".join(f"'{b}'" for b in sorted(set(GENOME_BUILDS.values())))

# Step N upgrades a DB from version N-1 to version N.
MIGRATIONS = {
    1: f"""
    CREATE TABLE data_sources (
        source_id     INTEGER PRIMARY KEY,
        name          TEXT NOT NULL UNIQUE,
        genome_build  TEXT NOT NULL CHECK (genome_build IN ({_BUILD_SQL})),
        created_at    TEXT NOT NULL
    );

    -- One row per (data source, patient). Ground truth lives here; NULL status = not provided yet.
    CREATE TABLE patients (
        source_id        INTEGER NOT NULL REFERENCES data_sources(source_id),
        patient_id       TEXT NOT NULL,
        status           TEXT CHECK (status IS NULL OR status IN ({_STATUS_SQL})),
        disease_gene     TEXT,
        disease_variant  TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (source_id, patient_id)
    );

    -- One row per RareCollab result. AUTOINCREMENT: a sample_id is never reused after deletion,
    -- so a JSON file name always belongs to one sample.
    CREATE TABLE samples (
        sample_id      INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id      INTEGER NOT NULL,
        patient_id     TEXT NOT NULL,
        replicate      INTEGER NOT NULL,
        analysis_name  TEXT,
        annotation     TEXT,
        source_file    TEXT NOT NULL,
        content_hash   TEXT NOT NULL,
        json_path      TEXT,
        n_variants     INTEGER,
        top_gene       TEXT,
        top_variant    TEXT,
        top_hgvsp      TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        FOREIGN KEY (source_id, patient_id) REFERENCES patients(source_id, patient_id),
        UNIQUE (source_id, patient_id, replicate),
        UNIQUE (source_id, patient_id, content_hash)
    );
    """,

    2: """
    -- Web portal accounts. Admins see every data source and manage accounts.
    CREATE TABLE users (
        user_id               INTEGER PRIMARY KEY,
        username              TEXT NOT NULL UNIQUE,
        password_hash         TEXT NOT NULL,
        is_admin              INTEGER NOT NULL DEFAULT 0,
        is_active             INTEGER NOT NULL DEFAULT 1,
        must_change_password  INTEGER NOT NULL DEFAULT 1,
        created_at            TEXT NOT NULL,
        last_login            TEXT
    );

    -- Which data sources each (non-admin) user may see. Keyed by source_id, so renaming a data
    -- source keeps its grants.
    CREATE TABLE user_sources (
        user_id    INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        source_id  INTEGER NOT NULL REFERENCES data_sources(source_id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, source_id)
    );

    -- Login sessions. Only a hash of the cookie token is stored. Kept in the DB so logins
    -- survive server restarts.
    CREATE TABLE sessions (
        token_hash  TEXT PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        created_at  TEXT NOT NULL,
        expires_at  TEXT NOT NULL
    );
    CREATE INDEX idx_sessions_user ON sessions(user_id);
    """,

    3: """
    -- Sex and HPO terms each RareCollab result was run with (viewer input; one set per sample).
    -- sex: male / female / unknown; NULL = not given (input from before RareCollab 3.0).
    ALTER TABLE samples ADD COLUMN sex TEXT;

    CREATE TABLE sample_hpo (
        sample_id  INTEGER NOT NULL REFERENCES samples(sample_id) ON DELETE CASCADE,
        position   INTEGER NOT NULL,          -- order as given
        hpo_id     TEXT NOT NULL,
        name       TEXT,                      -- as given; blank: the name in the loaded HPO release is shown
        PRIMARY KEY (sample_id, position)
    );
    CREATE INDEX idx_sample_hpo_term ON sample_hpo(hpo_id);

    -- HPO term -> organ systems, loaded with LoadOrganSystems from the dependence folder made from
    -- hp.obo (see phenotype.py and the README). Loading again replaces them.
    CREATE TABLE organ_systems (
        key           TEXT PRIMARY KEY,
        label         TEXT NOT NULL,
        position      INTEGER NOT NULL,
        in_list       INTEGER NOT NULL,       -- shown in the sample list (1) or on the sample page only (0)
        hpo_branches  TEXT
    );
    CREATE TABLE hpo_terms (
        hpo_id       TEXT PRIMARY KEY,
        name         TEXT,
        resolves_to  TEXT,                    -- the current term for an alt id / obsolete term
        status       TEXT                     -- current / alt_id / obsolete
    ) WITHOUT ROWID;
    CREATE TABLE hpo_term_systems (
        hpo_id  TEXT NOT NULL,
        system  TEXT NOT NULL,
        PRIMARY KEY (hpo_id, system)
    ) WITHOUT ROWID;

    -- Organ systems of each sample (from sample_hpo + hpo_term_systems), kept for fast filtering.
    -- Refreshed whenever a sample's terms or the organ-system table change.
    CREATE TABLE sample_systems (
        sample_id  INTEGER NOT NULL REFERENCES samples(sample_id) ON DELETE CASCADE,
        system     TEXT NOT NULL,
        n_terms    INTEGER NOT NULL,
        PRIMARY KEY (sample_id, system)
    ) WITHOUT ROWID;
    CREATE INDEX idx_sample_systems_system ON sample_systems(system, sample_id);

    -- Every candidate gene of every sample with its best rank, for searching the cohort by gene.
    CREATE TABLE sample_genes (
        gene       TEXT NOT NULL COLLATE NOCASE,   -- gene symbol as in the result; matched ignoring case
        sample_id  INTEGER NOT NULL REFERENCES samples(sample_id) ON DELETE CASCADE,
        best_rank  INTEGER NOT NULL,          -- best PairWiseEntityRank of the gene in that sample
        n_rows     INTEGER NOT NULL,          -- candidate rows (variants) of the gene in that sample
        PRIMARY KEY (gene, sample_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_sample_genes_sample ON sample_genes(sample_id);

    CREATE TABLE meta (
        key    TEXT PRIMARY KEY,
        value  TEXT
    );
    """,
}
SCHEMA_VERSION = max(MIGRATIONS)


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _open_db(db_path, create=False):
    """Open the portal DB, upgrading its schema if it is older than this code.

    create=False: the DB file must already exist (used by every function except BuildPortal),
    so a mistyped path never silently creates an empty DB.
    """
    db_path = Path(db_path)
    if not create and not db_path.exists():
        raise FileNotFoundError(f"DB not found: {db_path}")
    db_path.parent.mkdir(parents=True, exist_ok=True)

    con = sqlite3.connect(db_path)
    try:
        con.execute("PRAGMA foreign_keys = ON")
        version = con.execute("PRAGMA user_version").fetchone()[0]

        if version > SCHEMA_VERSION:
            raise RuntimeError(f"{db_path.name} has schema version {version}, newer than this "
                               f"RareCollabViewer (version {SCHEMA_VERSION}). Upgrade the package.")
        if version == 0:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            if tables:
                raise RuntimeError(f"{db_path.name} was not created by this version of RareCollabViewer "
                                   f"(tables found: {tables}). Delete it and import the sample tables again.")

        if version < SCHEMA_VERSION:
            if version > 0:
                backup = db_path.with_name(f"{db_path.name}.bak-v{version}")
                shutil.copy2(db_path, backup)
                print(f"Upgrading {db_path.name} from schema v{version} to v{SCHEMA_VERSION}; backup: {backup.name}")
            for step in range(version + 1, SCHEMA_VERSION + 1):
                # executescript commits any open transaction first; BEGIN/COMMIT keeps each step atomic
                con.executescript(f"BEGIN;\n{MIGRATIONS[step]}\nPRAGMA user_version = {step};\nCOMMIT;")
            if version == 0:
                print(f"Created new portal DB: {db_path}")
        return con
    except Exception:
        con.close()
        raise


# ---- Data sources ----

def _normalize_build(build):
    canon = GENOME_BUILDS.get(str(build).strip().lower())
    if canon is None:
        raise ValueError(f"Unknown genome build {build!r}. Accepted: {sorted(set(GENOME_BUILDS.values()))} "
                         f"(also {sorted(k for k in GENOME_BUILDS if not k.startswith('grch'))})")
    return canon


def _check_source_name(name):
    if not isinstance(name, str) or not re.match(SOURCE_NAME_PATTERN, name):
        raise ValueError(f"Invalid data source name {name!r}: use letters, digits, '.', '_' or '-', "
                         f"starting with a letter or digit (e.g. 'UDN', 'UDN-labA').")
    return name


def _source_ids(con):
    """Data source name -> source_id."""
    return dict(con.execute("SELECT name, source_id FROM data_sources").fetchall())


def _get_or_create_source(con, name, genome_build=None):
    """Return (source_id, genome_build) for a data source, creating it if new."""
    _check_source_name(name)
    row = con.execute("SELECT source_id, genome_build FROM data_sources WHERE name = ?", (name,)).fetchone()
    build = _normalize_build(genome_build) if genome_build is not None else None

    if row:
        source_id, stored = row
        if build is not None and build != stored:
            raise ValueError(f"Data source '{name}' uses {stored}, but genome_build={build} was given. "
                             f"Use a different data source name for {build} results.")
        return source_id, stored

    if build is None:
        raise ValueError(f"Data source '{name}' is new: genome_build is required (e.g. 'GRCh38').")
    with con:
        cur = con.execute("INSERT INTO data_sources (name, genome_build, created_at) VALUES (?, ?, ?)",
                          (name, build, _now()))
    print(f"Created data source '{name}' ({build})")
    return cur.lastrowid, build

"""Web server: login + JSON API over the portal DB, and the web front end (static files in web/).

Every data endpoint only returns samples from data sources the logged-in user may see
(admins see all). A sample the user may not see is reported as not found. The reference endpoints
(gnomAD) return public reference data read from the dependence folder, and need a login too.
Interactive API docs: /api/docs
"""
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from .columns import column_layout
from .config import STATUS_VALUES
from .db import SCHEMA_VERSION, _open_db
from .phenotype import _organ_systems, _phenotype_payload
from .reference import _gene_constraint, _gnomad_variant, _reference_summary
from .users import (_check_new_password, _create_session, _hash_password, _session_user, _token_hash,
                    _verify_password)

WEB_DIR = Path(__file__).parent / "web"
COOKIE = "rcviewer_session"
NOT_PROVIDED = "Not provided"          # status filter value for patients without ground truth
PAGE_SIZE_MAX = 200
LOGIN_MAX_FAILS, LOGIN_WINDOW_S, LOGIN_LOCK_S = 5, 15 * 60, 15 * 60
SYSTEM_KEY = re.compile(r"^[a-z0-9_]{1,32}$")

# Sort keys accepted by /api/samples -> SQL expression (whitelist: user input never goes into SQL)
SORTABLE = {
    "data_source": "d.name", "patient_id": "s.patient_id", "replicate": "s.replicate",
    "status": "p.status", "disease_gene": "p.disease_gene", "top_gene": "s.top_gene",
    "n_variants": "s.n_variants", "created_at": "s.created_at", "sex": "s.sex",
    "gene_rank": "g.best_rank",        # only with a gene search
}

_SAMPLE_COLUMNS = """
    s.sample_id, d.name AS data_source, d.genome_build, s.patient_id, s.replicate,
    (SELECT COUNT(*) FROM samples r WHERE r.source_id = s.source_id AND r.patient_id = s.patient_id) AS n_replicates,
    s.analysis_name, s.annotation, s.sex, p.status, p.disease_gene, p.disease_variant,
    s.top_gene, s.top_variant, s.top_hgvsp, s.n_variants, s.created_at, s.updated_at
"""
_SAMPLE_FROM = """
    FROM samples s
    JOIN data_sources d ON d.source_id = s.source_id
    JOIN patients p ON p.source_id = s.source_id AND p.patient_id = s.patient_id
"""


def create_app(db_path, out_dir, session_hours=12, dependence_dir=None):
    """Build the FastAPI app for one portal (DB + JSON folder; reference data from dependence_dir)."""
    from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
    from fastapi.responses import FileResponse
    from pydantic import BaseModel

    from . import __version__

    db_path, out_dir = Path(db_path).resolve(), Path(out_dir).resolve()
    dependence_dir = Path(dependence_dir).resolve() if dependence_dir else None
    app = FastAPI(title="RareCollabViewer", version=__version__,
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")

    # Compared against when the username does not exist, so a failed login takes the same time
    # whether or not the account exists
    dummy_hash = _hash_password("not-a-real-password")
    failures, failures_lock = {}, threading.Lock()      # username -> [count, first_time, locked_until]

    class LoginBody(BaseModel):
        username: str
        password: str

    class PasswordBody(BaseModel):
        current_password: str
        new_password: str

    @contextmanager
    def db():
        con = sqlite3.connect(db_path, timeout=15)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        try:
            yield con
        finally:
            con.close()

    # ---- Auth dependencies ----
    def current_user(request: Request):
        with db() as con:
            user = _session_user(con, request.cookies.get(COOKIE))
        if user is None:
            raise HTTPException(401, "Not logged in")
        return user

    def data_user(user=Depends(current_user)):
        if user["must_change_password"]:
            raise HTTPException(403, "Password change required")
        return user

    def visible(user, alias):
        """SQL condition + params limiting `alias`.source_id to the user's data sources."""
        if user["is_admin"]:
            return "1 = 1", []
        return f"{alias}.source_id IN (SELECT source_id FROM user_sources WHERE user_id = ?)", [user["user_id"]]

    def me_payload(con, user):
        cond, params = visible(user, "d")
        sources = [r[0] for r in con.execute(
            f"SELECT d.name FROM data_sources d WHERE {cond} "
            f"AND EXISTS (SELECT 1 FROM samples s WHERE s.source_id = d.source_id) ORDER BY d.name", params)]
        return {"username": user["username"], "is_admin": user["is_admin"],
                "must_change_password": user["must_change_password"], "sources": sources}

    # ---- Account ----
    @app.post("/api/login", tags=["account"])
    def login(body: LoginBody, request: Request, response: Response):
        key, now = body.username.strip().lower(), time.time()
        with failures_lock:
            f = failures.get(key)
            if f and f[2] > now:
                raise HTTPException(429, "Too many failed attempts. Try again in a few minutes.")

        with db() as con:
            row = con.execute("SELECT user_id, password_hash, is_active FROM users WHERE username = ?",
                              (body.username.strip(),)).fetchone()
            ok = _verify_password(body.password, row["password_hash"] if row else dummy_hash)
            if not (row and ok and row["is_active"]):
                with failures_lock:
                    f = failures.get(key)
                    if f is None or now - f[1] > LOGIN_WINDOW_S:
                        f = [0, now, 0]
                    f[0] += 1
                    if f[0] >= LOGIN_MAX_FAILS:
                        f[2] = now + LOGIN_LOCK_S
                    failures[key] = f
                raise HTTPException(401, "Invalid username or password")
            token = _create_session(con, row["user_id"], session_hours)
            user = _session_user(con, token)
            payload = me_payload(con, user)

        with failures_lock:
            failures.pop(key, None)
        response.set_cookie(COOKIE, token, max_age=session_hours * 3600, httponly=True, samesite="lax",
                            secure=request.url.scheme == "https", path="/")
        return payload

    @app.post("/api/logout", tags=["account"])
    def logout(request: Request, response: Response):
        token = request.cookies.get(COOKIE)
        if token:
            with db() as con, con:
                con.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
        response.delete_cookie(COOKIE, path="/")
        return {"ok": True}

    @app.get("/api/me", tags=["account"])
    def me(user=Depends(current_user)):
        with db() as con:
            return me_payload(con, user)

    @app.post("/api/password", tags=["account"])
    def change_password(body: PasswordBody, request: Request, user=Depends(current_user)):
        with db() as con:
            stored = con.execute("SELECT password_hash FROM users WHERE user_id = ?", (user["user_id"],)).fetchone()[0]
            if not _verify_password(body.current_password, stored):
                raise HTTPException(400, "Current password is incorrect")
            if body.new_password == body.current_password:
                raise HTTPException(400, "New password must be different from the current one")
            try:
                _check_new_password(body.new_password, user["username"])
            except ValueError as e:
                raise HTTPException(400, str(e))
            with con:
                con.execute("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE user_id = ?",
                            (_hash_password(body.new_password), user["user_id"]))
                # Log out other sessions; keep this one
                con.execute("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
                            (user["user_id"], _token_hash(request.cookies.get(COOKIE, ""))))
        return {"ok": True}

    # ---- Data ----
    @app.get("/api/sources", tags=["data"])
    def sources(user=Depends(data_user)):
        """Data sources the user can see that contain at least one sample, with counts.
        Status counts are per patient (ground truth belongs to the patient)."""
        cond, params = visible(user, "d")
        with db() as con:
            rows = [dict(r) for r in con.execute(
                f"SELECT d.source_id, d.name, d.genome_build, COUNT(DISTINCT s.patient_id) AS patients, "
                f"COUNT(s.sample_id) AS samples FROM data_sources d JOIN samples s ON s.source_id = d.source_id "
                f"WHERE {cond} GROUP BY d.source_id ORDER BY d.name", params)]
            counts = con.execute(
                f"SELECT p.source_id, COALESCE(p.status, ?) AS status, COUNT(*) FROM patients p "
                f"JOIN data_sources d ON d.source_id = p.source_id "
                f"WHERE {cond} AND EXISTS (SELECT 1 FROM samples s WHERE s.source_id = p.source_id "
                f"AND s.patient_id = p.patient_id) GROUP BY 1, 2", [NOT_PROVIDED] + params).fetchall()
        by_source = {}
        for sid, status, n in counts:
            by_source.setdefault(sid, {})[status] = n
        for r in rows:
            sc = by_source.get(r["source_id"], {})
            r["status_counts"] = {s: sc.get(s, 0) for s in STATUS_VALUES + [NOT_PROVIDED]}
            del r["source_id"]
        return rows

    @app.get("/api/samples", tags=["data"])
    def list_samples(
        user=Depends(data_user),
        q: str = Query("", description="Search patient ID, top gene, disease gene, annotation, analysis name"),
        source: str = Query("", description="Data source name"),
        status: str = Query("", description=f"One of {STATUS_VALUES + [NOT_PROVIDED]}"),
        systems: str = Query("", description="Organ-system keys, comma-separated: samples with HPO terms in all of them"),
        gene: str = Query("", max_length=64, description="Gene symbol (exact, any case): samples with this gene "
                                                         "among their candidates, with its best rank"),
        sort: str = Query("patient_id", description=f"One of {list(SORTABLE)} (gene_rank needs gene)"),
        order: str = Query("asc", pattern="^(asc|desc)$"),
        page: int = Query(1, ge=1),
        page_size: int = Query(50, ge=1, le=PAGE_SIZE_MAX),
    ):
        # Filters are written on samples alone (patient fields through subqueries), so counting and
        # paging stay fast at 100k+ samples: no join unless the sort needs one.
        cond, params = visible(user, "s")
        where = [cond]
        if q.strip():
            term = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            fields = ["s.patient_id", "s.top_gene", "s.annotation", "s.analysis_name"]
            where.append("(" + " OR ".join(f"{f} LIKE ? ESCAPE '\\'" for f in fields)
                         + " OR (s.source_id, s.patient_id) IN (SELECT source_id, patient_id FROM patients "
                           "WHERE disease_gene LIKE ? ESCAPE '\\'))")
            params += [term] * (len(fields) + 1)
        if source:
            where.append("s.source_id = (SELECT source_id FROM data_sources WHERE name = ?)")
            params.append(source)
        if status == NOT_PROVIDED:
            # Every sample has its patient row: no ground truth = not among the patients that have a status
            where.append("(s.source_id, s.patient_id) NOT IN "
                         "(SELECT source_id, patient_id FROM patients WHERE status IS NOT NULL)")
        elif status:
            where.append("(s.source_id, s.patient_id) IN (SELECT source_id, patient_id FROM patients WHERE status = ?)")
            params.append(status)
        keys = sorted({k.strip() for k in systems.split(",") if k.strip()})
        if any(not SYSTEM_KEY.match(k) for k in keys) or len(keys) > 32:
            raise HTTPException(400, "systems: comma-separated organ-system keys")
        gene = gene.strip()
        if keys and gene:
            # The gene index already narrows the rows: check each of them
            where += ["EXISTS (SELECT 1 FROM sample_systems ss WHERE ss.sample_id = s.sample_id AND ss.system = ?)"] * len(keys)
            params += keys
        elif keys:
            where.append("s.sample_id IN (" + " INTERSECT ".join(
                ["SELECT sample_id FROM sample_systems WHERE system = ?"] * len(keys)) + ")")
            params += keys

        # Gene search: join the gene index (its parameter comes first, in the FROM clause)
        count_from, from_params = "FROM samples s", []
        if gene:
            count_from += " JOIN sample_genes g ON g.sample_id = s.sample_id AND g.gene = ?"
            from_params = [gene]
        if sort == "gene_rank" and not gene:
            sort = "patient_id"
        page_from = count_from + " JOIN data_sources d ON d.source_id = s.source_id"
        if sort in ("status", "disease_gene"):
            page_from += " JOIN patients p ON p.source_id = s.source_id AND p.patient_id = s.patient_id"
        where_sql = " AND ".join(where)
        direction = "DESC" if order == "desc" else "ASC"
        order_sql = f"{SORTABLE.get(sort, 's.patient_id')} {direction}, d.name, s.patient_id, s.replicate"
        gene_cols = ", g.gene AS gene, g.best_rank AS gene_rank, g.n_rows AS gene_rows" if gene else ""

        with db() as con:
            total = con.execute(f"SELECT COUNT(*) {count_from} WHERE {where_sql}", from_params + params).fetchone()[0]
            # Sort and page on IDs first; the full columns are read for this page only
            page_rows = con.execute(
                f"SELECT s.sample_id{gene_cols} {page_from} WHERE {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?",
                from_params + params + [page_size, (page - 1) * page_size]).fetchall()
            ids = [r["sample_id"] for r in page_rows]
            rows = _page_rows(con, ids, *visible(user, "s"))
        if gene:
            hits = {g["sample_id"]: g for g in page_rows}
            for r in rows:
                g = hits[r["sample_id"]]
                r.update(gene=g["gene"], gene_rank=g["gene_rank"], gene_rows=g["gene_rows"])
        return {"total": total, "page": page, "page_size": page_size, "rows": rows}

    def _page_rows(con, ids, cond, params):
        """Full rows for these sample IDs (in this order), with sex, HPO term count and organ systems."""
        if not ids:
            return []
        marks = ", ".join("?" * len(ids))
        by_id = {r["sample_id"]: dict(r) for r in con.execute(
            f"SELECT {_SAMPLE_COLUMNS} {_SAMPLE_FROM} WHERE s.sample_id IN ({marks}) AND {cond}", ids + params)}
        n_hpo = dict(con.execute(
            f"SELECT sample_id, COUNT(*) FROM sample_hpo WHERE sample_id IN ({marks}) GROUP BY sample_id", ids).fetchall())
        systems = {}
        for sample_id, system, name in con.execute(
                f"SELECT sh.sample_id, ts.system, COALESCE(sh.name, t.name, sh.hpo_id) FROM sample_hpo sh "
                f"JOIN hpo_term_systems ts ON ts.hpo_id = sh.hpo_id LEFT JOIN hpo_terms t ON t.hpo_id = sh.hpo_id "
                f"WHERE sh.sample_id IN ({marks}) ORDER BY sh.sample_id, sh.position", ids):
            systems.setdefault(sample_id, {}).setdefault(system, []).append(name)
        rows = []
        for i in ids:
            if i in by_id:
                r = by_id[i]
                r["n_hpo"] = n_hpo.get(i, 0)
                r["systems"] = systems.get(i, {})      # organ system -> names of the sample's terms in it
                rows.append(r)
        return rows

    def find_sample(con, user, sample_id):
        cond, params = visible(user, "s")
        row = con.execute(f"SELECT {_SAMPLE_COLUMNS}, s.json_path, s.source_file, s.source_id "
                          f"{_SAMPLE_FROM} WHERE s.sample_id = ? AND {cond}", [sample_id] + params).fetchone()
        if row is None:
            raise HTTPException(404, f"Sample {sample_id} not found")
        return dict(row)

    @app.get("/api/samples/{sample_id}", tags=["data"])
    def sample(sample_id: int, user=Depends(data_user)):
        """One sample, its patient's ground truth, its HPO terms (with organ systems), and all
        replicates of that patient."""
        with db() as con:
            s = find_sample(con, user, sample_id)
            replicates = [dict(r) for r in con.execute(
                "SELECT sample_id, replicate, analysis_name, annotation, top_gene, top_hgvsp, created_at "
                "FROM samples WHERE source_id = ? AND patient_id = ? ORDER BY replicate",
                (s["source_id"], s["patient_id"]))]
            s["phenotype"] = _phenotype_payload(con, sample_id)
        for k in ("json_path", "source_id"):
            s.pop(k)
        if not user["is_admin"]:
            s.pop("source_file")        # server file paths are for admins only
        return {"sample": s, "replicates": replicates}

    @app.get("/api/samples/{sample_id}/variants", tags=["data"])
    def variants(sample_id: int, user=Depends(data_user)):
        """The RareCollab result: {"columns": [...], "data": [[...], ...]}, rows in final rank order."""
        with db() as con:
            s = find_sample(con, user, sample_id)
        path = (out_dir / (s["json_path"] or "")).resolve()
        if out_dir not in path.parents or not path.is_file():
            raise HTTPException(404, f"Result file missing for sample {sample_id}; run CheckPortal")
        return FileResponse(path, media_type="application/json")

    @app.get("/api/organ-systems", tags=["data"])
    def organ_systems(user=Depends(current_user)):
        """Organ systems in display order, and the HPO release they were mapped with."""
        with db() as con:
            return _organ_systems(con)

    @app.get("/api/layout", tags=["data"])
    def layout(user=Depends(current_user)):
        """How result columns are grouped and labelled on the variant page (see columns.py)."""
        return column_layout()

    # ---- Reference data: patient-independent, read live from the dependence folder (reference.py) ----
    @app.get("/api/reference/variant", tags=["reference"])
    def reference_variant(
        user=Depends(data_user),
        build: str = Query(..., max_length=16, description="Genome build of the sample: GRCh37 or GRCh38"),
        variant: str = Query(..., max_length=2100, description="chrom_pos_ref_alt, as in RareCollab's varId"),
    ):
        """gnomAD exome and genome frequencies of one variant, with the release of each."""
        try:
            return _gnomad_variant(dependence_dir, build, variant)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.get("/api/reference/gene", tags=["reference"])
    def reference_gene(user=Depends(data_user), symbol: str = Query(..., max_length=64)):
        """gnomAD constraint of one gene: observed and expected variants, o/e with its 90% CI, Z, pLI."""
        try:
            return _gene_constraint(dependence_dir, symbol)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.get("/api/health", tags=["status"])
    def health():
        return {"status": "ok", "version": __version__, "schema_version": SCHEMA_VERSION}

    # ---- Web front end: files from web/; any other path gets index.html (client-side routing) ----
    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        f = (WEB_DIR / path).resolve()
        if path and f.is_file() and WEB_DIR.resolve() in f.parents:
            return FileResponse(f, headers={"Cache-Control": "no-cache"})   # revalidate, so a rebuilt front end shows on reload
        return FileResponse(WEB_DIR / "index.html", media_type="text/html", headers={"Cache-Control": "no-cache"})

    return app


def ServePortal(db_path, out_dir, host="127.0.0.1", port=8000, session_hours=12, dependence_dir=None):
    """Start the web portal for a DB + JSON folder (blocks until stopped).

    host="127.0.0.1" (default) accepts connections from the same machine only; reach it through
    an SSH tunnel. Logins last session_hours. dependence_dir: the dependence folder; the variant
    page reads gnomAD from its gnomad/ subfolder while the server runs (see reference.py).
    """
    try:
        import uvicorn
    except ImportError as e:
        raise ImportError("ServePortal needs fastapi and uvicorn: pip install fastapi uvicorn") from e

    db_path, out_dir = Path(db_path), Path(out_dir)
    if not out_dir.is_dir():
        raise FileNotFoundError(f"JSON folder not found: {out_dir}")
    con = _open_db(db_path)          # must exist; upgrades the schema if needed
    try:
        n_admins = con.execute("SELECT COUNT(*) FROM users WHERE is_admin = 1 AND is_active = 1").fetchone()[0]
        n_systems = con.execute("SELECT COUNT(*) FROM organ_systems").fetchone()[0]
    finally:
        con.close()
    if n_admins == 0:
        print("[WARNING] No admin account yet. Create one with "
              "RareCollabViewer.AddUser(db_path, '<name>', admin=True)")
    if not n_systems:
        print("[NOTE] Organ systems not loaded: phenotype icons stay empty until you run "
              "LoadOrganSystems(db_path, dependence_dir).")
    if dependence_dir is None:
        print("[NOTE] No dependence folder given: gnomAD blocks on the variant page say 'not available' "
              "(rcviewer serve --dependence DIR).")
    elif not (Path(dependence_dir) / "gnomad").is_dir():
        print(f"[WARNING] {Path(dependence_dir) / 'gnomad'} not found: gnomAD blocks say 'not available'.")
    else:
        print("gnomAD files in " + str(Path(dependence_dir) / "gnomad") + ":\n  "
              + "\n  ".join(_reference_summary(dependence_dir)))
    if host not in ("127.0.0.1", "localhost"):
        print(f"[WARNING] host={host} accepts connections from other machines over plain HTTP. "
              f"Keep the default 127.0.0.1 and use an SSH tunnel.")

    print(f"Serving {db_path.name} at http://{host}:{port}  (API docs: /api/docs; Ctrl+C to stop)")
    uvicorn.run(create_app(db_path, out_dir, session_hours, dependence_dir), host=host, port=port, log_level="warning")

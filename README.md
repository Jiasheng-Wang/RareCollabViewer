# RareCollabViewer

Build and browse a per-patient portal of RareCollab results.

## Install

```bash
git clone <repo-url> && cd RareCollabViewer
pip install -e .
```

## Concepts

- **Data source**: a named collection of results, e.g. `UDN`, `VIP`, `UDN-labA`. Each has one genome build.
  Access will be granted per data source. Names can be changed later with `RenameSource`.
- **Patient**: identified by `patient_id` within a data source. The same ID in two data sources is two patients.
  Ground truth (status, disease gene, disease variant) belongs to the patient.
- **Sample**: one RareCollab result of a patient. A patient can have several (different DNA/RNA batches,
  RNA backgrounds, reruns); they are numbered `replicate` 1, 2, 3... in import order.
  A result whose file content is identical to one already stored for that patient is never imported twice.
- **Phenotype**: the sex and HPO terms a result was run with (RareCollab 3.0 writes them into
  `RareCollabViewerInput.csv`). They belong to the sample, so replicates may differ. Each HPO term is
  placed in organ systems by HPO's own hierarchy (see [Organ systems](#organ-systems)).

## Input tables

| Table | Columns | Used by |
|---|---|---|
| Sample table (from RareCollab) | `patient_id`, `output_path`, optional `analysis_name`, `sex`, `hpo_terms` | `BuildPortal` |
| Ground truth | `data_source`, `patient_id`, any of `status`, `disease_gene`, `disease_variant` | `UpdateDiagnosis` |
| Annotations | `data_source`, `patient_id`, `replicate`, `annotation` | `AnnotateSamples` |
| Phenotypes | `data_source`, `patient_id`, optional `replicate`, `sex` and/or `hpo_terms` | `UpdatePhenotype` |

CSV or TSV (`.tsv` / `.txt`). Errors report file line numbers (header = line 1).

Ground truth rules: columns absent from the table are left unchanged; blank `disease_gene` /
`disease_variant` are stored as empty; blank `status` becomes `Solved` if a gene or variant is given,
otherwise `Unsolved`. Allowed status values: `Solved`, `Unsolved`, `Candidates`, `Unknown`.
Patients never given ground truth have no status (shown as "Not provided").

Phenotype rules: `sex` is `male`, `female` or `unknown` (blank = not given); `hpo_terms` is
`HP:0001250|Seizure; HP:0000256|Macrocephaly` (names optional). `BuildPortal` takes both from the
sample table; when the same result is imported again with a different sex or terms, they are
updated (`[UPDATED]` in the log). A table without these columns (before RareCollab 3.0) leaves them
alone. In an `UpdatePhenotype` table a blank `replicate` means every replicate of the patient, and a
blank cell in a `sex` / `hpo_terms` column clears it.

## Usage

```python
import RareCollabViewer as rcv

rcv.ReadSampleTable("RareCollabViewerInput.csv")                     # validate only
rcv.BuildPortal("RareCollabViewerInput.csv", "UDN", "portal.db", "json_output",
                genome_build="GRCh38")                                # new data source
rcv.BuildPortal("more_samples.csv", "UDN", "portal.db", "json_output")  # merge into UDN
rcv.LoadOrganSystems("portal.db", "/path/to/dependence")             # once per DB and per HPO release
rcv.UpdateDiagnosis("ground_truth.csv", "portal.db")
rcv.AnnotateSamples("annotations.csv", "portal.db")
rcv.UpdatePhenotype("phenotypes.csv", "portal.db")                  # fix sex / HPO terms by hand
rcv.RenameSource("portal.db", "UDN", "UDN-labA")
rcv.ClearSource("portal.db", "json_output", "UDN")                  # report what would be deleted
rcv.ClearSource("portal.db", "json_output", "UDN", confirm=True)    # delete the data source completely
rcv.ExportDiagnosis("portal.db", "ground_truth_backup.csv")          # same format as the input
rcv.ExportAnnotations("portal.db", "annotations_backup.csv")
rcv.ExportPhenotype("portal.db", "phenotypes_backup.csv")
rcv.CheckPortal("portal.db", "json_output")                          # summary + DB/JSON consistency
```

Command line:

```bash
rcviewer build --samples RareCollabViewerInput.csv --source UDN --genome GRCh38 --db portal.db --out json_output
rcviewer organ-systems --dir /path/to/dependence --db portal.db
rcviewer diagnosis --table ground_truth.csv --db portal.db
rcviewer annotate --table annotations.csv --db portal.db
rcviewer phenotype --table phenotypes.csv --db portal.db
rcviewer export diagnosis --db portal.db --to ground_truth_backup.csv [--source UDN]   # or: annotations, phenotype
rcviewer rename-source UDN UDN-labA --db portal.db
rcviewer clear-source UDN --db portal.db --out json_output [--yes]
rcviewer check --db portal.db --out json_output [--delete-missing]
```

## Output layout

```
portal.db                    data_sources, patients, samples (+ sex), sample_hpo (HPO terms), sample_genes
                             (every candidate gene with its best rank), organ-system tables, accounts
json_output/0001/<sample_id>.json  one RareCollab result per file (1000 per sub-folder), rows in RareCollab's final order
```

The JSON files do not contain the data source name, so renaming a data source never touches them.

## Organ systems

Each HPO term is placed in organ systems (Nervous system, Eye, Heart & vessels, ... 17 in all) by
HPO's own hierarchy: the top-level branches under *Phenotypic abnormality* (HP:0000118), grouped as
in `GROUPS` below. A term can be in several systems; a phenotypic abnormality in none of them goes to
"Other"; terms outside it (onset, inheritance) get none. The sample list shows 16 icons (all but
"Other"); the sample page shows all 17 with the terms under each.

The term table is data, not code, so it lives in a **dependence folder outside the repo** (never
commit it). Make it once per HPO release with the cell below (use RareCollab's own `hp.obo`, so the
terms in the results match), then load it into each portal DB:

```python
rcv.LoadOrganSystems("portal.db", "/path/to/dependence")
```

Loading again (e.g. after a new HPO release) replaces the table and recomputes every sample. Until
it is loaded, samples keep their HPO terms but show no organ systems. Only this call reads the
folder: importing and the web portal use the copy in the DB. `CheckPortal` reports which release
is loaded and any HPO IDs in samples that it does not contain.

<details>
<summary>Cell: make the dependence folder from hp.obo</summary>

```python
# ==== Make the organ-system table (dependence folder) from an HPO release (hp.obo). ====
# Run once per HPO release, then load it into the portal DB with rcv.LoadOrganSystems(DB, OUT_DIR).
# Writes into OUT_DIR:
#   organ_systems.tsv            the organ-system groups (from GROUPS below)
#   hpo_organ_systems.tsv        every HPO term -> name and organ systems; alt ids and obsolete
#                                terms follow the term that replaced them
#   hpo_organ_systems.meta.json  which HPO release, and when the files were made
import csv
import json
from collections import Counter
from datetime import datetime
from pathlib import Path

HP_OBO  = Path("/path/to/RareCollab-data-dependencies/rarecollab/hp.obo")   # the release RareCollab uses
OUT_DIR = Path("/path/to/dependence")      # outside the repo: data, not code (never commit it)

ROOT = "HP:0000118"    # Phenotypic abnormality
# (key, label, shown in the sample list, HPO branches). A term is in a group when it is one of the
# group's branches or lies below one; a term can be in several groups. A phenotypic abnormality in
# none of them goes to "other". Terms outside Phenotypic abnormality (onset, inheritance, ...) get none.
GROUPS = [
    ("head_neck",     "Head & neck",                  True,  ["HP:0000152"]),
    ("eye",           "Eye",                          True,  ["HP:0000478"]),
    ("ear",           "Ear",                          True,  ["HP:0000598"]),
    ("nervous",       "Nervous system",               True,  ["HP:0000707"]),
    ("heart",         "Heart & vessels",              True,  ["HP:0001626"]),
    ("respiratory",   "Respiratory",                  True,  ["HP:0002086", "HP:0045027"]),
    ("digestive",     "Digestive",                    True,  ["HP:0025031"]),
    ("genitourinary", "Kidney & genitourinary",       True,  ["HP:0000119"]),
    ("limbs",         "Limbs",                        True,  ["HP:0040064"]),
    ("skeletal",      "Skeletal & connective tissue", True,  ["HP:0000924", "HP:0011843", "HP:0003549"]),
    ("muscle",        "Muscular",                     True,  ["HP:0003011"]),
    ("skin",          "Skin, hair & nails",           True,  ["HP:0001574"]),
    ("endocrine",     "Endocrine",                    True,  ["HP:0000818"]),
    ("blood_immune",  "Blood & immune",               True,  ["HP:0001871", "HP:0002715"]),
    ("metabolism",    "Metabolism",                   True,  ["HP:0001939"]),
    ("growth",        "Growth",                       True,  ["HP:0001507"]),
    ("other",         "Other",                        False, []),
]


def read_obo(path):
    """{term id: {...}} from an OBO file, plus the release (data-version)."""
    terms, cur, version = {}, None, ""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if line.startswith("data-version:"):
                version = line.split(":", 1)[1].strip()
            if line.startswith("["):
                cur = ({"name": "", "is_a": [], "alt_id": [], "obsolete": False, "replaced_by": []}
                       if line == "[Term]" else None)
                continue
            if cur is None or ": " not in line:
                continue
            key, value = line.split(": ", 1)
            value = value.strip()
            if key == "id":
                cur["id"] = value
                terms[value] = cur
            elif key == "name":
                cur["name"] = value
            elif key == "is_a":
                cur["is_a"].append(value.split(" ! ")[0].split(" {")[0].strip())
            elif key == "alt_id":
                cur["alt_id"].append(value)
            elif key == "is_obsolete":
                cur["obsolete"] = value == "true"
            elif key == "replaced_by":
                cur["replaced_by"].append(value)
    return terms, version


terms, version = read_obo(HP_OBO)
print(f"{HP_OBO}: {len(terms)} terms, release {version or '(no data-version line)'}")

_ancestors = {}
def ancestors(tid):
    """All is_a ancestors of a term (memoized)."""
    if tid not in _ancestors:
        seen, stack = set(), list(terms[tid]["is_a"])
        while stack:
            p = stack.pop()
            if p in seen or p not in terms:
                continue
            seen.add(p)
            stack.extend(terms[p]["is_a"])
        _ancestors[tid] = seen
    return _ancestors[tid]

# ---- Check GROUPS against this release before writing anything ----
keys = [g[0] for g in GROUPS]
assert len(keys) == len(set(keys)), "duplicate group key"
assert keys[-1] == "other", "'other' must be the last group"
problems = []
for key, _, _, branches in GROUPS:
    for b in branches:
        if b not in terms:
            problems.append(f"{key}: {b} is not in this hp.obo")
        elif terms[b]["obsolete"]:
            problems.append(f"{key}: {b} ({terms[b]['name']}) is obsolete in this release")
        elif ROOT not in ancestors(b):
            problems.append(f"{key}: {b} ({terms[b]['name']}) is not under Phenotypic abnormality")
if ROOT not in terms:
    problems.append(f"{ROOT} (Phenotypic abnormality) is not in this hp.obo")
if problems:
    raise ValueError("GROUPS does not fit this HPO release:\n  " + "\n  ".join(problems))

branch_group = {b: key for key, _, _, branches in GROUPS for b in branches}
def systems_of(tid):
    up = ancestors(tid) | {tid}
    if ROOT not in up:
        return []
    found = {branch_group[b] for b in up if b in branch_group}
    return [k for k in keys if k in found] or ["other"]

# ---- One row per id: current terms, their alt ids, obsolete terms ----
rows, n_alt, n_obsolete = [], 0, 0
for tid, t in sorted(terms.items()):
    if not tid.startswith("HP:"):
        continue
    if not t["obsolete"]:
        sys_ = systems_of(tid)
        rows.append((tid, t["name"], ";".join(sys_), tid, "current"))
        for alt in t["alt_id"]:
            if alt not in terms:
                rows.append((alt, t["name"], ";".join(sys_), tid, "alt_id"))
                n_alt += 1
    else:
        n_obsolete += 1
        rep = next((r for r in t["replaced_by"] if r in terms and not terms[r]["obsolete"]), None)
        rows.append((tid, t["name"], ";".join(systems_of(rep)) if rep else "", rep or "", "obsolete"))

OUT_DIR.mkdir(parents=True, exist_ok=True)
with open(OUT_DIR / "organ_systems.tsv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f, delimiter="\t", lineterminator="\n")
    w.writerow(["key", "label", "position", "in_list", "hpo_branches"])
    for pos, (key, label, in_list, branches) in enumerate(GROUPS, 1):
        w.writerow([key, label, pos, int(in_list), ";".join(branches)])
with open(OUT_DIR / "hpo_organ_systems.tsv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f, delimiter="\t", lineterminator="\n")
    w.writerow(["hpo_id", "name", "systems", "resolves_to", "status"])
    w.writerows(rows)
current = [r for r in rows if r[4] == "current"]
meta = {"hpo_data_version": version, "hp_obo": str(HP_OBO.resolve()),
        "generated": datetime.now().isoformat(timespec="seconds"),
        "terms": len(current), "alt_ids": n_alt, "obsolete": n_obsolete, "groups": len(GROUPS)}
(OUT_DIR / "hpo_organ_systems.meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")

# ---- Summary ----
pheno = [r for r in current if r[2]]
per_group = Counter(s for r in pheno for s in r[2].split(";"))
n_groups = Counter(len(r[2].split(";")) for r in pheno)
print(f"Wrote {OUT_DIR}/organ_systems.tsv, hpo_organ_systems.tsv ({len(rows)} rows), hpo_organ_systems.meta.json")
print(f"{len(pheno)} phenotypic-abnormality terms; terms per number of groups: {dict(sorted(n_groups.items()))}; "
      f"{len(current) - len(pheno)} other terms (onset, inheritance, ...) belong to no group")
for key, label, in_list, _ in GROUPS:
    print(f"  {label:<30} {per_group[key]:>6}{'' if in_list else '   (sample page only)'}")
```

</details>

## Keeping the DB safe

Ground truth and annotations are entered by hand. Keep the input tables, or export them with
`ExportDiagnosis` / `ExportAnnotations` (and `ExportPhenotype` if you corrected phenotypes by hand):
with the sample tables plus these tables, the whole portal can be rebuilt from scratch.

The schema version is stored in the DB (`PRAGMA user_version`). When a newer RareCollabViewer opens
an older DB it upgrades it in place and first saves a copy as `portal.db.bak-v<old version>`.
After upgrading a DB made before 0.6, run `CheckPortal` once: it builds the gene index of the
samples already there (for the gene search). Their sex and HPO terms come from importing the
RareCollab 3.0 sample table again, or from `UpdatePhenotype`.

## Accounts (admin)

Accounts are created by an admin; there is no self sign-up and no email. Each new or reset
account gets a temporary password that must be changed at first login (at least 6 characters).
Admins see every data source; other users see only the data sources granted to them, and a data
source with no samples is never shown.

```python
rcv.AddUser("portal.db", "jiasheng", admin=True)        # prints the temporary password
rcv.AddUser("portal.db", "alice")
rcv.GrantSources("portal.db", "alice", ["UDN", "VIP"])
rcv.RevokeSources("portal.db", "alice", "VIP")
rcv.ResetPassword("portal.db", "alice")                  # new temporary password, logs her out
rcv.SetUserActive("portal.db", "alice", False)           # disable (and log out); True re-enables
rcv.DeleteUser("portal.db", "alice")                     # delete with grants and logins; cannot be undone
rcv.ListUsers("portal.db")
```

```bash
rcviewer user add alice --db portal.db [--admin]
rcviewer user grant alice UDN VIP --db portal.db
rcviewer user revoke alice VIP --db portal.db
rcviewer user reset-password alice --db portal.db
rcviewer user disable alice --db portal.db        # or: enable
rcviewer user delete alice --db portal.db
rcviewer user list --db portal.db
```

Changes take effect immediately, also for users who are logged in. Grants follow a data source
when it is renamed. Five failed logins in a row lock that username for 15 minutes.

## gnomAD

The variant page shows gnomAD for the variant (exomes and genomes side by side, each with its
release, plus their total when both come from the same release, as on the gnomAD site; on GRCh38
they don't, and a line under the table says so; filters,
allele count and number, frequency, popmax, homozygotes, the breakdown by genetic ancestry and
sex) and for its gene (the constraint table). These are reference data, not
patient data, so they live in the **dependence folder**, outside the repo, under fixed names:

```
dependence/gnomad/
    hg19/genomes.tsv.gz (+ .tbi)    gnomAD v2.1             one row per variant, bgzipped and
    hg19/exomes.tsv.gz  (+ .tbi)    gnomAD v2.1             tabix-indexed, chromosomes without "chr"
    hg38/genomes.tsv.gz (+ .tbi)    gnomAD v3.1.2
    hg38/exomes.tsv.gz  (+ .tbi)    gnomAD v2.1.1 (GRCh38 liftover)
    constraint.tsv                  gnomAD v2.1.1 lof_metrics.by_gene (both builds)
    versions.tsv                    file, build, data, version, source, built: the labels on the page
```

These are the releases RareCollab uses. The four tables are made by `gnomad_build.py` (it
downloads gnomAD's per-chromosome VCFs, keeps the columns the page shows and writes the folder
above); `constraint.tsv` is RareCollab's `gnomad.v2.1.1.lof_metrics.by_gene.txt`, copied. The sample's
genome build (from its data source) picks hg19 or hg38.

The server reads these files while it runs (`reference.py`, with a small tabix reader in
`tabix.py`; no pysam needed). Replacing a file with a new release, under the same name, shows up on
the next page load without a restart; update `versions.tsv` with it so the page names the new
release. A missing file only makes its block say "not available". The browser never contacts
gnomAD or any other outside site on its own: the links beside the tables (gnomAD, ClinVar, UCSC and
All of Us for the variant; gnomAD, OMIM, ClinVar and GeneCards for the gene; dbSNP for an rsID) open
only when clicked, in a new tab without a referrer (`frontend/src/app/core/links.ts`).

## Web portal

```bash
rcviewer serve --db portal.db --out json_output [--dependence /path/to/dependence] [--port 8000] [--session-hours 12]
```

With `--dependence`, the variant page shows gnomAD from the folder's `gnomad/` subfolder (see
[gnomAD](#gnomad)); without it, those blocks say "not available".

The server listens on 127.0.0.1 (this machine only). From a laptop, open an SSH tunnel to the
node running it and browse to http://localhost:8000 :

```bash
ssh -J <user>@skyriver.nri.bcm.edu -L 8000:localhost:8000 <user>@droidnode002
```

Other users logged in to the same node can also reach the port, which is why every page and API
call requires a login. Every search, including the gene search, only ever returns samples from the
data sources granted to the user. Interactive API docs (log in there with `POST /api/login`): /api/docs

| Endpoint | |
|---|---|
| `POST /api/login`, `POST /api/logout`, `GET /api/me`, `POST /api/password` | account |
| `GET /api/sources` | visible data sources with patient/sample/status counts |
| `GET /api/samples?q=&source=&status=&systems=&gene=&sort=&order=&page=&page_size=` | sample list; `systems`: organ-system keys (all must match); `gene`: samples with this gene among their candidates, with its rank |
| `GET /api/samples/{sample_id}` | one sample, its patient's ground truth, its HPO terms with organ systems, all replicates of that patient |
| `GET /api/samples/{sample_id}/variants` | the RareCollab result (`columns` + `data`, rows in final rank order) |
| `GET /api/organ-systems` | organ systems in display order and the HPO release they were mapped with |
| `GET /api/layout` | how result columns are grouped and labelled, label meanings, Family block texts (`columns.py`) |
| `GET /api/reference/variant?build=&variant=` | gnomAD exome and genome frequencies of one variant (`variant`: chrom_pos_ref_alt as in varId), with each release |
| `GET /api/reference/gene?symbol=` | gnomAD constraint of one gene |
| `GET /api/health` | version check, no login needed |

### Keeping it running on skyriver

`deploy/serve_portal.sbatch` runs the server on droidnode002 (debugq) for about 6 hours and
queues the next job to start when it ends. Edit the settings at the top (conda env, DB, JSON
folder, dependence folder, port), then:

```bash
sbatch deploy/serve_portal.sbatch     # start
squeue -n rcviewer                    # status
scancel -n rcviewer                   # stop (cancels the running and the queued job)
```

Logins are stored in the DB, so they survive the restarts.

## Web front end

The site is an Angular app. Its source is in `frontend/`; `ng build` writes the finished site into
`RareCollabViewer/web/`, which `rcviewer serve` hands out. The built files are committed, so
installing or running the package never needs Node.js; only changing the site does.

```bash
conda install -c conda-forge "nodejs>=24.15,<25"   # once (Angular 22 needs Node ^22.22.3, ^24.15 or >=26)
cd frontend
npm ci                  # once, and after package-lock.json changes
npm run build           # production build -> ../RareCollabViewer/web (commit this)
npm run watch           # while editing: rebuilds on every save, then reload the browser
```

With an editable install (`pip install -e .`) a running server picks up a rebuilt site straight
away; no restart. Run `npm run build` again before committing, since `watch` writes an unminified
development build.

| Path | |
|---|---|
| `src/styles.css` | colors (light and dark), fonts, buttons, form fields |
| `src/app/core/` | API calls, sign-in state and route guards, theme, reading results (`variants.ts`, `family.ts`) |
| `src/app/core/organ-icons.ts` | the 17 organ-system icons |
| `src/app/shared/helix.ts` | the animated DNA helix (landing and sign-in pages) |
| `src/app/pages/` | landing, sign-in, change password, signed-in layout, overview, samples, report (`report/`: candidates, variant page, Family block, gnomAD blocks, phenotype panel) |

Fonts (IBM Plex) are bundled into the build, so the site makes no requests outside the server.

"""Command line interface: rcviewer build | organ-systems | diagnosis | annotate | phenotype | export |
rename-source | clear-source | check | user | serve"""
import argparse
import sys

from . import __version__
from .phenotype import LoadOrganSystems
from .portal import (AnnotateSamples, BuildPortal, CheckPortal, ClearSource, ExportAnnotations, ExportDiagnosis,
                     ExportPhenotype, RenameSource, UpdateDiagnosis, UpdatePhenotype)
from .server import ServePortal
from .users import AddUser, DeleteUser, GrantSources, ListUsers, ResetPassword, RevokeSources, SetUserActive


def main(argv=None):
    parser = argparse.ArgumentParser(prog="rcviewer", description="RareCollab result portal tools")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("build", help="Import a RareCollab sample table into a data source")
    p.add_argument("--samples", required=True,
                   help="Sample table (CSV/TSV): patient_id, output_path [, analysis_name, sex, hpo_terms]")
    p.add_argument("--source", required=True, help="Data source name, e.g. UDN")
    p.add_argument("--genome", help="Genome build; required for a new data source (GRCh38, GRCh37, hg38, hg19)")
    p.add_argument("--db", required=True, help="Portal SQLite DB (created if missing)")
    p.add_argument("--out", required=True, help="Folder for JSON files")

    p = sub.add_parser("organ-systems", help="Load the HPO term -> organ system table into the DB")
    p.add_argument("--dir", required=True,
                   help="Dependence folder with organ_systems.tsv and hpo_organ_systems.tsv (see README)")
    p.add_argument("--db", required=True)

    p = sub.add_parser("diagnosis", help="Update ground truth from a table")
    p.add_argument("--table", required=True,
                   help="CSV/TSV: data_source, patient_id [, status, disease_gene, disease_variant]")
    p.add_argument("--db", required=True)

    p = sub.add_parser("annotate", help="Update sample annotations from a table")
    p.add_argument("--table", required=True, help="CSV/TSV: data_source, patient_id, replicate, annotation")
    p.add_argument("--db", required=True)

    p = sub.add_parser("phenotype", help="Update sample sex / HPO terms from a table")
    p.add_argument("--table", required=True,
                   help="CSV/TSV: data_source, patient_id [, replicate], sex and/or hpo_terms")
    p.add_argument("--db", required=True)

    p = sub.add_parser("export", help="Export ground truth, annotations or phenotypes as a table")
    p.add_argument("what", choices=["diagnosis", "annotations", "phenotype"])
    p.add_argument("--db", required=True)
    p.add_argument("--to", required=True, help="Output CSV/TSV")
    p.add_argument("--source", help="Only this data source")

    p = sub.add_parser("rename-source", help="Rename a data source")
    p.add_argument("old")
    p.add_argument("new")
    p.add_argument("--db", required=True)

    p = sub.add_parser("clear-source", help="Delete a data source completely (samples, JSON files, ground truth, "
                                            "annotations, phenotypes, user access)")
    p.add_argument("source")
    p.add_argument("--db", required=True)
    p.add_argument("--out", required=True, help="Folder for JSON files")
    p.add_argument("--yes", action="store_true", help="Really delete; without it, only report what would be deleted")

    p = sub.add_parser("check", help="Summarize the DB and check that every sample has its JSON file")
    p.add_argument("--db", required=True)
    p.add_argument("--out", required=True, help="Folder for JSON files")
    p.add_argument("--delete-missing", action="store_true", help="Delete samples whose JSON file is missing")

    p = sub.add_parser("user", help="Manage portal accounts (admin)")
    p.add_argument("action", choices=["add", "reset-password", "grant", "revoke", "disable", "enable", "delete", "list"])
    p.add_argument("username", nargs="?")
    p.add_argument("sources", nargs="*", help="Data source names (grant / revoke)")
    p.add_argument("--admin", action="store_true", help="With 'add': create an admin account")
    p.add_argument("--db", required=True)

    p = sub.add_parser("serve", help="Start the web portal")
    p.add_argument("--db", required=True)
    p.add_argument("--out", required=True, help="Folder for JSON files")
    p.add_argument("--host", default="127.0.0.1", help="Default 127.0.0.1: this machine only (use an SSH tunnel)")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--session-hours", type=int, default=12, help="How long a login lasts (default 12)")
    p.add_argument("--dependence", help="Dependence folder: gnomAD is read from its gnomad/ subfolder")

    args = parser.parse_args(argv)
    try:
        if args.command == "build":
            result = BuildPortal(args.samples, args.source, args.db, args.out, genome_build=args.genome)
            return 1 if result["failed"] else 0
        if args.command == "organ-systems":
            LoadOrganSystems(args.db, args.dir)
        elif args.command == "diagnosis":
            UpdateDiagnosis(args.table, args.db)
        elif args.command == "annotate":
            AnnotateSamples(args.table, args.db)
        elif args.command == "phenotype":
            UpdatePhenotype(args.table, args.db)
        elif args.command == "export":
            fn = {"diagnosis": ExportDiagnosis, "annotations": ExportAnnotations,
                  "phenotype": ExportPhenotype}[args.what]
            fn(args.db, args.to, data_source=args.source)
        elif args.command == "rename-source":
            RenameSource(args.db, args.old, args.new)
        elif args.command == "clear-source":
            ClearSource(args.db, args.out, args.source, confirm=args.yes)
        elif args.command == "check":
            CheckPortal(args.db, args.out, delete_missing=args.delete_missing)
        elif args.command == "user":
            _user_command(args)
        else:
            ServePortal(args.db, args.out, host=args.host, port=args.port, session_hours=args.session_hours,
                        dependence_dir=args.dependence)
        return 0
    except (ValueError, FileNotFoundError, RuntimeError) as e:
        print(f"[ERROR] {e}", file=sys.stderr)
        return 1


def _user_command(args):
    if args.action == "list":
        print(ListUsers(args.db).to_string(index=False))
        return
    if not args.username:
        raise ValueError(f"'user {args.action}' needs a username")
    if args.action == "add":
        AddUser(args.db, args.username, admin=args.admin)
    elif args.action == "reset-password":
        ResetPassword(args.db, args.username)
    elif args.action in ("grant", "revoke"):
        if not args.sources:
            raise ValueError(f"'user {args.action}' needs one or more data source names")
        (GrantSources if args.action == "grant" else RevokeSources)(args.db, args.username, args.sources)
    elif args.action == "delete":
        DeleteUser(args.db, args.username)
    else:
        SetUserActive(args.db, args.username, args.action == "enable")


if __name__ == "__main__":
    sys.exit(main())

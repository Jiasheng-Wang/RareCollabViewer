"""Shared constants: table rules, allowed values, RareCollab columns used for the DB summary."""

# ---- Allowed values ----
STATUS_VALUES = ["Solved", "Unsolved", "Candidates", "Unknown"]
SEX_VALUES = ["male", "female", "unknown"]        # as written by RareCollab

# Accepted spellings -> canonical genome build name
GENOME_BUILDS = {
    "grch38": "GRCh38", "hg38": "GRCh38",
    "grch37": "GRCh37", "hg19": "GRCh37",
}

# Data source names appear in file names and URLs, so keep them simple: e.g. UDN, VIP, UDN-labA
SOURCE_NAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]*$"

# Cell values treated as empty (case-insensitive)
NULL_LIKE = {"", "null", "none", "na", "nan"}

# HPO term IDs: HP: + 7 digits
HPO_ID_PATTERN = r"^HP:\d{7}$"

# ---- Input tables ----
# Sample table produced by RareCollab (RareCollabViewerInput.csv; one row per RareCollab result).
# sex and hpo_terms ("HP:0001250|Seizure; HP:0000256|Macrocephaly") come with RareCollab 3.0 and later.
SAMPLE_REQUIRED = ["patient_id", "output_path"]
SAMPLE_OPTIONAL = ["analysis_name", "sex", "hpo_terms"]

# Ground truth table for UpdateDiagnosis (one row per patient)
DIAGNOSIS_REQUIRED = ["data_source", "patient_id"]
DIAGNOSIS_OPTIONAL = ["status", "disease_gene", "disease_variant"]

# Annotation table for AnnotateSamples (one row per sample)
ANNOTATION_REQUIRED = ["data_source", "patient_id", "replicate", "annotation"]

# Phenotype table for UpdatePhenotype (one row per sample; blank replicate = every replicate of the patient)
PHENOTYPE_REQUIRED = ["data_source", "patient_id"]
PHENOTYPE_OPTIONAL = ["replicate", "sex", "hpo_terms"]

# ---- RareCollab result columns stored in the DB for the sample list ----
# DB column -> RareCollab CSV column; taken from the first row (RareCollab's top candidate)
TOP_FIELDS = {"top_gene": "geneSymbol", "top_variant": "varId", "top_hgvsp": "HGVSp"}
# Every candidate gene of a sample and its best rank, for searching the cohort by gene
GENE_COLUMN = "geneSymbol"
RANK_COLUMN = "PairWiseEntityRank"

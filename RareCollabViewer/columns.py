"""How RareCollab result columns are shown on the variant detail page (served at /api/layout).

Same layout as RareCollab's own HTML reports (3.0). Edit here to drop, rename or regroup fields, or
to change the explanations shown on hover; the web front end reads this at run time, so no
front-end rebuild is needed.
"""

# LLM evidence modules, in display order:
# (title, category tag, short label for the candidate table, conclusion column, reasoning column,
#  [(extra column, label), ...])
EVIDENCE_MODULES = [
    ("Database",      "DNA",       "Database",    "Database_Conclusion",      "Database_Reasoning",      [("Database_Zygosity", "Database zygosity")]),
    ("In silico",     "DNA",       "In silico",   "Insilico_Conclusion",      "Insilico_Reasoning",      []),
    ("Gene level",    "RNA",       "RNA gene",    "RNA_GeneLevel_Conclusion", "RNA_GeneLevel_Reasoning", [("RNA_GeneLevel_Event", "Event")]),
    ("Variant level", "RNA",       "RNA variant", "RNA_VarLevel_Conclusion",  "RNA_VarLevel_Reasoning",  [("RNA_VarLevel_Event", "Event")]),
    ("HPO",           "Phenotype", "HPO",         "HPO_Conclusion",           "HPO_Reasoning",           []),
    ("OMIM",          "Phenotype", "OMIM",        "OMIM_Conclusion",          "OMIM_Reasoning",          []),
    ("Literature",    "Phenotype", "Literature",  "Literature_Conclusion",    "Literature_Reasoning",    []),
]

# Each agent's conclusion values, weakest to strongest (RareCollab README), shown on hover
_PHENO_SCALE = ["Not Fit", "Partial Fit", "Good Fit", "Stand-Alone Strong Evidence"]
_RNA_SCALE = ["No RNA Evidence", "Weak RNA Evidence", "Strong RNA Evidence"]
CONCLUSION_SCALES = {
    "Database_Conclusion": ["Against", "Neutral", "Supporting", "Convincing"],
    "Insilico_Conclusion": ["Weak", "Moderate", "Strong"],
    "HPO_Conclusion": _PHENO_SCALE, "OMIM_Conclusion": _PHENO_SCALE, "Literature_Conclusion": _PHENO_SCALE,
    "RNA_GeneLevel_Conclusion": _RNA_SCALE, "RNA_VarLevel_Conclusion": _RNA_SCALE,
}

# What an agent writes in place of a judgment (RareCollab 3.0), and what it means
NO_JUDGMENT = {
    "No ClinVar Record": "The variant is absent from ClinVar, so there was no submitter evidence to assess. "
                         "Common for rare variants, and not evidence against pathogenicity.",
    "Not Evaluated": "The data was there, but below the threshold for asking the model: in-silico reviews the "
                     "top 100 variants per sample by MoE rank; the RNA agent needs a splicing or expression "
                     "signal. A coverage limit, not a finding.",
    "Not Searched": "Outside this agent's remit by design: the Literature agent searches only genes with no HPO "
                    "phenotype annotation (candidate novel disease genes).",
    "No Information": "The source was consulted and held nothing for this gene.",
    "Not Provided": "The sample supplied no RNA, so no RNA assessment was possible.",
    "No RNA Results": "RNA was supplied, but this stage produced no results for it. FRASER and OUTRIDER need a "
                      "background cohort while ASE does not, so one level can have data when the other does not.",
    "Evaluation Failed": "Should have been evaluated and was not: the model call failed, or ClinVar has since "
                         "withdrawn the VariationID. Worth looking into; not a negative finding.",
}

# Key-value blocks after "Variant information" and before the evidence.
# Each field: (csv_column, display_label, kind, tooltip); kind: "text" | "int" | "num"
# collapse_if_empty: start folded, titled "<name> - No information", when every value is empty or 0
# family: drawn as the Family block (relatives' genotypes; RareCollab 3.0 trio annotation). It is
#   always shown, folded to one line when no relatives were supplied.
# gnomad_constraint: the gene's gnomAD constraint table (read from the dependence folder) is drawn
#   under this section's fields
DETAIL_SECTIONS = [
    {"name": "Gene information", "collapse_if_empty": False, "gnomad_constraint": True, "columns": [
        ("geneSymbol",           "Gene",    "text", None),
        ("gnomadGenePLI",        "pLI",     "num",  "gnomAD probability of LoF intolerance"),
        ("gnomadGeneOELof",      "LoF o/e", "num",  "gnomAD observed/expected LoF ratio"),
        ("gnomadGeneOELofUpper", "LOEUF",   "num",  "Upper bound of the LoF o/e 90% CI; lower = more constrained"),
    ]},
    {"name": "Family", "collapse_if_empty": True, "family": True, "columns": [
        ("trio_origin",     "Transmission",    "text", "Where the allele came from, as far as the relatives supplied can say"),
        ("mother_state",    "Mother",          "text", None),
        ("mother_GT",       "Mother genotype", "text", "Recoded against this variant: 0 reference, 1 this allele, x another allele"),
        ("mother_DP",       "Mother depth",    "int",  None),
        ("mother_AD",       "Mother ref,alt",  "text", "Reference,alternate read counts"),
        ("mother_affected", "Mother affected", "text", None),
        ("father_state",    "Father",          "text", None),
        ("father_GT",       "Father genotype", "text", "Recoded against this variant: 0 reference, 1 this allele, x another allele"),
        ("father_DP",       "Father depth",    "int",  None),
        ("father_AD",       "Father ref,alt",  "text", "Reference,alternate read counts"),
        ("father_affected", "Father affected", "text", None),
        ("sibling_sharing", "Siblings",        "text", "One per sibling supplied: whether they carry this allele and whether they are affected"),
        ("trio_note",       "Caveats",         "text", "Why this reading may be weaker than it looks"),
    ]},
    {"name": "RNA", "collapse_if_empty": True, "columns": [
        ("Outrider_pValue",                    "OUTRIDER p",                 "num",  None),
        ("Outrider_padjust",                   "OUTRIDER p adj",             "num",  None),
        ("Outrider_zScore",                    "OUTRIDER z",                 "num",  None),
        ("Outrider_l2f",                       "OUTRIDER log2FC",            "num",  None),
        ("Outrider_rawcounts",                 "OUTRIDER raw counts",        "num",  None),
        ("Outrider_RawZscore",                 "OUTRIDER raw z",             "num",  None),
        ("Fraser_GenePvalue",                  "FRASER gene p",              "num",  None),
        ("Fraser_junction_start",              "FRASER junction start",      "int",  None),
        ("Fraser_junction_end",                "FRASER junction end",        "int",  None),
        ("Fraser_pvaluesBetaBinomial_jaccard", "FRASER p (Jaccard)",         "num",  None),
        ("Fraser_psi5",                        "FRASER psi5",                "num",  None),
        ("Fraser_psi3",                        "FRASER psi3",                "num",  None),
        ("Fraser_jaccard",                     "FRASER Jaccard",             "num",  None),
        ("Fraser_delta_jaccard",               "FRASER ΔJaccard",            "num",  None),
        ("Fraser_delta_psi5",                  "FRASER Δpsi5",               "num",  None),
        ("Fraser_delta_psi3",                  "FRASER Δpsi3",               "num",  None),
        ("Fraser_predictedMeans_jaccard",      "FRASER predicted mean",      "num",  None),
        ("Fraser_rawCountsJnonsplit",          "FRASER non-split reads",     "num",  None),
        ("Fraser_rawOtherCounts_psi5",         "FRASER other reads psi5",    "num",  None),
        ("Fraser_rawOtherCounts_psi3",         "FRASER other reads psi3",    "num",  None),
        ("Fraser_rawOtherCounts_jaccard",      "FRASER other reads Jaccard", "num",  None),
        ("ASE_REF",                            "ASE ref",                    "text", None),
        ("ASE_ALT",                            "ASE alt",                    "text", None),
        ("ASE_REF_COUNT",                      "ASE ref count",              "int",  None),
        ("ASE_ALT_COUNT",                      "ASE alt count",              "int",  None),
        ("ASE_ALT_RATIO",                      "ASE alt ratio",              "num",  "Fraction of RNA reads supporting ALT; 0.5 = balanced"),
        ("ASE_PVAL",                           "ASE p",                      "num",  None),
        ("IS_MAE",                             "Monoallelic expression",     "int",  None),
        ("ref_count_min",                      "Ref reads min",              "num",  None),
        ("ref_count_mean",                     "Ref reads mean",             "num",  None),
        ("ref_count_max",                      "Ref reads max",              "num",  None),
        ("alt_count_min",                      "Alt reads min",              "num",  None),
        ("alt_count_mean",                     "Alt reads mean",             "num",  None),
        ("alt_count_max",                      "Alt reads max",              "num",  None),
    ]},
]
HIDDEN_COLUMNS = []          # columns to drop from the blocks above

# Family block texts (RareCollab README, "Family / Relatives"). {parent} / {Parent}: mother or father.
FAMILY = {
    # trio_origin values that get no badge in the candidate table: nothing was determined
    "silent": ["no_relatives", "not_annotated", "proband_uncalled", "not_applicable", "unresolved"],
    # Values meaning "no relatives / not annotated" in the family columns
    "placeholders": ["no_relatives", "not_annotated", "not_provided", "no_relatives_supplied",
                     "no_trio_sheet_supplied_for_this_proband"],
    "transmission": {
        "de_novo": "Both parents are cleared: neither carries it.",
        "maternal": "The mother carries it and the father is cleared (or, on X in a male proband, cannot be the source).",
        "paternal": "The father carries it and the mother is cleared (or, on Y in a male proband, cannot be the source).",
        "both_parents_carry": "Both parents carry the allele.",
        "de_novo_or_maternal": "The father is cleared, but the mother could not be called here: de novo and inherited "
                               "from the mother remain equally open. Testing the mother would settle it.",
        "de_novo_or_paternal": "The mother is cleared, but the father could not be called here: de novo and inherited "
                               "from the father remain equally open. Testing the father would settle it.",
        "maternal_father_unknown": "The mother carries it; the father could not be called here, so a second carrier "
                                   "parent cannot be ruled out.",
        "paternal_mother_unknown": "The father carries it; the mother could not be called here, so a second carrier "
                                   "parent cannot be ruled out.",
        "hom_maternal_father_unknown": "Homozygous proband: the mother carries it and the father could not be called "
                                       "here, the only reading consistent with one known carrier.",
        "hom_paternal_mother_unknown": "Homozygous proband: the father carries it and the mother could not be called "
                                       "here, the only reading consistent with one known carrier.",
        "hom_one_parent_not_carrier": "The proband is homozygous but a parent is cleared. A homozygous child needs an "
                                      "allele from each parent, so this is a contradiction: uniparental disomy, a "
                                      "deletion opposite the variant, or a miscall. Genotypes alone cannot say which.",
        "unresolved": "Relatives were supplied, but their genotypes here do not settle the question (see Caveats).",
        "proband_uncalled": "The proband has no usable genotype at this position, so there is nothing to trace.",
        "not_applicable": "A Y-chromosome variant in a female proband.",
        "no_relatives": "No relatives were supplied for this proband.",
        "not_annotated": "Relatives were not annotated for this sample (RareCollab step 5 was not run).",
    },
    # mother_state / father_state
    "states": {
        "het": "Carries this allele (heterozygous)",
        "hom": "Carries this allele (homozygous)",
        "hemi": "Carries this allele (hemizygous)",
        "ref": "Called, does not carry this allele",
        "other": "Carries a different allele here",
        "nc": "Not called: no coverage, or depth below min_dp",
        "not_provided": "Not supplied",
    },
    # trio_note entries; clustered_with is followed by ":<varId>"
    "notes": {
        "{parent}_not_provided": "{Parent} was not supplied.",
        "{parent}_chromosome_absent_from_vcf": "{Parent}'s gVCF has no records on this chromosome.",
        "{parent}_uncovered": "{Parent} has no coverage here, so the position is uncalled rather than a non-carrier.",
        "{parent}_ref_block": "{Parent}'s genotype comes from a gVCF reference block, not a call at this exact variant.",
        "{parent}_other_allele": "{Parent} carries a different allele at this position.",
        "{parent}_lowDP": "{Parent}'s read depth here is below min_dp.",
        "{parent}_not_pass": "{Parent}'s call here did not pass the variant caller's filters.",
        "{parent}_indel_spans_site": "An indel in {parent} overlaps this position: the same repeat may be written "
                                     "at a different length.",
        "low_complexity_indel": "The variant adds or removes copies of a short tandem repeat. Callers often disagree "
                                "on repeat length, so a de novo call here is weaker than it looks.",
        "x_linked_hemizygous_father_not_informative": "X-linked variant in a male proband: only the mother can be the "
                                                      "source, so the father's genotype is not informative.",
        "y_linked_mother_not_informative": "Y-linked variant in a male proband: only the father can be the source, so "
                                           "the mother's genotype is not informative.",
        "proband_sex_unknown_sex_chromosome_not_interpretable": "Sex-chromosome variant in a proband of unknown sex: "
                                                                "which parent to read depends on it. Supplying sex "
                                                                "resolves this.",
        "clustered_with": "Another apparent de novo variant lies within 50 bp; two de novo calls this close are more "
                          "likely one event written twice.",
        "no_trio_sheet_supplied_for_this_proband": "No relatives were supplied for this proband.",
        "variant_absent_from_trio_annotation": "This variant has no record in the trio annotation.",
    },
}


def column_layout():
    """Layout sent to the web front end."""
    return {
        "sections": [{"name": s["name"], "collapse_if_empty": s["collapse_if_empty"], "family": s.get("family", False),
                      "gnomad_constraint": s.get("gnomad_constraint", False),
                      "columns": [{"key": k, "label": l, "kind": kind, "tip": tip} for k, l, kind, tip in s["columns"]]}
                     for s in DETAIL_SECTIONS],
        "evidence": [{"name": n, "category": cat, "short": short, "conclusion": c, "reasoning": r,
                      "extra": [{"key": k, "label": l} for k, l in ex], "scale": CONCLUSION_SCALES.get(c, [])}
                     for n, cat, short, c, r, ex in EVIDENCE_MODULES],
        "no_judgment": NO_JUDGMENT,
        "family": FAMILY,
        "hidden": HIDDEN_COLUMNS,
    }

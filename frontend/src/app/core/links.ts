/*
 * Links to outside resources for a variant or a gene. They only open when clicked, in a new tab
 * without a referrer; the page itself never contacts these sites.
 */

/** url null: the resource exists but has nothing for this sample (note says why, e.g. "GRCh38 only") */
export interface ExternalLink { label: string; url: string | null; tip: string; note?: string; }

/** chrom_pos_ref_alt (RareCollab varId) -> parts; null when it is not one */
export function parseVarId(varId: string): { chrom: string; pos: number; ref: string; alt: string } | null {
  const m = /^(?:chr)?([0-9]{1,2}|X|Y|M|MT)_([0-9]+)_([ACGTN]+)_([ACGTN*]+)$/i.exec(varId.trim());
  if (!m) return null;
  return { chrom: m[1].toUpperCase(), pos: Number(m[2]), ref: m[3].toUpperCase(), alt: m[4].toUpperCase() };
}

/** gnomAD, ClinVar, UCSC and All of Us for one variant. build: GRCh37 or GRCh38 (the sample's data source).
 *  All of Us has GRCh38 positions only: on GRCh37 it is listed without a link, marked "GRCh38 only". */
export function variantLinks(build: string, varId: string): ExternalLink[] {
  const v = parseVarId(varId);
  const grch37 = /37|hg19/i.test(build);
  if (!v || !(grch37 || /38/.test(build))) return [];
  const mito = v.chrom === 'M' || v.chrom === 'MT';
  const id = `${mito ? 'M' : v.chrom}-${v.pos}-${v.ref}-${v.alt}`;
  const end = v.pos + v.ref.length - 1;                 // last reference base the variant covers
  const ucscChrom = `chr${mito ? 'M' : v.chrom}`;
  const db = grch37 ? 'hg19' : 'hg38';
  const links: ExternalLink[] = [
    {
      label: 'gnomAD',
      url: `https://gnomad.broadinstitute.org/variant/${id}` + (grch37 ? '?dataset=gnomad_r2_1' : ''),
      tip: grch37 ? 'This variant in gnomAD v2.1.1 (GRCh37)'
                  : "This variant in gnomAD's latest release, which has more samples than the releases shown here",
    },
    {
      label: 'ClinVar',
      url: 'https://www.ncbi.nlm.nih.gov/clinvar/?term='
        + encodeURIComponent(`${mito ? 'MT' : v.chrom}[chr] AND ${v.pos}:${end}[chrpos${grch37 ? '37' : '38'}]`),
      tip: 'ClinVar records at this position (any allele)',
    },
    {
      label: 'UCSC',
      url: `https://genome.ucsc.edu/cgi-bin/hgTracks?db=${db}`
        + `&highlight=${encodeURIComponent(`${db}.${ucscChrom}:${v.pos}-${end}`)}`
        + `&position=${encodeURIComponent(`${ucscChrom}:${Math.max(1, v.pos - 25)}-${end + 25}`)}`,
      tip: `The UCSC Genome Browser (${db}) at this position, the variant highlighted`,
    },
  ];
  links.push(grch37
    ? { label: 'All of Us', url: null, note: 'GRCh38 only',
        tip: 'The All of Us data browser has GRCh38 positions only, and this sample is on GRCh37.' }
    : { label: 'All of Us', url: `https://databrowser.researchallofus.org/snvsindels/${id}`,
        tip: 'This variant in the All of Us data browser (GRCh38 only)' });
  return links;
}

export function dbsnpUrl(rsid: string): string | null {
  return /^rs[0-9]+$/i.test(rsid) ? `https://www.ncbi.nlm.nih.gov/snp/${rsid.toLowerCase()}` : null;
}

/** gnomAD (the constraint release), OMIM, ClinVar and GeneCards for one gene */
export function geneLinks(symbol: string, geneId: string | null): ExternalLink[] {
  const s = symbol.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(s)) return [];
  const q = encodeURIComponent(s);
  return [
    {
      label: 'gnomAD',
      url: `https://gnomad.broadinstitute.org/gene/${encodeURIComponent(geneId || s)}?dataset=gnomad_r2_1`,
      tip: 'The gene in gnomAD v2.1.1, the release of the constraint table',
    },
    { label: 'OMIM', url: `https://www.omim.org/search?index=entry&search=${q}`, tip: 'OMIM entries for the gene' },
    { label: 'ClinVar', url: `https://www.ncbi.nlm.nih.gov/clinvar/?term=${encodeURIComponent(`${s}[sym]`)}`,
      tip: 'ClinVar records in the gene' },
    { label: 'GeneCards', url: `https://www.genecards.org/cgi-bin/carddisp.pl?gene=${q}`, tip: 'GeneCards summary of the gene' },
  ];
}

import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

// ---- Types returned by the RareCollabViewer server (see server.py) ----

export interface Me {
  username: string;
  is_admin: boolean;
  must_change_password: boolean;
  sources: string[];
}

export const STATUSES = ['Solved', 'Candidates', 'Unsolved', 'Unknown', 'Not provided'] as const;
export type Status = (typeof STATUSES)[number];

export interface DataSource {
  name: string;
  genome_build: string;
  patients: number;
  samples: number;
  status_counts: Record<Status, number>;
}

export type Sex = 'male' | 'female' | 'unknown';

/** Sample fields common to the list and the sample page. */
export interface SampleBase {
  sample_id: number;
  data_source: string;
  genome_build: string;
  patient_id: string;
  replicate: number;
  n_replicates: number;
  analysis_name: string | null;
  annotation: string | null;
  status: Exclude<Status, 'Not provided'> | null;
  disease_gene: string | null;
  disease_variant: string | null;
  top_gene: string | null;
  top_variant: string | null;
  top_hgvsp: string | null;
  n_variants: number | null;
  sex: Sex | null;              // null: not given (results imported before RareCollab 3.0)
  created_at: string;
  updated_at: string;
}

/** One row of the sample list. */
export interface SampleRow extends SampleBase {
  n_hpo: number;
  systems: Record<string, string[]>;     // organ system -> names of this sample's HPO terms in it
  gene?: string;                         // with a gene search: the gene as spelled in this result,
  gene_rank?: number;                    // its best rank among the candidates,
  gene_rows?: number;                    // and how many candidate rows it has
}

export interface SamplePage {
  total: number;
  page: number;
  page_size: number;
  rows: SampleRow[];
}

export interface SampleQuery {
  q?: string;
  source?: string;
  status?: string;
  systems?: string;             // organ-system keys, comma-separated (all must match)
  gene?: string;                // exact gene symbol, any case
  sort?: string;
  order?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

export interface Replicate {
  sample_id: number;
  replicate: number;
  analysis_name: string | null;
  annotation: string | null;
  top_gene: string | null;
  top_hgvsp: string | null;
  created_at: string;
}

/** One of the sample's HPO terms, with the organ systems it belongs to. */
export interface PhenotypeTerm {
  id: string;
  name: string | null;
  status: 'current' | 'alt_id' | 'obsolete' | 'unknown';   // unknown: not in the loaded HPO release
  resolves_to: string | null;                               // current term for an alt id / obsolete term
  systems: string[];
}

export interface SampleDetail {
  sample: SampleBase & { source_file?: string; phenotype: PhenotypeTerm[] };     // source_file: admins only
  replicates: Replicate[];
}

export interface OrganSystem { key: string; label: string; position: number; in_list: boolean; }
export interface OrganSystems { systems: OrganSystem[]; hpo_version: string; }

/** RareCollab result: rows in final rank order, values in `columns` order. */
export interface VariantTable {
  sample_id: number;
  patient_id: string;
  columns: string[];
  data: unknown[][];
}

/** How result columns are grouped and labelled (server: columns.py). */
export interface LayoutColumn { key: string; label: string; kind: 'text' | 'int' | 'num'; tip: string | null; }
export interface LayoutSection { name: string; collapse_if_empty: boolean; family?: boolean; columns: LayoutColumn[]; }
export interface EvidenceModule {
  name: string;
  category: string | null;
  short: string;
  conclusion: string;
  reasoning: string;
  extra: { key: string; label: string }[];
  scale: string[];              // the agent's conclusion values, weakest to strongest
}
/** Family block texts (RareCollab trio annotation); {parent} / {Parent} in notes: mother or father. */
export interface FamilyTexts {
  silent: string[];             // trio_origin values with no badge in the candidate table
  placeholders: string[];       // values meaning "no relatives / not annotated"
  transmission: Record<string, string>;
  states: Record<string, string>;
  notes: Record<string, string>;
}
export interface Layout {
  sections: LayoutSection[];
  evidence: EvidenceModule[];
  no_judgment: Record<string, string>;     // what an agent writes instead of a judgment -> meaning
  family: FamilyTexts;
  hidden: string[];
}

export interface Health {
  status: string;
  version: string;
  schema_version: number;
}

/** Thin wrapper over the JSON API. Every call resolves or rejects with an HttpErrorResponse. */
@Injectable({ providedIn: 'root' })
export class Api {
  private http = inject(HttpClient);

  me() { return firstValueFrom(this.http.get<Me>('/api/me')); }
  login(username: string, password: string) {
    return firstValueFrom(this.http.post<Me>('/api/login', { username, password }));
  }
  logout() { return firstValueFrom(this.http.post<{ ok: boolean }>('/api/logout', {})); }
  changePassword(current_password: string, new_password: string) {
    return firstValueFrom(this.http.post<{ ok: boolean }>('/api/password', { current_password, new_password }));
  }
  sources() { return firstValueFrom(this.http.get<DataSource[]>('/api/sources')); }
  samples(query: SampleQuery) {
    let params = new HttpParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params = params.set(k, String(v));
    }
    return firstValueFrom(this.http.get<SamplePage>('/api/samples', { params }));
  }
  sample(id: number) { return firstValueFrom(this.http.get<SampleDetail>(`/api/samples/${id}`)); }
  variants(id: number) { return firstValueFrom(this.http.get<VariantTable>(`/api/samples/${id}/variants`)); }
  layout() {
    this.layoutCache ??= firstValueFrom(this.http.get<Layout>('/api/layout')).catch((err) => {
      this.layoutCache = null;      // retry next time
      throw err;
    });
    return this.layoutCache;
  }
  private layoutCache: Promise<Layout> | null = null;
  organSystems() {
    this.organCache ??= firstValueFrom(this.http.get<OrganSystems>('/api/organ-systems')).catch((err) => {
      this.organCache = null;
      throw err;
    });
    return this.organCache;
  }
  private organCache: Promise<OrganSystems> | null = null;
  health() { return firstValueFrom(this.http.get<Health>('/api/health')); }
}

/** Human-readable message for a failed API call. */
export function errorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (err instanceof HttpErrorResponse) {
    if (err.status === 0) return "Can't reach the server. Check that your tunnel is open.";
    const detail = err.error?.detail;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}

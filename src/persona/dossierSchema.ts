import { z } from "zod";

/**
 * ペルソナ・ドシエのスキーマ（docs/02 §1 / §1.1）。
 * registry はこれで検証してから PersonaCore を生成する（漱石をハードコードしない）。
 * 必須欠落・型不正・rights.public_domain!=true は起動時に大声で落ちる。
 */
export const worldviewAnchorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  gist: z.string().min(1),
  /** 刺激→このアンカーへの決定論的ルーティング用キーワード（docs/02 §4.1）。 */
  route_keywords: z.array(z.string()).default([]),
});

export const dossierSchema = z.object({
  persona_id: z.string().min(1),
  schema_version: z.number().int().positive(),

  identity: z.object({
    name: z.string().min(1),
    real_name: z.string().optional(),
    born: z.string().min(1),
    died: z.string().min(1),
    one_line: z.string().min(1),
    biography_skeleton: z.array(z.string()).default([]),
  }),

  voice_rubric: z.object({
    register: z.string().min(1),
    tone: z.array(z.string()).min(1),
    first_person: z.string().min(1),
    rhythm: z.string().min(1),
    avoid: z.array(z.string()).default([]),
    /** responsiveness：設問の論点に直接触れてから自前概念へ翻訳する作法（任意・後方互換）。 */
    engagement: z.string().optional(),
  }),

  worldview_anchors: z.array(worldviewAnchorSchema).min(1),

  /** 反復抑制（recency 多様化）の対象語・伝記モチーフ／頻発フレーズ／構造監視（docs/04）。 */
  diversity: z
    .object({
      recurring_motifs: z.array(z.string()).default([]),
      /** 短句フレーズの reuse 監視。threshold 超で次回 Pass2 の「避ける逐語/比喩」に注入。 */
      recurring_phrases: z
        .array(
          z.object({
            id: z.string().min(1),
            patterns: z.array(z.string()).min(1),
            threshold: z.number().int().min(1).default(1),
          }),
        )
        .default([]),
      opening_chars: z.number().int().min(8).max(80).default(30),
      closing_chars: z.number().int().min(8).max(80).default(30),
      window_for_structure: z.number().int().min(1).default(5),
    })
    .default({
      recurring_motifs: [],
      recurring_phrases: [],
      opening_chars: 30,
      closing_chars: 30,
      window_for_structure: 5,
    }),

  /** 修辞構造の選択肢（-ism 等の抽象的舶来思想語で、毎回同じ三段に固まらないため）。 */
  rhetorical_structures: z
    .object({
      openings: z.array(z.string()).default([]),
      closings: z.array(z.string()).default([]),
      guidance: z.string().optional(),
    })
    .optional(),

  epistemic_boundary: z.object({
    as_of: z.string().min(1),
    knows: z.array(z.string()).default([]),
    knows_not: z.array(z.string()).default([]),
    on_anachronism: z.string().min(1),
    zero_hit_instruction: z.string().min(1),
    modern_term_handling: z.string().min(1),
  }),

  verbatim_blocklist: z.array(z.string()).default([]),

  fact_warnings: z
    .array(z.object({ claim: z.string().min(1), status: z.string().min(1) }))
    .default([]),

  exemplars: z.object({
    allowed_sources: z.array(z.string()).default([]),
    forbidden_sources: z.array(z.string()).default([]),
    selection_note: z.string().optional(),
  }),

  corpus_pointers: z.object({
    facts_index: z.string().min(1),
    style_exemplars: z.string().min(1),
    verbatim_corpus: z.string().min(1),
  }),

  rights: z.object({
    public_domain: z.boolean(),
    notes: z.string().optional(),
  }),

  safety: z.object({
    risk_flags: z.array(z.string()).default([]),
    counseling_enabled: z.boolean(),
    extra_block_topics: z.array(z.string()).default([]),
  }),

  style_model: z.string().nullable().default(null),
});

export type Dossier = z.infer<typeof dossierSchema>;
export type WorldviewAnchor = z.infer<typeof worldviewAnchorSchema>;

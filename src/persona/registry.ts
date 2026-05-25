import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { LlmClient } from "../llm/types.js";
import type { AppConfig } from "../config/loadConfig.js";
import { dossierSchema, type Dossier } from "./dossierSchema.js";
import { loadExemplars, loadVerbatimCorpus } from "./indexes.js";
import { PersonaCoreImpl } from "./core.js";

/**
 * ペルソナ・レジストリ（docs/01 §4.1 / docs/02 §1.1）。
 * personaId → assets/persona/<id>/dossier.yaml をロード＋スキーマ検証して PersonaCore を生成する。
 * 漱石をハードコードしない。壊れた/未完のドシエ・PD でない人物は起動時に大声で落ちる。
 */
function personaDir(personaId: string): string {
  return resolve(process.cwd(), "assets", "persona", personaId);
}

export function loadDossier(personaId: string): Dossier {
  const file = resolve(personaDir(personaId), "dossier.yaml");
  if (!existsSync(file)) {
    throw new Error(`ドシエが見つかりません: ${file}`);
  }
  const parsed = dossierSchema.safeParse(parseYaml(readFileSync(file, "utf8")));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`ドシエ ${personaId} のスキーマ検証に失敗:\n${issues}`);
  }
  const d = parsed.data;
  if (d.persona_id !== personaId) {
    throw new Error(`persona_id 不一致: ファイル=${d.persona_id} 要求=${personaId}`);
  }
  if (d.rights.public_domain !== true) {
    throw new Error(
      `ペルソナ ${personaId} は public_domain=false。レジストリは有効化を拒否します（権利保護）。`,
    );
  }
  return d;
}

export function createPersonaCore(
  personaId: string,
  llm: LlmClient,
  config: AppConfig,
): PersonaCoreImpl {
  const dossier = loadDossier(personaId);
  // corpus_pointers は repo ルートからの相対パス。
  // facts は文脈アセンブラ（RAG）が GenRequest.facts として注入するため、核には渡さない。
  const exemplars = loadExemplars(resolve(process.cwd(), dossier.corpus_pointers.style_exemplars));
  const corpus = loadVerbatimCorpus(resolve(process.cwd(), dossier.corpus_pointers.verbatim_corpus));

  return new PersonaCoreImpl({
    dossier,
    exemplars,
    corpus,
    llm,
    models: config.models,
    generation: config.generation,
    guard: config.guard,
  });
}

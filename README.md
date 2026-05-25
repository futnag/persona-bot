# 文豪ペルソナ Project — 設計ドキュメント一式（v8）

本リポジトリは、**故人の文豪ペルソナを LLM で再現し X（旧Twitter）上で自律活動させる**プロジェクトの設計・仕様・実装指示をまとめたものです。実装は **Claude Code** で行うことを前提としています。

> **v8 の変更点**（第2次外部レビュー反映・P1〜P5全採用）：(P1) ゴールドセットDを **TimeChara 4分類**（future/past-pres/past-only/fake）に細分化＋設問追加（`04`/gold_set D1–D9）。(P2) **Anti-Sycophancy 制約を Pass1 に明示**（`02§2`）。(P3) **APR を任意A/B実験として**追加（声は一人称が基本という留保つき・既定非適用、`03§7`）。(P4) FT に **Protective Experiences** 構築方針を明記（`04§6.1`/`02§7`）。(P5) **マルチエージェント固有リスク**（均質化・認識境界の非対称性・対話停滞→GM介入）を Phase 3 方針に追記（`05§6`）。

> **v7 の変更点**（外部アーキレビュー反映・4件採用）：(1) **知識漏洩防御**＝間1に「時代翻訳（period-framing）」段を追加し Pass1 は `framedStimulus` を参照（`01`/`02§3`/`06 M3`）。(2) **マルチエージェント用スロット予約**＝`sourceAgentId`/`relationalContext`（型は非凍結、`01`）。(3) **アシスタントバイアス検証**＝ゴールドセットにカテゴリF＋「アシスタント臭 混入率」指標（`04`/gold_set）。(4) **メタ認知リトライ**＝逐語違反spanを名指し回避させ平坦化(AIエントロピー)を防止（`02§5`/`06 M1`）。

> **v6 の変更点**（RAG/Web検索の範囲明確化）：MVPで**大規模ベクトルRAGやWeb検索を組まない**ことを明記（`02 §4.2`／`07 §3`）。生成は dossier 常駐＋小キュレーション事実で行い、**青空文庫DLは逐語ガード用のローカル保持のみ**。**Web検索は時間錯誤の結界を壊すため使わない**。ベクトルは Phase 4 のエピソード記憶で導入。

> **v5 の変更点**（漱石ドシエの事実確認）：伝記・年表・有名句・認識境界をWebの信頼情報で裏取りし、`03` を4点修正（ロンドン留学の年次／木曜会の時期・場所／則天去私の注記／「月が綺麗ですね」の没後初出）。**実資産 `assets/persona/soseki/dossier.yaml`（確定版）、評価ゴールドセット初版 `eval/gold/soseki/gold_set.yaml`、検証ログ `FACT_CHECK.md` を新規追加**。Claude Code はこの dossier.yaml を直接ロードできる。

> **v4 の変更点**（実装Tips反映）：(1) 逐語ガード層2に**軽量ヒューリスティクス**（純ひらがな長連の足切り＝MeCab/TF-IDF不要、`02§5`）。(2) **Zero-hit時の明示プロンプト**でハルシネーション抑止（`02§4.1`）。(3) Pass2で現代語を**“珍奇な舶来語”として一度掲げてから翻訳**（没入↔可読のダイヤル、`02§3`）。(4) スレッド部分失敗の第一策を**「未完マーク＋通知＋停止」**へ（DELETEもレート制限のため自動削除は二次策、`01§8`/`05§7`/`06 M5`）。

> **v3 の変更点**：レビュー指摘を反映。(1) 逐語ガードを**二層化＋distinctive限定**（常用句の誤検出による“声の平坦化”を回避、`02§5`/`04§2`）。(2) 事実RAGに **Query Transformation／アンカー・ルーティング**を追加し Zero-hit を解消、アンカー常駐を明記（`02§4.1`）。(3) 二段生成の**トーン汚染対策**＝Pass2はPass1散文でなく**意図スペック**を条件にする（`02§2`）。(4) 出力アダプタに**スレッド投稿の原子性**（ロールバック/冪等）を規定（`01§8`/`06 M5`）。

> **v2 の変更点**：(A) 複数人物への拡張性を補強（ペルソナ・レジストリ、dossierへ safety/rights 追加、人物別の鍵分け、関係グラフの共有資産化）。(B) 技術スタック/インフラを **AWS 中心**で確定し `07` を追加。(C) LLMアクセス層の方針（抽象化＋開発=Anthropic直/本番=Bedrock/予備=OpenRouter＋版固定）を確定。v1 は `bungo-persona-docs.zip` として凍結保存。

## 本ドキュメント群のスコープ

最終目標は「文豪マルチエージェント・ユニバース」ですが、**本ドキュメントが対象とするのは Phase 1＝夏目漱石・単一エージェントが“投稿できる”ところまで**です。記憶・感情・複数エージェントは後続フェーズとして「拡張シーム」だけ用意し、本体は作り込みません。

設計の中心思想は一貫して：
- **再現すべきは“テキスト”ではなく“その人の精神（考え方・声・推論の癖）”**。著作の逐語コピーは失敗とみなす。
- **捏造しない**。事実は記録に錨を打ち、声と世界観は内在化から生成する。
- **一番重要なのは「人格の作り込み（＝ペルソナ核とドシエ）」**。I/O はすべて薄く、後から拡張可能に。

## 読む順序

1. **`CLAUDE.md`** — まずこれ。実装中つねに守るべき規約とガードレール。
2. `00_OVERVIEW.md` — 何を、なぜ作るか（構想・ロードマップ・成功基準・限界）。
3. `01_ARCHITECTURE.md` — どう作るか（パイプライン・データ契約・モジュール構成）。
4. `02_PERSONA_CORE_SPEC.md` — **人格をどう再現するか（核の方法論）**。
5. `03_SOSEKI_DOSSIER.md` — 漱石の中身（人格資産＝品質を決める本丸）。
6. `04_EVALUATION.md` — 品質を測りながら作るための評価ハーネス。
7. `05_SAFETY_AND_PLATFORM.md` — 倫理・X規約・モデレーション・運用安全。
8. `06_IMPLEMENTATION_PLAN.md` — **実装の段階別タスクと受け入れ基準（着手はここから）**。
9. `07_TECH_STACK_AND_INFRA.md` — 技術スタック・AWSインフラ・**LLMアクセス層の決定**。

**資産・補助**
- `assets/persona/soseki/dossier.yaml` — **検証済みの漱石ペルソナ資産（確定版）**。Claude Code が直接ロード。
- `eval/gold/soseki/gold_set.yaml` — 評価ゴールドセット初版（A事実/B立場/C新規外挿/Dアナクロ罠/E相談、計13問）。dry-run の採点に使う。
- `FACT_CHECK.md` — 上記の事実確認ログ（裏取り結果・修正点・要確認事項・参照元）。

## Claude Code での進め方

- 最初に `CLAUDE.md` をプロジェクトルートへ配置（Claude Code が自動参照）。
- 実装は `06_IMPLEMENTATION_PLAN.md` のマイルストーン順に。各ステップに**受け入れ基準**があるので、満たしてから次へ。
- **dry-run（投稿せずに生成結果を読む）を最優先**で立ち上げ、`04_EVALUATION.md` を回しながらペルソナを作り込む。X への実投稿は最後。

## 非ゴール（このフェーズではやらない）

エピソード記憶 / 感情ステートマシン / 複数エージェント / グループダイナミクス / 機能バックログ（なぜ名文か・真贋クイズ等）。**シーム（差し込み口）だけ用意し、実装はしない。**

## 期待値（正直な前提）

私たちが作るのは「**説得力ある人物像**」であり、本人の蘇生ではない。私的な内面は資料から不定であり、「研究者が会話で見破れない」最上級の忠実性は現状どの技術でも保証できない。狙う水準は「**一般読者が“漱石が居る”と感じ、立場と声が記録と整合し、捏造しない**」——これは到達可能で、本プロジェクトの目的に十分。

---

## 実装の動かし方（Phase 1 / M0–M1）

Node.js + TypeScript（ESM）。実装範囲は **M0（スキャフォールド）＋ M1（ペルソナ核）**。
ゴール＝「dry-run で `eval/gold/soseki/gold_set.yaml` 全件を生成し、本音（innerMonologue）／建前（publicText）を分離出力できる」。

### セットアップ
```bash
npm install
cp .env.example .env      # ANTHROPIC_API_KEY を設定（無くてもモックで動く）
npm run fetch-corpus      # 逐語ガード用コーパスを青空文庫から一度だけ取得（PD・ローカル保持）
```

### 主要コマンド
| コマンド | 内容 |
|---|---|
| `npm run build` / `npm run typecheck` | TypeScript ビルド／型検査 |
| `npm run test` | 単体テスト（vitest・モックLLM＝トークン消費なし） |
| `npm run lint` | eslint |
| `npm run smoke` | LLM スモーク（鍵があればライブ往復、無ければモック） |
| `npm run fetch-corpus` | 青空文庫から漱石主要作を取得（**ビルド時に一度だけ**／ランタイムWeb検索ではない） |
| `npm run eval:dry` | dry-run：gold_set 全件を生成し `eval/out/<ts>/` に results.md / results.json |
| `npm run eval` | 生成→LLM-as-judge→出荷判定（04§5）を1コマンドで。`-- --in eval/out/<ts>` で再採点、`-- --mock` で配線確認 |
| `npm run news` | ニュース→period-framing→ペルソナ核 のデモ（dry-run）。`-- --url <RSS>` / `-- --mock` / `-- --file` |
| `npm run eval:dry -- --ids A1,C1` | 一部だけ生成（`--channel long` で長文チャネル） |

### 構成（実装）
```
config/                 共有の方法設定（モデル版・生成モード・逐語ガード閾値）
assets/persona/soseki/  人物別ドシエ（dossier.yaml）＋ facts/ exemplars/ corpus/
src/
  types.ts              データ契約（01§3）
  io/in/                入力アダプタ（manual / news＝簡易RSS）
  llm/                  LLM 抽象（Anthropic直 / モック）
  config/               設定ロード＋zod検証（models/generation/guard/channels/diversity/judge）
  persona/              ★ペルソナ核：registry・dossier検証・二段生成・index・prompts
  guard/                逐語ガード（二層・distinctive・メタ認知リトライ）
  context/              文脈アセンブラ（事実RAG＋recency＋length＋period-framing）
eval/run.ts             dry-run ランナー（生成）
eval/score.ts           評価ハーネス（生成→judge→出荷判定）／eval/lib/
scripts/                smoke / fetch-corpus / news-demo
```

### 設計メモ（実装時の決定）
- **生成モード既定＝`multi_pass`**（本音→意図スペック→建前を別コールで。`config/generation.yaml` で `single_call_thinking` に切替可）。
- **モデルは版固定**：生成=`claude-opus-4-7`、judge/モデレーション=`claude-haiku-4-5`（`config/models.yaml`）。dossier/system は prompt caching 対象。
  - 注：最新世代モデルは `temperature` 非対応のため Anthropic 直経路では送らない（モデル既定に委ねる）。
- **period-framing（M3）**：`kind:"news"` のみ翻訳者(Haiku)で `framedStimulus` を生成。生 stimulus は保持。gold_set(freeform) は非フレーミング＝評価非回帰。
- **未実装（シームのみ）**：X連携・実投稿(M5)／完全モデレーションゲート(M4)／ベクトルRAG・Web検索／記憶・感情・関係・複数エージェント。
- dry-run 既定・実投稿はしない（`DRY_RUN=true`）。

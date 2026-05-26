# 06. 実装指示書（Claude Code 用・段階別タスク）

> Claude Code はこのマイルストーン順に実装する。各ステップの**受け入れ基準**を満たしてから次へ。**dry-run を最初に動かし、実投稿は最後**。`CLAUDE.md` のガードレールを常に優先。

## 全体方針

- 言語/実行：Node.js + TypeScript。LLM：Anthropic API（Claude Opus 4.x 系）。
- **ペルソナ核に集中、I/Oは薄く**。データ契約（`01` §3）を最初に固定。
- ペルソナ資産は `assets/persona/soseki/` のデータ（`03` を反映）。コードに埋めない。
- `dryRun` 既定 true。秘密は `.env`（コミット禁止）。

---

## M0. スキャフォールド

**タスク**
- リポジトリ初期化（package.json / tsconfig / lint / test）。
- ディレクトリ（`01` §6）作成。
- `.env.example`（`ANTHROPIC_API_KEY`, `MODEL_NAME`, `X_*`, `DRY_RUN=true`, `LLM_READ_TIMEOUT`）。
- `src/llm/`：Anthropic クライアント（リトライ・タイムアウト・例外で安全側）。
- `01` §3 のデータ契約を `src/types.ts` として実装。

**受け入れ基準**
- `npm run build` 成功。型 `Stimulus/GenRequest/Draft/PostIntent` がコンパイル可能。
- LLM クライアントのスモークテスト（短い往復）が通る。

## M1. ペルソナ核（最重要・最も時間をかける）

**タスク**
- ドシエ・ローダ：`assets/persona/soseki/dossier.yaml`（`02`§1 / `03` を具体化）を読み込む。
- 3インデックスの足場：`facts_index` / `style_exemplars` / `verbatim_corpus`（MVPはローカル・簡易検索で可。後で差し替え可能に）。
- **二段生成**（`02`§2）：Pass1 本音（時間錯誤適用・事実で錨）→ Pass2 建前（声で再合成）。本音が公開へ混入しない構造的分離。
- **時間錯誤**（`02`§3）：認識境界に照らし、現代固有名はアンカーへ翻訳。未来知識を出さない。
- **逐語ガード**（`02`§5 / `03`§5）：ブロックリスト＋**distinctive n-gram（句・節相当16〜20字、純ひらがな足切り）**一致→**メタ認知リトライ（違反spanを名指しでネガティブ注入）**（最大N回）。
- `PersonaCore.generate(req): Draft` を実装（I/O非依存・状態なし）。

**受け入れ基準**
- ゴールドセット（`04`§1）を **dry-run** で全件生成でき、`Draft.innerMonologue`/`publicText` が分離出力される。
- 逐語一致率 ≒ 0%、アナクロ漏洩 0 件（`04` 自動指標）。
- 「SNSをどう思うか」等の新規問いに、**有名句を引かず**アンカー由来の所感を返す。

## M2. 評価ハーネス（M1と並走）

**タスク**
- `eval/gold/` にゴールドセット（A〜E、最低30件）。
- `eval/run`（dry生成）/ `eval/score`（逐語率・アナクロ率の自動集計＋LLM-as-judge）。
- 任意：真贋クイズ評価スクリプト。

**受け入れ基準**
- `04`§5 の出荷判定を**自動で可視化**できる（ハード基準の合否が出る）。
- スコアレポートが出力され、ドシエ修正→再評価の反復が回る。

## M3. 入力アダプタ＋出力整形（I/O・薄く）

**タスク**
- 入力：手動/ニュース 1種 → `Stimulus`（`kind:"news"`）に正規化（RSS/News API は最小、まず手動投入で可）。
- 文脈アセンブラ（薄い）：`Stimulus`＋ドシエ＋事実RAG → `GenRequest`。**現代事象は「時代翻訳（period-framing）」して `framedStimulus` を生成**（翻訳者役はHaiku可。Pass1は生stimulusを見ない）。`memory/relationalContext/sourceAgentId/participants` は空のまま**口だけ開ける**。
- 出力整形：`Draft.publicText` → `PostIntent`（X字数を考慮し単発/スレッド分割。`labels:["再現/シミュレーション"]`）。

**受け入れ基準**
- 1本のニュースを入力 → `PostIntent`（dryRun=true）まで一気通貫。
- 新機能追加が「入力アダプタ＋出力type の追加」で済む構造になっている（ペルソナ核を触らない）。

## M4. ガード（モデレーション）＋ラベリング

**タスク**
- `guard`：投稿前モデレーション（`05`§2）を独立呼び出しで実装（`allow|block|needs_edit`）。逐語ガードと合流。
- ブロック/要修正は再生成へ。判定ログ保存。

**受け入れ基準**
- 危険サンプル（中傷・自傷助長・誤情報・アナクロ）を**確実に block**。
- すべての出力が guard を通過（バイパス経路が存在しない）。

## M5. 出力アダプタ（X）＋承認キュー＋段階ロールアウト

**実装範囲（A/B のみ。C は無効化フラグで実装）**
- **X クライアント**（`src/io/out/x`）：`twitter-api-v2`（OAuth1.0a User Context）で投稿/削除。
  - **冪等キー**（インメモリ）で二重投稿防止。
  - **スレッド原子性**（`01` §8-5）：単発優先／部分失敗の第一策＝**未完マーク＋停止（killswitch 連動）**、削除は**レート余裕時のみベストエフォート**。
  - **dryRun フラグ**で `MockXClient` 切替（既定 true・実投稿は明示）。
  - **長さプリフライト**：`channels.yaml` 上限超過時は `toPostIntent` がスレッド分割。
- **承認キュー**（`src/approval`）：`IApproval` 抽象 + `DiscordApproval`（webhook 候補投稿 → Bot が ✅❌🛑 を初期付与 → REST ポーリング・**Bot 自身のリアクションは除外**・**30 秒間隔**・1 時間 timeout）+ `MockApproval`。
- **Killswitch**（`src/safety/killswitch`）：`IKillswitch` 抽象 + `FileKillswitch`（`.killswitch` ファイル）+ `InMemoryKillswitch`（テスト）。**事前チェック ＋ 承認後 race 再チェック**で必ず投稿を遮断。
- **監査ログ**（`src/store/audit`）：`IAuditLog` 抽象 + `SqliteAuditLog`（`better-sqlite3`）+ `MirroringAuditLog`（Discord ミラー：block/kill/post 失敗/成功）+ `InMemoryAuditLog`（テスト）。
- **パイプライン統合**（`src/pipeline.ts`）：`runFullFlow(stimulus, opts, deps)` = build → core → postGate → audit → 承認 → killswitch 再チェック → X 投稿 → audit。**全出力がこの一本道を通る**。
- **CLI**：`post:manual`（A）／`cron`（B）／`kill`／`unkill`／`delete`／`audit`。
- **設定**：`config/x.yaml`（dryRun・autonomous・mirror_success・length_preflight・OAuth env 名・killswitch_recheck_before_post 等）／`config/discord.yaml`（webhook/Bot/Channel env 名・reactions・timeout/poll 間隔・embed メタ）／`config/rss.yaml`（B プロファイル・avoid_keywords）。
- **C（自律投稿）はコードのみ・既定 false**。`xConfig.autonomous=false` を運用上厳守。

**受け入れ基準（M5）**
- `build/typecheck/lint/test` 緑。Discord ポーリングの **Bot ID 除外**を単体テストで担保（`approval/discord.test.ts`）。
- **dry-run e2e**（X モック）：`npm run post:manual --` で stimulus → 生成 → ゲート → 承認 → killswitch → MockXClient.post → audit が記録されるところまで一気通貫。
- **killswitch ON 時**：投稿経路が必ず止まり、audit に `killswitch=blocked` ＋ Discord ミラー（モック）が呼ばれる。
- **承認後 race**：承認後に killswitch ON → 投稿前再チェックで止まる（pipeline.m5.test）。
- **スレッド部分失敗**：未完マーク＋停止＋ベストエフォート rollback（mock 試験）。
- ランブック（README）に①X Read and Write 権限、②Discord Bot Intent と権限、③OAuth1.0a User Tokens 発行手順を明記。
- **ここで停止し報告**。実投稿は行わない（**初回投稿の儀**はユーザー同伴）。

---

## “まだ作らない”リスト（明示）

シーム（差し込み口）だけ用意し、**実装しない**：
- エピソード記憶 / ベクトルRAGでの過去会話引き出し（→ 文脈アセンブラの `memory`）
- 感情パラメータ / 関係性の動的変化（→ 文脈アセンブラの `relationState`）
- 複数エージェント / グループダイナミクス（→ `presentParticipants`）
- 機能バックログ（なぜ名文か・合評・真贋クイズ・添削・日記連載 等）（→ 入力アダプタ＋出力type）

## テスト・運用メモ

- 単体：型・逐語ガード・時間錯誤（アナクロ罠で漏れない）・モデレーション（危険を block）。
- 結合：`pipeline.ts` で `Stimulus → … → PostIntent(dryRun)` の一気通貫。
- 失敗時は安全側（投稿しない）に倒す。LLM/X の例外を握りつぶさずログ。
- 秘密は `.env`。`DRY_RUN` の既定 true をテストでも維持。

## 最初の一歩（Claude Code への具体指示）

> 「`docs/` を読み、`CLAUDE.md` の規約に従って **M0→M1** を実装せよ。まず M0 のスキャフォールドと `src/types.ts`（`01`§3 の契約）を作り、次に M1 のペルソナ核を、`03_SOSEKI_DOSSIER.md` を `assets/persona/soseki/dossier.yaml` に具体化したうえで実装。`assets` のダミーが必要なら最小の漱石コーパス断片で代用し、dry-run でゴールドセットを生成できる状態にせよ。実投稿（M5）は行わないこと。」

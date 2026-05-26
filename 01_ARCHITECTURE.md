# 01. アーキテクチャ設計書

## 1. 全体パイプライン

```
[入力アダプタ] → Stimulus → [文脈アセンブラ] → GenRequest → [ペルソナ核] → Draft → [ガード/整形] → PostIntent → [出力アダプタ]
  ニュース/名文/             記憶・関係・感情・        ★最重要★      本音/建前   モデレーション      投稿/リプライ/
  メンション/投稿            登場人物・時代翻訳(period-framing)    時間錯誤    逐語チェック       スレッド/引用
```

## 2. 三層シーム・モデル（拡張の要）

「入力→ペルソナ→出力」の素朴な2層では、後で足す**記憶・関係・感情・本音建前・安全**が収まらない。これらは I/O の“間”に住む。拡張ポイントは3か所：

- **入力／出力アダプタ**：機能ごとに増える差し込み口。
- **文脈アセンブラ（“間”その1）**：生成前にコンテキストを組み立てる。MVPでは薄い。**記憶・関係性シミュは将来すべてここに刺す。**
- **ガード（“間”その2）**：生成後の検閲・整形。モデレーションと逐語チェック。

> ペルソナ核と I/O はこれらを**知らない**まま保つ。これが「機能を後から無改修で足せる」根拠。

## 3. データ契約（TypeScript）

これらの型を固定することが拡張性の核。**実装はこの契約に従うこと。**

```typescript
// ── 入力：あらゆる機能はこれに正規化される ──
interface Stimulus {
  kind: "news" | "passage" | "mention" | "freeform"; // 将来: "counsel" | "quiz" | "diary" ...
  content: string;            // ニュース本文 / 名文 / ユーザー投稿 / 自由テキスト
  source?: string;            // URL・出典
  author?: string;            // メンション主（将来用）
  threadContext?: string[];   // スレッドの流れ（将来のグループ会話用）
  occurredAt: string;         // ISO8601（“受信”時刻。人格の認識時刻ではない）
  meta?: Record<string, unknown>;
}

// ── 文脈アセンブラが組み立てる、生成への要求 ──
interface GenRequest {
  stimulus: Stimulus;         // 生の入力。知識漏洩防御のためPass1には直接渡さず、モデレーション/監査用に保持
  framedStimulus?: {          // 間1「時代翻訳」結果。Pass1はこれを優先参照（無ければ生stimulus）
    rendering: string;        // 明治人が知覚しうる、抽象化・脱近代化した事象の叙述（捏造でなく抽象化）
    foreignTerms?: string[];  // 「珍奇な舶来語」として一度だけ掲げてよい現代語（Pass2が利用）
  };
  personaId: string;          // "soseki"
  facts?: RetrievedFact[];    // 事実RAGの結果（表面でなく“事実”のみ）
  routedAnchors?: string[];   // 文脈アセンブラが解決したアンカー手掛かり（recency多様化の結果）。無ければ核が自前ルーティング
  outputBudget?: OutputBudget;// 出力チャネルの長さバジェット（config/channels から解決）。Pass2が長さ目標に従う
  memory?: MemoryItem[];      // MVPでは空配列（将来の記憶）
  sourceAgentId?: string;     // 発話相手がエージェントの場合（Phase3）。MVPはundefined
  relationalContext?: {       // Phase3予約。MVPはundefined。型は凍結せず想定内容のみ明記：
    // affinity（好悪）/ tomState（心の理論＝相手の内心推定）/ standpointDiff（立場差）等
    [k: string]: unknown;
  };
  presentParticipants?: string[]; // MVPでは undefined（将来のグループ）
  taskHint?: string;          // 出力意図のヒント（例 "ニュースへの所感"）
}

// ── ペルソナ核の出力 ──
interface Draft {
  innerMonologue: string;     // 本音・推論の場。MVPでは投稿しない（資産として保持）
  publicText: string;         // 建前・公開発話（まだ整形前の素のテキスト）
  citations?: Citation[];     // 事実主張の根拠（内部検証用）
  usedAnchors?: string[];     // どの世界観アンカーで考えたか（評価用）
}

// ── ガード/整形後、出力アダプタへ渡す投稿意図 ──
interface PostIntent {
  type: "post" | "reply" | "thread" | "quote"; // 将来 type を増やす
  segments: string[];         // 1要素=単発、複数=スレッド
  inReplyTo?: string;
  quoteId?: string;
  labels?: string[];          // 例 ["再現/シミュレーション"]
  dryRun: boolean;            // 既定 true
}

interface RetrievedFact { claim: string; source: string; confidence: number; anchors?: string[]; } // anchors=ルーティング用タグ
interface Citation { text: string; source: string; }
interface MemoryItem { summary: string; when: string; salience: number; }

// 出力チャネルの長さバジェット（文脈アセンブラが config/channels.yaml から解決して GenRequest に注入）
interface OutputBudget {
  channel: string;   // "standard"（全角〜140＝単発1ツイート）| "long"（Premium長文）
  maxChars: number;  // 全角換算の目標上限。Pass2 がこれに従う（強制切詰めはしない＝声優先）
  note?: string;     // Pass2 への補足（単発で収める 等）
}
```

## 4. コンポーネント責務

| コンポーネント | 責務 | MVP |
|---|---|---|
| 入力アダプタ | 外部入力を `Stimulus` に正規化 | 手動＋簡易RSS/News（`src/io/in/`）→ `kind:"news"` |
| 文脈アセンブラ | `Stimulus`＋人格設定＋事実RAG → `GenRequest` | 事実RAG＋アンカー・ルーティング＋**period-framing（news のみ・翻訳者=Haiku）**。**反復抑制(recency)と出力長(channel)の状態はここに住む**（核は状態を持たない）。memory/relationは空（Phase3-4） |
| **ペルソナ核** | `GenRequest` → `Draft`（二段生成・時間錯誤・逐語回避） | **全力で作り込む** |
| ガード/整形 | モデレーション＋逐語チェック＋`PostIntent` 整形 | **実装済**：投稿前ゲート（独立Haikuモデレーション＋逐語＋アナクロ・バックストップ、fail-closed）＋`PostIntent`整形。`src/pipeline.ts` で全出力が通過（バイパス無し）。block→再生成(最大N)→不通過はハードblock＋アラート |
| 承認キュー | 候補を人手に提示し allow/block/kill/timeout を返す | **実装済（M5）**：`IApproval` 抽象 ＋ Discord 実装（webhook + Bot ポーリング・**Bot 自身のリアクションは除外**・1h timeout）＋ Mock |
| Killswitch | 全投稿前の最後の砦 | **実装済（M5）**：`IKillswitch` 抽象 ＋ File 実装（ローカル）。**事前＋承認後 race 再チェック**で必ず遮断。C 昇格時に SSM へ差替 |
| 監査ログ | 全 phase のイベントを永続化＋ミラー | **実装済（M5）**：`IAuditLog` 抽象 ＋ SQLite 実装＋Discord ミラー（block/kill/post失敗/成功）。C 昇格時に RDS へ差替 |
| 出力アダプタ | `PostIntent` を X へ（or dry-run 出力）。**スレッドは原子的に投稿** | **実装済（M5）**：`IXClient` 抽象 ＋ `twitter-api-v2`（OAuth1.0a）／ Mock（dryRun/テスト）。冪等キー・スレッド部分失敗の未完マーク＋停止・delete はベストエフォート |
| ストア | `since_id`・投稿ログ（**personaId で鍵を切る**） | 最小 |
| ペルソナ・レジストリ | `id` から任意のドシエをロード＋形式検証し `PersonaCore` を生成 | 1体（漱石）だが多人物前提のIF |

## 4.1 複数人物への拡張（ペルソナ・レジストリと共有資産）

人物は段階的に増える前提（漱石→芥川→太宰…）。**人物追加が「ドシエ・フォルダのドロップイン」で完結**するよう、次を守る。

- **ペルソナ・レジストリ**：`personaId` から `assets/persona/<id>/dossier.yaml` をロードし、**スキーマ検証（Zod等）**してから `PersonaCore` を生成。漱石をハードコードしない。壊れた/未完のドシエは起動時に**大声で落ちる**。
- **人物別の鍵分け**：ストア（`since_id`・投稿ログ・監査・将来の記憶）と X アカウント資格情報、評価ゴールドセット（`eval/gold/<id>/`）はすべて `personaId` 別。
- **関係グラフは“共有資産”**：誰が誰を敬愛/反発するかは**人物横断**なので、どのドシエにも入れず `assets/relationships.yaml`（史実ベース）に置き、**文脈アセンブラが読む**。
- **越境フィルタ**：スレッドに他者が居ても、各人格は**自分の認識境界内でしか相手を知らない**（漱石は太宰の作品を知らない）。文脈アセンブラが `presentParticipants` を各人格の `epistemic_boundary` で濾す。
- **設定の分離**：方法の共有設定（n-gram閾値・再生成回数・judgeルーブリック・モデル版）は `config/`、人物別は `assets/persona/<id>/`。
- **関係性の型は Phase 3 で確定**：`relationalContext` / `sourceAgentId` は**スロット予約のみ**（早すぎる型固定を避ける）。MVPでは undefined。想定内容（affinity / tomState / standpointDiff）はコメントで明記に留める。

## 5. MVP と将来の切り分け

| 項目 | MVP | 将来（シームのみ用意） |
|---|---|---|
| 入力 | 手動/ニュース | RSS自動・メンション・ハッシュタグ・投稿 |
| 文脈 | 事実RAG＋時間錯誤枠 | エピソード記憶・感情/関係・登場人物 |
| ペルソナ核 | 二段生成・time-displacement・逐語ガード | 文体FT（同インターフェース裏で差替） |
| 出力 | post（単発/スレッド） | reply・quote・複数typeの演出 |
| エージェント | 漱石1体 | 複数＋共存メタ設定＋相関図 |

## 6. 推奨ディレクトリ構成

```
.
├── CLAUDE.md
├── .env.example
├── package.json  tsconfig.json
├── config/                     # 共有の方法設定（n-gram閾値・再生成回数・judge・モデル版/プロバイダ）
├── assets/
│   ├── persona/<id>/           # 人物別ドシエ: dossier.yaml, exemplars/, blocklist.txt, facts/, corpus/
│   │   └── （例: persona/soseki/）
│   └── relationships.yaml      # 人物横断の関係グラフ（史実ベース・共有資産）
├── src/
│   ├── io/            # 入力・出力アダプタ（in/ out/）
│   ├── context/       # 文脈アセンブラ（事実RAG, 時間錯誤枠, 関係グラフ, 越境フィルタ）
│   ├── persona/       # ★ペルソナ核＋レジストリ：registry, dossier loader/validator, 二段生成, 逐語ガード呼び出し
│   ├── guard/         # モデレーション＋逐語チェック＋整形
│   ├── store/         # since_id・投稿ログ・監査・承認キュー（personaId別）
│   ├── llm/           # LLMクライアント抽象化（Anthropic直/Bedrock/OpenRouter, リトライ・タイムアウト）
│   └── pipeline.ts    # 上記を接続
├── eval/gold/<id>/    # 人物別ゴールドセット・指標・dry-runランナー
└── docs/              # 本ドキュメント群
```

## 7. 技術選定の根拠（要点。詳細は `07_TECH_STACK_AND_INFRA.md`）

- **クラウドは AWS**（EventBridge Scheduler → Lambda(コンテナ)／必要に応じ ECS Fargate）、DBは **PostgreSQL + pgvector**。
- **LLMは `src/llm/` で抽象化**：開発=Anthropic直（Opus 4.x）／本番=Bedrock（パリティ確認後）／予備=OpenRouter。**版を固定**し、**dossierは prompt caching**。生成=Opus、モデレーション/judge=Haiku。
- **MVPは prompt＋few-shot＋事実RAG＋逐語ガード**。文体ファインチューンは**同じペルソナ核インターフェースの裏に後から差し替え**（発動条件は `04_EVALUATION.md`）。
- **dry-run 既定**：ペルソナ作り込みを“投稿”から切り離し、高速に反復する（最重要の開発レバー）。
- Node/TS はオーケストレーション用途。人格品質はモデル＋データ＋プロンプトで決まり、言語非依存。

## 8. 不変条件（実装時に守る）

1. ペルソナ核は `GenRequest → Draft` の純粋関数的インターフェース。副作用・I/O・グローバル状態を持たない。
2. すべての投稿は `guard` を通過する。バイパス経路を作らない。
3. `dryRun` の既定は true。実投稿は明示フラグ＋環境変数でのみ。
4. ペルソナ資産は `assets/` のデータ。コードにハードコードしない。
5. **スレッド投稿は原子的**：可能なら単発を優先。スレッド時は事前にレート余裕を確認し、各 tweet ID を記録しつつ逐次投稿。**冪等キー**で二重投稿を防ぐ。途中失敗時の対応は次の順で——
   - **第一策＝未完マーク＋アラート＋停止（キルスイッチ連動）**。X API は **DELETE もレート制限が厳しく**、失敗主因がレート到達なら直後のロールバック削除も弾かれるため、自動削除を主軸にしない。
   - **二次策（ベストエフォート）＝レート余裕がある時のみ投稿済みを削除**。
   - 原則：**沈黙のまま壊れたスレッドを残さない**（完走・通知停止・条件付き削除のいずれか）。
6. **知識漏洩の防御**：Pass1 は `framedStimulus`（時代翻訳済み）を優先参照し、無ければ生 stimulus。**生 stimulus（現代の生情報）を Pass1 に直接渡さない**。生は間1で時代翻訳し、原本はモデレーション/監査用に保持する。

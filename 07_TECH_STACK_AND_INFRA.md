# 07. 技術スタックとインフラ

> 主対象クラウドは **AWS**（チームの実績5年）。ただし設計はクラウド非依存に保ち、参照用に GCP マッピングも併記する。**最優先は「高品質なペルソナ」**であり、技術選定はその目的に従属する。

## 0. ワークロードの性質

低レイテンシWebアプリではなく、**定期実行（cron）＋ポーリングのバッチ型ボット**。最適化対象は「確実なスケジューラ」「数十秒〜数分のジョブ余裕」「安全なロールアウト」「LLMコスト低減」「人物別スケール」。重い計算はLLM側（外部）にあり、自前の計算は接着剤に過ぎない。

## 1. LLM アクセス層（品質を左右する最重要決定）

**原則：経路（Anthropic直 / Bedrock / OpenRouter）は出力品質を変えない。** 品質を決めるのは「最良モデル × 品質に効く機能（prompt caching・拡張思考） × バージョン固定（声のドリフト防止）」。

### 1.1 プロバイダ抽象化（必須・可逆性の保険）

`src/llm/` を単一インターフェースにし、経路を差し替え可能にする。

```typescript
interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;   // messages, system(cacheable), model(pinned), thinking?
}
// 実装: AnthropicDirectClient | BedrockClient | OpenRouterClient（同一IF）
// 設定で provider と model(固定スナップショット) を選ぶ。
```

### 1.2 フェーズ別の経路（推奨）

| フェーズ | 経路 | 理由 |
|---|---|---|
| **開発・ペルソナ作り込み** | **Anthropic 直** | 最新モデル・全機能を最速・フルで。dossierの **prompt caching** で大量反復のコスト減。版を明確にpin。 |
| **本番運用** | **AWS Bedrock**（パリティ確認後） | IAM/Secrets/VPC/CloudWatch/一括請求、**データがAWS境界を出ない**統治性。AWS実績を活かす。 |
| **予備/実験** | **OpenRouter** | 障害時フォールバック、judge/モデレーション用の他モデル実験、声の比較。**ペルソナ生成の主経路にはしない**（版安定性のため）。 |

**Bedrock移行のゲート（1つだけ）**：作り込んだのと同じ **Opus 4.x スナップショットが対象リージョンのBedrockで提供され、prompt caching 等の機能パリティがある**ことを確認。満たすまでは本番もAnthropic直で運用。

### 1.3 モデル・ルーティング（コスト×品質）

- **人格生成（Pass1/Pass2）＝ Opus 4.x**（最良）。
- **モデレーション・judge・分類 ＝ Haiku 4.5**（安価・高速）。
- どの経路でも Claude ファミリーで実現可能。

### 1.4 品質エンジニアリングの鉄則

- **チューニング中はモデル版をpinして凍結。** 評価合格時のスナップショットを固定し、モデル更新は**再評価してから昇格**。裏でモデルが変わると声がドリフトする。
- **dossier/system prompt は prompt caching 対象**にする（毎生成で再利用する最大の前置き＝最大のコスト削減）。

## 2. コンピュート / 実行基盤（AWS）

生成パイプは二段生成＋モデレーション＋再生成で**数十秒**。**Lambdaの15分上限に余裕で収まる**。

| 役割 | 推奨（AWS） | 備考 |
|---|---|---|
| スケジューラ | **EventBridge Scheduler** | cron トリガ |
| 生成ジョブ | **Lambda（コンテナイメージ）** | sub-15分。最も簡単。多人物を1回で直列生成して超えそうなら下記へ |
| 長時間/バッチ | **ECS Fargate（スケジュールタスク）** / AWS Batch | 数分超・細制御 |
| 常駐サービスが要る場合 | **App Runner**（≒Cloud Run） | ポーリング常駐等 |

> MVP の最小：EventBridge Scheduler →（手動投入ニュースを処理する）Lambda(コンテナ) → 投稿（dry-run）。これで足りる。

## 3. データストア

- **Amazon RDS for PostgreSQL** または **Aurora PostgreSQL**（どちらも **pgvector** 対応）。状態管理（`since_id`・投稿ログ・承認キュー）と将来のエピソード記憶（ベクトル）を**1つのPostgresに同居**。
- クラウド非依存にしたいなら **Supabase**（PG+pgvector）も可。MVPは単一PG/SQLiteで十分。
- **すべて personaId で鍵を切る**（投稿ログ・since_id・Xアカウント資格情報・記憶）。
- **MVPでは pgvector（ベクトル検索）も Web検索も不要**：生成は dossier 常駐＋小さなキュレーション事実で行う。青空文庫の本文DLは**逐語ガード用のローカル保持のみ**（生成RAGではない）。**Web検索は時間錯誤の結界を壊すため使わない**。ベクトルは Phase 4 のエピソード記憶で導入（詳細は `02 §4.2`）。

## 4. 周辺（AWS）

- 秘密: **Secrets Manager** / SSM Parameter Store。`.env`(dev)。
- レジストリ: **ECR**。ログ/監視/アラート: **CloudWatch**。
- キュー/オーケストレーション（必要時）: **SQS / Step Functions / EventBridge**。
- **キルスイッチ**: SSM Parameter or DB1行で**全投稿を即時停止**。

## 5. X（Twitter）API ＝ 隠れコストの本丸

- 現在は**有料ティアが実質前提**（無料は読み取りが極小）。**ハッシュタグ/メンション取得＝読み取り**が要る機能はBasic相当の月額が発生しやすい。
- **MVP方針：投稿のみ（手動投入ニュース→投稿）。読み取り機能（相談・メンション・ハッシュタグ）は Phase 2 へ後ろ倒し**して、X API課金の発生を遅らせる（`00_OVERVIEW.md` のロードマップと整合）。
- レート上限・人物別アカウント・パロディ/bot 明示（`05`）に留意。

## 6. 運用安全インフラ（自律公開ボットに必須・詳細は `05`）

- **人手承認キュー（ロールアウト用）**：初期は全自動にせず、生成→DB(承認待ち)→Slack/Discord通知→**承認後に投稿**。信頼が貯まったら自律へ昇格。
- **監査ログ**：全生成（本音/建前）＋モデレーション判定を保存。
- **キルスイッチ**＋**アラート**（投稿失敗・API異常・block急増）。

## 7. コストの形と効きどころ

支配項：**① X APIティア（月額固定が最大）→ ② LLM（Opus×2パス×再生成）→ ③ 計算/DB（小）**。低頻度（1人物・数投稿/日）なら②③は小。レバー：**dossierのprompt caching**、**guard/judgeをHaiku**、**読み取り機能をPhase 2へ後ろ倒し（①の発生遅延）**、夜間バッチ集約。

## 8. クラウド非依存マッピング（参照）

| 役割 | AWS（採用） | GCP（参照） |
|---|---|---|
| スケジューラ | EventBridge Scheduler | Cloud Scheduler |
| ジョブ実行 | Lambda(コンテナ) / ECS Fargate | Cloud Run（Job/Service） |
| DB+ベクトル | RDS/Aurora PostgreSQL + pgvector | Cloud SQL/AlloyDB + pgvector |
| 秘密 | Secrets Manager / SSM | Secret Manager |
| レジストリ | ECR | Artifact Registry |
| ログ/監視 | CloudWatch | Cloud Logging/Monitoring |
| Claudeネイティブ | Bedrock | Vertex AI |

## 9. MVP 参照アーキテクチャ（Phase 1）

```
[EventBridge Scheduler]
        | (cron)
        v
[Lambda(コンテナ): pipeline]
   手動/ニュース → Stimulus → 文脈アセンブラ(事実RAG)
        → ペルソナ核(LlmClient=Anthropic直, Opus, dossierキャッシュ)
        → guard(モデレーション=Haiku + 逐語ガード)
        → 承認キュー(初期) → 出力アダプタ(X, dry-run既定)
        |
   [RDS/Aurora PostgreSQL + pgvector]  (personaId別: since_id/投稿ログ/監査/承認)
   [Secrets Manager]  [CloudWatch]  [SSM: kill-switch]
```

Phase 2 以降：読み取り（メンション/ハッシュタグのポーリング）を追加、本番LLMをBedrockへ（パリティ確認後）、記憶/関係性を文脈アセンブラに接続、複数人物へ。

## 10. ホスティング段階と実装差替（M5・A/B → C）

M5 は**ローカル運用前提**（手元 cron／PowerShell・launchd）で A/B を回す。C（自律投稿）はコードを入れて**フラグ無効**で保留し、運用熟成後に AWS へ移行する。

| レイヤ | A/B（手元・現状） | C（AWS 昇格時） |
|---|---|---|
| スケジューラ | crontab / launchd / Task Scheduler | EventBridge Scheduler |
| 実行 | `npm run cron`（Node プロセス） | Lambda（コンテナ） / ECS Fargate |
| Killswitch | `FileKillswitch`（`.killswitch`） | `SsmKillswitch`（SSM Parameter） |
| 監査ログ | `SqliteAuditLog`（`better-sqlite3`） | `RdsAuditLog`（RDS PostgreSQL） |
| 承認 UI | Discord webhook + Bot | 同じ（または Slack 等） |
| X | `twitter-api-v2`（OAuth1.0a） | 同じ |

**インターフェース抽象**（`IKillswitch` / `IAuditLog` / `IApproval` / `IXClient`）により、C 昇格時はファクトリの差替のみで実装が切り替わる（呼び出し側＝`runFullFlow` は不変）。

C 昇格の前提：A/B が一定期間事故 0／承認率と却下理由の傾向確認／AWS 側の監視・アラート・キルスイッチが整備済み。詳細は `05` 運用ランブック。

# verbatim_corpus（逐語ガード用コーパス）

逐語コピー・ガード（docs/02 §5）の **distinctive n-gram 照合専用**。生成（RAG）には渡さない。

- 本文（`*.txt` / `*.meta.json`）は **重く・パブリックドメイン・再取得可能**なため **`.gitignore`**。
- 取得元の台帳は **`manifest.json`**（コミット対象）。作品名・青空文庫カード番号・取得元URL・字数・取得時刻を記録。
- `_seed_famous_lines.txt` はオフラインでも distinctive 有名句を照合できる常時シード（`fetch-corpus` が毎回書き出し）。

## 再取得
```bash
npm run fetch-corpus
```
青空文庫（著者カード 000148＝夏目漱石）から主要作の本文を**一度だけ**取得し、ルビ・注記を除去して保存する。
ランタイムの Web 検索ではない（時間錯誤の結界を壊さない）。

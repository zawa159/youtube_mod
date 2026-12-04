# youtube_mod の開発ルール

作業前に [AddonPrograms の共通ルール](../AGENTS.md) を確認してください。

Git 運用は [共通ルールの Git と作業報告](../AGENTS.md#git-と作業報告) に従う。開発・修正と自動テストの後に `TASKS.md` を更新し、個別承認なしで `dev` へのコミットと `origin/dev` への push まで行う。実機確認は公開後に依頼する。今後の個別指示に明示された push 禁止は優先する。正式版の `main` / `master` への反映はユーザーの実機確認と明示承認の後に行う。

- プロジェクトルートから `npm.cmd --prefix e2e test` を実行します。Node.js、既存の Python Playwright、実拡張の E2E を順に実行します。
- 手動確認には `npm.cmd --prefix e2e run preview` を使用します。[手順](e2e/README.md)を参照してください。
- 自動テストは模擬ページを使います。実サイトやログインに依存する項目は専用プロファイルの preview または通常の Chrome で手動確認します。通常の Chrome の起動、認証、実サイトの自動調査条件は [実サイトテスト手順](e2e/REAL_SITE.md) を参照してください。
- 配布用 ZIP には `e2e/` と `tests/` を含めません。依存関係、仮想環境、レポート、ブラウザプロファイルは Git 管理対象外です。

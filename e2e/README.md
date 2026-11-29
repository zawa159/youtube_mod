# youtube_mod の自動テストと preview

## セットアップ

Windows PowerShell で `youtube_mod` のルートから実行します。Node.js 20 以上と Python 3.15 を使用します。次は uv でプロジェクト専用の Python 環境を作る手順です。

~~~powershell
cd e2e
npm.cmd ci
npx.cmd playwright install chromium
uv venv --python 3.15 .venv
uv pip install --python .venv/Scripts/python.exe -r requirements.txt
.\.venv\Scripts\python.exe -m playwright install chromium
cd ..
~~~

既に Python 3.15 があり uv を使わない場合は、同じ場所で `python3.15.exe -m venv .venv` を実行し、`.\.venv\Scripts\python.exe -m pip install -r requirements.txt` で依存関係を導入できます。通常は Python 版 Playwright が指定する Chromium を使用します。既存の手順で別の Chromium を使う場合は `CHROMIUM_PATH` で実行ファイルを指定できます。

## 自動テスト

~~~powershell
npm.cmd --prefix e2e test
~~~

| コマンド | 確認範囲 |
| --- | --- |
| `npm.cmd --prefix e2e run test:unit` | 既存の Node.js テスト。Chrome API スタブで URL 加工、右クリックメニュー、タブ生成などを確認 |
| `npm.cmd --prefix e2e run test:legacy` | 既存の Python 11本。模擬 DOM でメニュー、チャット、スクロール、設定保存、SPA 遷移などを確認 |
| `npm.cmd --prefix e2e run test:e2e` | 実拡張を Chromium に登録し、模擬動画ページでポップアップからの設定保存と反映、新形式チャット展開時の MAIN world によるスクロール抑止と解除を確認 |

全体コマンドは各段階を最後まで実行し、いずれかの失敗を終了コードで返します。既存テストの結果は端末に表示され、E2E の HTML レポートは `e2e/playwright-report/index.html` に出力されます。E2E は各テストで一時プロファイルを作成して終了後に削除し、YouTube の動画ページを模擬 HTML に差し替えます。

実行コマンドだけを統合し、既存テストは元の言語と検証条件を維持しています。これにより、既存のシナリオを移植による差分なしで再利用できます。セットアップには Node.js と Python の依存関係の管理が必要です。将来 Node.js に移植するとセットアップやレポートを共通化できますが、細かい UI・時刻・描画のアサーションを同等に移し、現行テストと突き合わせる作業が必要です。

## preview と実サイト確認

~~~powershell
npm.cmd --prefix e2e run preview
npm.cmd --prefix e2e run preview -- 'https://www.youtube.com/watch?v=動画ID'
~~~

2行目は動画ページも開きたいときに代わりに使い、動画ID を置き換えます。専用プロファイル `e2e/.preview-profile/` で画面付き Chromium と設定画面を開きます。Chromium のウィンドウを閉じると終了します。ログインが必要な確認は、このブラウザで手動で行います。

- 新形式チャットのある動画を通常・シアター両方で開き、初回スクロール、暗転、プレイヤー幅を確認する。
- ライブ間の画面遷移、全画面切替、チャットリプレイ、保存ダイアログと動画カードのメニュー操作を確認する。
- 実際の動画・チャットの再生、DOM の配信差やログインに依存する動作は preview で確認する。

仮想環境、依存関係、結果、プロファイルは Git 管理対象外です。配布用 ZIP には `e2e/` と `tests/` を含めません。

## REQ-06 ウィンドウ内フルスクリーンの手動確認

1. プロジェクトルートから `npm.cmd --prefix e2e run preview` を起動し、拡張機能の設定画面で「ウィンドウ内フルスクリーン」をオンにします。
2. 別タブで対象動画を開きます。通常モードで標準の全画面ボタンの隣にあるボタンを押し、タブとアドレスバーが残り、映像が縦横比を保って表示されることを確認します。
3. 最大化中に再生・一時停止、シーク、音量、字幕・設定メニューを操作し、同じボタンと Escape のそれぞれで元の表示に戻ることを確認します。
4. シアターモードでも最大化と復元を繰り返します。最大化中から標準シアター切替と標準フルスクリーンを操作できること、標準フルスクリーンから戻ったときに意図しない表示切り替えがないことを確認します。
5. 最大化した状態から別の動画またはホームに移動し、表示が残らず、動画ページに戻ってもボタンが一つだけ表示されることを確認します。設定をオフにするとボタンが消えることも確認します。

自動テストでは実拡張と模擬プレイヤーを使い、表示領域、同一の動画要素、クリック、Escape、通常・シアター復元、標準フルスクリーン、SPA と操作欄再生成、設定の保存・反映を確認します。実際の YouTube のボタン配置、映像や操作感、プレイヤーのバリエーションはユーザー確認待ちです。

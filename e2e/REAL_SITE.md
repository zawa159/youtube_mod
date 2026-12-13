# 通常の Chrome での YouTube 実サイトテスト

Windows の通常の Google Chrome を使い、ログインを伴う再現を専用ブラウザプロファイルで行います。既存の模擬 E2E と Chromium の preview は引き続き各自のプロファイルを使います。

| 起動方法 | 確認範囲 | プロファイル |
| --- | --- | --- |
| `npm.cmd --prefix e2e run real-site:open` | 実サイトでの手動確認、DevTools による診断 | `e2e/.real-site/profile/` |
| `npm.cmd --prefix e2e run real-site:check` | 通常の Chrome での開発版読み込み、Playwright 操作、DOM と JavaScript、画像・動画保存、再起動 | `e2e/.real-site/checks/` 内の実行ごとのプロファイル |
| `npm.cmd --prefix e2e test` | 既存の Node.js、Python Playwright、模擬 E2E | 既存テストの一時プロファイル |
| `npm.cmd --prefix e2e run preview` | 従来の Chromium の手動確認 | `e2e/.preview-profile/` |

## 初回の起動とログイン

別のPCで再開するときも、下記の手順で専用プロファイルを作成します。YouTube のログインと開発版の登録は、そのPCで設定して再起動後に確認します。現在の検証結果と未完了の項目は [TASKS.md](../TASKS.md#開発環境) を参照してください。

1. Windows PowerShell で `youtube_mod` のルートに移動し、`npm.cmd --prefix e2e run real-site:open` を実行します。通常の Chrome が専用プロファイルで開きます。
2. 開いた `chrome://extensions/` で「デベロッパー モード」をオンにし、「パッケージ化されていない拡張機能を読み込む」から、開発中の `youtube_mod` ルートを選びます。拡張の詳細または設定画面で開発版のバージョンを確認します。[Chrome の拡張機能読み込み手順](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
3. 専用 Chrome のアドレスバーから YouTube を開き、テスト専用の Google アカウントで手動ログインします。初回ログインと二段階認証はユーザーが行います。Chrome の同期は有効にせず、普段使いのアカウントやプロファイルは使いません。
4. テスト用の動画ページを開き、対象の拡張機能を操作します。ソースを変更したときは `chrome://extensions/` の拡張機能カードで再読み込みし、動画タブも再読み込みします。
5. 終了時は YouTube のタブを閉じ、専用の Chrome ウィンドウをすべて閉じます。再び同じ起動コマンドを実行し、拡張機能が表示され、YouTube がログイン済みで開くことを手動で確認します。保存先は毎回同じです。

テスト中に CAPTCHA や追加認証が表示されたら調査と記録を中断します。認証情報、Cookie、ストレージの認証データ、認証用の通信ログを読み出したり共有したりしません。専用プロファイルと記録は Git 管理対象外です。

## DOM、JavaScript、記録

Youtube_mod の Console ログを取得・共有する手順は [デバッグログの取得](../README.md#デバッグログの取得) を参照してください。

- 動画タブで `F12` を押し、Elements で対象の要素と親子関係を確認します。Console では確認対象を絞った JavaScript を実行できます。たとえば `Boolean(document.querySelector('#movie_player'))` はプレイヤーの有無だけを返します。
- 拡張のコンテンツスクリプトの状態を調べる場合は、Console の実行コンテキストから `Youtube_mod` を選びます。診断結果は症状に必要なタグ、位置、表示状態などに絞ります。[拡張機能のデバッグ](https://developer.chrome.com/docs/extensions/get-started/tutorial/debug)
- 画像は DevTools のコマンドメニュー（`Ctrl+Shift+P`）から `Capture screenshot` を選びます。動画は Windows の Snipping Tool（`Win+Shift+R`）で必要な領域を録画できます。記録が許されたテスト用コンテンツで、対象操作に必要な範囲だけを撮影します。ログイン画面、アカウント名、通知、個人情報が映る領域を含めず、ローカルの `e2e/.real-site/artifacts/` に保存します。[Chrome DevTools のコマンドメニュー](https://developer.chrome.com/docs/devtools/command-menu)・[Windows の画面録画手順](https://support.microsoft.com/en-us/windows/apps/use-snipping-tool-to-capture-screenshots)

## BUG-11 の手動比較

開発版 `1.3.0.1` のユーザー確認では、チャット付きプレミア公開動画をシアターモードで開くと画面が一時的に下へスクロールしました。通常モードとその他の確認項目は OK でした。性能改善を含む正式版 `1.3.2` を基準に追加調査を再開します。[BUG-11 の実機結果と優先検証動画](../TASKS.md#bug-11-シアターの新形式チャット)

再現調査と修正後の確認では、次のチャット付きプレミア公開動画を優先します。

- [a1yCCA9KLZY](https://www.youtube.com/watch?v=a1yCCA9KLZY)
- [rGuNrrvNisg（161秒から）](https://www.youtube.com/watch?v=rGuNrrvNisg&t=161s)

1. 専用 Chrome で、拡張なし、正式版 `main`、確認対象の開発版の順に、同じ動画・ウィンドウサイズ・再生開始位置で比較します。各試行で対象の拡張機能だけを有効にし、切り替え後は動画タブを再読み込みします。
2. 通常・シアターそれぞれで、直接アクセス、再読み込み、別動画からの遷移を確認します。拡張版を比較する場合は、チャット自動展開とチャット移動を ON にします。ページ先頭と、説明欄が画面に入るまで下へ移動した状態で、展開開始からプレイヤーの幅が落ち着くまでを確認します。最後に元の位置に戻る場合も、途中で動いたなら記録します。
3. 手動で閉じた後に自動で開き直さず、手動なら再度開けることを確認します。ホイールの通常操作、動画幅、暗転の有無、標準全画面とウィンドウ内全画面の復帰を確認します。シアターの直接アクセスと動画遷移を数回繰り返し、発生回数を記録します。
4. 動画 URL、再生開始位置、拡張と Chrome の版、ウィンドウサイズ、初期のスクロール位置、直接アクセス・再読み込み・動画遷移のどれで開いたか、試行回数と発生回数を記録します。チャット展開前、最初に下へ動いた時点、レイアウトが落ち着いた時点のスクロール位置とプレイヤー幅を比較します。デバッグ設定を ON にし、Console の `BUG-11` 行から自動展開、チャット移動、CSS 切り替え、合成 `resize`、スクロール補正の順序を確認します。共有する記録は調査対象の行に絞ります。

### 読み込み開始からの記録

直接アクセスや再読み込みで現象が起きるときは、起動時の診断アドオンを専用 Chrome に追加します。現在使っている Youtube_mod の版と設定で記録できます。

1. youtube_mod のルートで `node e2e/bug11-startup-probe.js` を実行します。生成先は `e2e/.real-site/bug11-startup-addon/` です。
2. 専用 Chrome の `chrome://extensions/` でデベロッパーモードをオンにし、「パッケージ化されていない拡張機能を読み込む」から生成先を選びます。既存の Youtube_mod は有効にしておきます。アドオンの機能は YouTube 視聴ページの読み込みから最大15秒の診断で、結果はタブのメモリに保持します。
3. 必要なら Youtube_mod のデバッグを ON にし、DevTools Console のログ保持を有効にします。前回と同じ動画、シアターモード、再生位置、画面サイズで直接アクセスまたは再読み込みします。途中でホイール等を操作せず、再現後に次のページへ移動する前に、ページ本体の Console で `copy(JSON.stringify(youtubeModBug11.stop(), null, 2))` を実行します。診断コードの貼り付けは不要です。
4. コピーした JSON をテキストエディタに貼り付け、JSON ファイルとして保存します。ファイルと動画 URL、拡張の版、ログイン有無、表示モード、直接アクセス・再読み込みの別を共有します。任意で同じ再現時の `BUG-11` ログ（`teaser:before`、`move:before/after`、`css:applied`、`resize:before/after`、`scroll:correct`）を添えます。アドオンの各記録の `t` に `navigationStartOffsetMs` を足すと、拡張ログのページ読み込み基準と比較できます。
5. 1回目で発生順が絞れない場合は、同じ版・同じ操作で「概要欄の展開」だけを「無効」にして比較します。スクロール API の呼び出しも確認する場合は `node e2e/bug11-startup-probe.js --trace-calls` で生成し直し、診断アドオンと動画タブを再読み込みします。確認後は診断アドオンを無効化します。

文書の `scrollY` と `document.scrollTop`、内側のスクロール対象、プレイヤー・概要欄・チャットのフレーム座標を照合します。概要欄とチャットのクリック時刻、配置 CSS の切り替わり、チャット親要素、フォーカス、ガード開始・終了、`scroll:correct` のうち最初の移動や復帰に先行したものを確認します。読み込み時のページ位置復元も記録に含まれるので、A・B・C の自動集計だけで判定しません。

### フレームとスクロールの記録

まず片方の優先動画で、既知の現象が出る条件を1回記録します。既存の専用 Chrome だけを使い、現在有効な拡張、ログイン有無、動画 URL と再生位置、表示モード、ページ先頭または説明欄付近、直接アクセス・再読み込み・別動画からの遷移の別を控えます。再現した条件を繰り返す際は、ブラウザのウィンドウ寸法と DevTools の配置をそろえ、発生回数と試行回数を記録します。

1. プロジェクトルートで `Get-Content -Raw -Encoding UTF8 e2e/bug11-scroll-probe.js | Set-Clipboard` を実行します。対象タブの DevTools Console でページ本体の実行コンテキストを選び、診断コードを実行します。初回は切り替えや移動を加えず、対象動画上で画面の準備をします。
2. 先頭または説明欄付近に合わせ、現象が起きる操作の直前に `youtubeModBug11.start({ variant: 'dev', login: 'signed-in' })` を実行します。ログインしていないときは `signed-out`、不明なら `unknown` を使います。異なる版の比較では `stable` または `extension-off` を指定します。ラベルは記録用です。
3. 展開からレイアウトが落ち着くまで手を止めます。記録は既定で9秒、最大15秒です。開始位置を記録途中に取り直すには、現象の前に `youtubeModBug11.mark()` を実行します。SPA 遷移を含むときは、YouTube が画面遷移で行うスクロールとチャット展開時のスクロールを、イベント順と録画で区別します。
4. `copy(JSON.stringify(youtubeModBug11.stop(), null, 2))` で結果だけをコピーします。記録は開始・最大・終了の `scrollY`、下方向への移動と復帰の時刻、各フレームのプレイヤー・チャット・説明欄の位置と寸法、スクロール対象、チャットの親要素、配置クラスと `overflow-anchor`、`resize` と ResizeObserver の通知を含みます。
5. `summary.label` の A は下へ移動したまま、B は途中で下へ移動して復帰、C は文書のスクロールが変わらず観測対象のレイアウトが変化した場合です。2 CSS px を目安に分類します。C の場合は子スクロール領域のイベントと録画も確認します。B では `observedDurationMs` を使い、A では収録終了まで観測した時間として扱います。`dropped` が 0 以外、または動画タブが背景に移った試行は記録が欠けていないか確認します。

ページを開いた直後に発生する場合は、[読み込み開始からの記録](#読み込み開始からの記録) を使います。視覚的な変化も確認するには、DevTools の Performance パネルでスクリーンショットを有効にして、再読み込み前からレイアウト安定後まで記録します。Console に貼り付けた診断コードは通常の再読み込みで消えるため、上記スクリプトは同一ドキュメント内の再現に使います。視覚記録を共有するときは、現象の前後だけを切り出します。

最初の記録で発生順が絞れない場合だけ、同じ操作を `traceCalls: true` 付きで記録します。ページ側の `scrollTo`、`scrollBy`、`scrollIntoView`、`focus` の呼び出し時刻が追加され、終了時に元に戻ります。拡張側の隔離された実行コンテキスト、ページが保持済みの関数、直接の `scrollTop` 代入はこの方法で見えない場合があります。計測中のレイアウト読み取りによる影響もあり得るため、発生有無は診断なしの録画と照合します。

`move-only` と `anchor-off` は、配置 CSS またはアンカリングを変更した比較用の記録ラベルです。まず拡張 OFF・正式版・dev を比べて発生順を絞り、必要な条件だけ独立した検証コピーで切り替えます。実サイトの最初の移動を示す記録と、可能ならスクロールが見える短い録画を残してください。

## BUG-17 の手動確認

1. `dev` の `1.3.0.2 (dev)` を取り込み、`npm.cmd --prefix e2e run real-site:open` で専用 Chrome を起動します。拡張と動画タブを再読み込みし、設定で「ウィンドウ内フルスクリーン」をオンにします。公開動画から確認します。
2. 通常モードで映像の位置・大きさとスクロール位置を確認します。拡張ボタンまたは Shift + F でウィンドウ内フルスクリーンを開きます。F11 → F11 → Escape の順に押し、映像が元の枠に戻ること、縦横比・表示位置・スクロール位置が戻ることを確認します。Esc を押す前に F11 の往復を複数回繰り返します。同じ動画をシアターモードに切り替え、同じ手順を試します。
3. F11 を使わずに開き、Shift + F と Escape でそれぞれ閉じます。開いている間に Chrome ウィンドウをリサイズし、別の試行で最大化・元のサイズへ復元してから閉じます。現在のウィンドウ幅に合った配置であることと、閉じた後にホイールでスクロールできることを確認します。
4. F 単独で YouTube 標準の全画面に入り、Escape で戻ります。関連動画をクリックして動画間を移動し、移動先でも拡張の全画面を開閉します。チャット付き動画ではチャットの表示を、Flow Chat を利用する環境ではウィンドウ内全画面中だけコメント本文が 80% になり、解除後に戻ることを確認します。
5. ずれた場合は、動画 URL、拡張と Chrome の版、通常・シアターの別、開始時と解除後のウィンドウサイズ・映像位置・スクロール位置を記録します。切り分け時は拡張の「チャット移動・シアター拡幅」を OFF にして同じ手順を試します。

## Codex からの実行

初回は [既存の Playwright セットアップ](README.md#セットアップ)に従い、依存関係と Playwright のブラウザー資材を用意します。通常の Chrome は Windows の標準インストール先から起動します。

```powershell
npm.cmd --prefix e2e run real-site:check
```

このコマンドはネットワークを遮断し、既存の模擬動画ページを返します。Chrome を操作してクリック、DOM の取得、診断 JavaScript の実行、開発版の CSS 適用を確認します。同じ一時プロファイルで Chrome を再起動し、模擬データの保持も検証します。PNG と WebM は `e2e/.real-site/checks/run-*/artifacts/` に保存され、WebM は Chrome の終了時に確定します。拡張の自動読み込みに使う CDP オプションは、この隔離された確認でのみ有効です。実サイト用プロファイルでの拡張の保持とログイン状態は、初回セットアップ後に手動で確認します。[Chrome の拡張機能用 CDP](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/)・[Playwright の動画記録](https://playwright.dev/docs/videos)

YouTube への自動アクセスを実行するには、対象となる操作について YouTube の事前の書面による許可が必要です。許可の範囲を確認できるまでは手動で再現し、共有可能な診断結果を Codex で分析します。[YouTube 利用規約](https://jp.youtube.com/t/terms)

書面による許可がある場合は、ログイン済みの専用 Chrome を閉じてから次を実行できます。対象は許可範囲内の動画1件です。

```powershell
npm.cmd --prefix e2e run real-site:inspect -- --authorized-by-youtube 'https://www.youtube.com/watch?v=動画ID'
```

コマンドは画面付き Chrome を同じ専用プロファイルで起動し、プレイヤー、シアター状態、チャットフレームの有無だけを報告して閉じます。別ページへの転送や既知の制限画面を検出した場合は終了します。ブラウザに追加認証や CAPTCHA が表示された場合は、その時点で停止してください。許可範囲内で追加の操作や撮影が必要になったときは、認証完了後の対象画面に絞って診断します。

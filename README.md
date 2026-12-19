# Camel Box v0.2.5

自分専用のファイル受け渡し所。最大5GBのファイルを12文字の受け取りコードで届ける、Cloudflare Workers / R2 ベースのセルフホスト型ファイル転送キットです。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OJ-app/camel-box)

[MIT License](LICENSE) · [導入方法](#cloudflareにデプロイ) · [使用方法](#使用方法) · [料金と利用上の注意](#料金と利用上の注意)

Camel Box はファイル転送の仕組みを配布するオープンソースソフトウェアです。開発者が利用者のファイルを預かる共有サーバーを運営するものではありません。各自のCloudflareアカウントで動作し、ファイル・利用料金は各自で管理します。

> 開発・検証版。基本動作と5GB分割転送は本番で確認済みです（テストファイルのSHA-256一致）。機密ファイルや実際の納品に使う前に確認してください。

## 仕様

- 送信は所有者のみ（`/owner`）、受け取りはアカウント不要（`/`）。
- ファイル1個につき1バイト〜5,000,000,000バイト（5GB、十進数）。100MB以下は従来の単一アップロード、100MB超は50MBずつのR2 Multipart Upload（最大100パート）。
- 受け取りコードは紛らわしい文字を除いた12文字の英数字、暗号学的乱数で生成（60ビット）。スペースの有無にかかわらず入力できます。
- Secure Drop：ダウンロード開始の許可は1回のみ。通信失敗・中断時でも復活しません。再送は所有者が新規発行します。
- Easy Drop：有効期限内なら繰り返し受け取れます。
- 有効期限：1時間、6時間、24時間、3日、7日。アップロード完了時から計算。
- 所有者は送信済みファイルを一覧確認し、無効化できます。コードは発行時にのみ表示。
- 保存上限：アップロード中・未削除ファイル含め合計10GB、100件。ソースの MAX_TOTAL / MAX_ROWS で変更可能。
- 外部アクセス解析や第三者によるアップロード機能はありません。ファイルと状態は導入者のCloudflareアカウント上で処理・保存されます。

## Cloudflareにデプロイ

### 1. 準備するもの

- Cloudflare アカウント（Workers が利用でき、R2 を有効化できること）。
- GitHub アカウント。
- 自分で決めた管理者パスワード（15〜128文字）。特別なキー生成ツールやコマンドは不要です。

R2 を初めて使う場合は、Cloudflare の画面で有効化や支払い情報の登録を求められる場合があります。無料枠の有無と使用条件は [Cloudflare R2 料金](https://developers.cloudflare.com/r2/pricing/) を確認してください。

### 2. 管理者パスワードを決める

15〜128文字の、他のサービスで使い回していない、推測されにくいパスワードを用意します。英数字や記号だけでなく、日本語の長いパスフレーズも使用できます（前後の空白、改行や制御文字は不可）。パスワード管理ツールで生成・保管する方法もおすすめです。

設定するSecretは **`OWNER_TOKEN` の1つだけ** です。これが所有者ページのパスワードになります。受け取りコードの照合用秘密鍵は、初回のAPIアクセス時にCamel Boxが自動生成して永続保存します。利用者自身が生成する必要はありません。

パスワードをGitHubや受取人へ公開しないでください。見本の `REPLACE_ME` は使用できません。

### 3. 導入手順

Deploy to Cloudflareボタンを押す↓
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OJ-app/camel-box)

1. Cloudflare にログインし、GitHub アカウントを接続・承認します。
2. デプロイ画面で、自分のGitHubに作られるリポジトリ名とWorker名を指定します（例: `camel-box`）。既存の別アプリと重複しない名前にしてください。
3. R2 バケット名を指定する欄があれば、Camel Box 専用の新しいバケットを選びます。バインディング名 `FILES` と `REGISTRY` は変更しません。既存の他用途のバケットと共用しないでください。
4. Secrets の入力欄の `OWNER_TOKEN` に、自分で決めた管理者パスワードを入力します。`wrangler.jsonc` と `.dev.vars.example` により、必要なリソースと秘密キーを案内する構成です。
5. その他設定
 - Location hint：基本的に未選択でOK
 - Build command ：空欄
 - Deploy command ：自動選択された `npm run deploy`
 - Preview command ： `npx wrangler deploy`
 - Enable Preview build ：オフ
 - Protect with Cloudflare Access ：オフ
   受取人に公開するため、アプリ全体を Cloudflare Access で保護する設定はオフにします。
6. Deploy を押し、ビルドとデプロイが成功するまで待ちます。
7. 完了後、上部タブの `Domains` から `Worker URL` の `Production` を**オン**。このURLで公開されます。   

画面の項目名や表示順は変更される場合があります。

### 4. デプロイ完了後に確認

Cloudflare ダッシュボードの **Workers & Pages** から作成したWorkerを選びます。

- **URL:** Domains & Routes 等で `workers.dev` のURLが有効か確認します。無効なら、自分のWorkerの `workers.dev` を有効化します。
- **Secrets:** Settings → Variables and Secrets に、`OWNER_TOKEN` が Secret 型で登録されていることを確認します。入力欄がなかった場合は、ここで追加して Deploy してください。平文の環境変数ではなく Secret を使います。
- **Bindings:** R2の `FILES`、Durable Objectの `REGISTRY` が設定されていることを確認します。
- **Cron Triggers:** `*/15 * * * *` が設定されていることを確認します。
- **R2:** 専用バケットのSettingsで、Public Development URL（R2.dev）が無効、公開Custom Domainsが未設定であることを確認します。ファイルを公開バケットにしないでください。

設定が確認できたら、WorkerのURLを開き、小さいテストファイルの送受信と無効化・削除を試してください。設定不足の状態ではAPIが利用できません。

公式資料：[Deploy to Cloudflare](https://developers.cloudflare.com/workers/platform/deploy-buttons/) / [Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## 使用方法

### 送信する（所有者）

1. 自分のWorkerのURLの末尾に `/owner` を付けてアクセスします。
2. 設定した `OWNER_TOKEN` を入力してログインします（24時間保持、ログアウトで無効化）。
3. ファイルを1つ選択し、Secure Drop または Easy Drop、有効期限を選びます。
4. 「コードを発行する」を押し、ラクダが荷物を届け終わるまで待ちます。
5. 発行された12文字のコードとトップページのURLを受取人へ安全な方法で知らせます。コードは発行時にしか表示されません。

### 受け取る

1. 送信者から受け取ったトップページのURLを開きます。
2. 12文字のコードを貼り付け、「確認する」を押します。
3. ファイル名・サイズ・期限を確認して「ダウンロード」を押します。受取人のアカウント作成は不要です。

**Secure Drop はダウンロード開始の許可が1回限りです。** 通信が切れても同じコードで再取得できません。必要なら送信者が新しいコードを発行してください。Easy Dropは有効期限内なら複数回ダウンロードできます。

### 削除する

所有者ページの「送信済みファイル」で「無効化」を押すと、新規の受け取りができなくなります。R2からの物理削除は定期処理で行われます。容量上限に達した場合は、無効化後の削除処理が完了するまで待ってから再送信してください。回収の詳細は後述の「セキュリティ設計」を参照してください。

## 料金と利用上の注意

- Camel BoxのソースコードはMITライセンスで利用できます。ただしCloudflareのサービス利用料が発生する場合があります。
- アプリの合計保存上限は10GB・100件です。これはCloudflareの無料枠や請求上限とは別で、料金がかからないことを保証する機能ではありません。
- R2は保存容量・保存期間や操作回数等に基づき利用量を集計します。削除しても、それまでに発生した利用量や操作回数は取り消されません。他のバケットの使用量、WorkersやDurable Objectsの利用量も確認してください。
- 大容量ファイルの大量転送を繰り返す場合は、アカウントの使用状況・請求情報を確認し、自己責任で利用してください。無料枠や料金は変更される可能性があります。
- [R2の料金](https://developers.cloudflare.com/r2/pricing/) / [Workersの料金](https://developers.cloudflare.com/workers/platform/pricing/) / [Durable Objectsの料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## 既存バージョンから更新

既存プロジェクトへ上書きします。設定名、R2バケット、Durable Object名、秘密キー、cronは変更不要です。
SQLiteには未作成の場合 multipart と sessions テーブルを自動追加します。既存の送信済みコードは、以前の `CODE_SECRET` を保持する限り引き続き利用できます。

**既存の `CODE_SECRET` は削除・変更しないでください。** 旧バージョンの環境では登録済みSecretを優先使用するため、更新時に管理者パスワードや受け取りコードを作り直す必要はありません。新規環境は別のDurable Object内に自動生成した鍵を保存します。旧環境の `CODE_SECRET` がなく、既存データが残っている場合は、異なる鍵への意図しない切替を防ぐためAPIを停止します。

管理者パスワードを変更したい場合や忘れた場合は、CloudflareのSecret OWNER_TOKEN を新しいパスワードに変更してDeployしてください。発行済みの受け取りコードや保存ファイルには影響しません。ただし、以前のログインセッションは使用できなくなりますが、受け取りコードは影響を受けません。自動生成鍵を保存したDurable Objectのデータを削除したり、`CODE_SECRET` を後から追加・変更したりすると、発行済みコードを使用できなくなることがあるため行わないでください。
既存の .dev.vars は上書きしないでください。先にローカルで100MB超のテストを実施し、本番はテスト用ファイルから確認してください。

### 管理者パスワードの再設定

- Cloudflare → Workers & Pages → camel-boxを開く
- Setting の Runtime variables and secrets にある OWNER_TOKEN を編集

## 分割アップロード

- 所有者認証済みのセッションのみ開始・パート送信・完了を許可。
- 50MBの一定サイズで順番に送信し、最後だけ端数。合計進捗と中断ボタンあり。ラクダが送信済みバイト数の進捗に合わせて移動し、コード発行成功時のみ箱を置きます。
- パート番号・サイズ・順序・総容量はサーバー側で検証し、ETagをサーバーが記録。全パートが揃うまで受け取りコードを発行しません。
- 一時的なパート失敗は最大3回再試行。受信確認済みパートの再送は書き直さず成功を返します。
- 同一アップロードへの並行送信と完了を排他制御します。ブラウザを閉じた後の再開には非対応。
- 中断はコードを発行せず、未完了Multipart Uploadをcronで abort します。中断済みのパート送信ロックも次回cronで回収（旧バージョンの残留分も対象）。中断通知が届かない異常終了は開始後24時間で回収、R2の未完了Multipart期限（既定7日）も保険となります。
- ダウンロードは従来どおりWorkersからストリーミング。Secure Dropは転送開始時に消費され、ネットワーク切断後の再開はできません。大容量の物理削除猶予6時間も転送完了を保証するものではありません。
- R2の料金上の無料枠とアプリの合計10GB制限は別です。アカウント全体の利用量・操作回数によって料金が発生し得ます。

## ローカル起動

Node.js 24以上を推奨。テストは Node の標準機能を利用します。

```sh
npm install
cp .dev.vars.example .dev.vars
```

`.dev.vars` の `OWNER_TOKEN` に自分で決めた管理者パスワード（15〜128文字）を設定してください。既存環境では登録済みの `CODE_SECRET` を保持してください。
リポジトリに実際のキーをコミットしないでください。

```sh
npm test
npm run dev
```

表示されたローカルURLの `/owner` で管理者パスワードを入力し、ファイルを送信。トップページでコードを入力します。

## CLIで導入する場合（任意）

1. Cloudflare アカウントで R2 を有効化します。
2. Wrangler でログインし、非公開の専用R2バケットを作成します。

```sh
npx wrangler login
npx wrangler r2 bucket create camel-box-files
npm run deploy
```

既に同名バケットがある場合、専用の別名で作成し、wrangler.jsonc の bucket_name を変更します。既存の他用途のバケットを共用しないでください。
R2.dev やパブリックアクセス用カスタムドメインは有効にしないでください。

3. 自分で決めた管理者パスワード（15〜128文字）をWorker Secretとして登録します。新規環境では他のキーは不要です。未設定・無効状態のAPIは動作しません。

```sh
npx wrangler secret put OWNER_TOKEN
```

4. デプロイ先の `/owner` で管理者パスワードを入力します。固定のトップURLを受取人へ共有します。
5. Cloudflare の cron 設定が反映されていること、R2 が非公開であることを確認します。

`OWNER_TOKEN` は管理者認証専用です。自動生成鍵は新規環境で自動管理されます。旧環境の `CODE_SECRET` は互換性維持のため保持して変更しないでください。

## セキュリティ設計

- R2 オブジェクトキーはランダムUUID。公開ダウンロードURL・署名済み直接URLを発行しない。
- 管理者パスワードと受け取りコードはURLパラメーターや永続ブラウザストレージに置かない。管理者パスワードはCloudflareのSecretで設定してログイン時に照合する。ログインは24時間有効なランダムセッションCookie（本番では Secure、HttpOnly、SameSite=Strict）で保持し、DBにはセッションIDのHMACのみを保存。ログアウトでセッションを無効化し、所有者キー変更でも旧セッションを無効化する。
- コードはDBに平文保存せず、独立した秘密鍵によるHMAC-SHA256で照合する。新規環境では暗号学的乱数から生成した32バイトの照合用秘密鍵を、ファイル状態用とは別名のDurable Objectに永続保存する。旧環境では設定済みの `CODE_SECRET` を使用する。
- Durable Objects の SQLite トランザクションで Secure Drop の取得を原子的に消費する。成功の判定は転送完了でなく転送開始許可。
- IPのHMAC単位で公開API20回/分、全体600回/分。誤った管理認証はIP8回/分、全体120回/分。固定窓方式で、IPはCloudflareの接続元ヘッダーを利用。分境界のバースト、共有IPや攻撃による利用制限の可能性あり。
- HTTPS、同一オリジンのPOST、厳格なCSP、no-store、同一オリジン限定リファラー（same-origin）、フレーム埋込禁止、添付ダウンロード、任意HTMLの実行防止、Content-Length上限。
- ファイルはWorkersで全量バッファせず、R2へストリーム保存。受信時もストリーム配信。Range/再開には対応しない。
- cron（15分ごと）が期限切れ・無効化済み・未完了ファイルを回収。Secure Dropは消費後直ちにアクセス不可、物理削除は100MB以下なら約1時間以降、100MB超なら約6時間以降。大容量Easy Dropは取得開始から6時間まで物理削除を猶予する場合があります（コードの有効期限は延長しません）。未完了アップロードは原則開始から24時間後、所有者が中断・無効化した場合はパート送信中でも次回cronで回収（開始・結合処理中は安全な終了または24時間期限を待つ）。障害中は削除が遅延する場合があります。
- ファイル・認証セッションなどの状態はメインのDurable Objectに集約し、自動生成した照合鍵のみ別のDurable Objectに保存する。R2の最大オブジェクト寿命を8日程度にするLifecycleルールをダッシュボードで別途設定すると、孤立オブジェクト対策になります（専用バケットのみ）。
- ファイル内容を検査・クライアント側暗号化する機能はない。受け取りコードを知る人はファイルを取得可能。共有経路も安全なものを利用すること。

## テストと未確認点

### 自動テスト

`npm test` による23項目の自動テストに成功しています。

Node.jsのSQLiteを使った模擬環境で、以下を検証しています。

- 管理者認証・セッション管理
- オリジン検証・レート制限
- ファイルサイズ・保存容量制限
- 受け取りコードの照合
- 同時取得の排他制御
- 分割アップロード・パート再送
- 無効化・期限切れ・中断時の削除処理
- 秘密鍵の自動生成・永続保存
- 日本語パスワード認証
- 既存バージョンとの互換性

### Cloudflare実環境での検証

- Deploy to Cloudflareによる新規導入
- 管理者パスワードのみでの初期設定
- 自動生成した秘密鍵によるファイル送受信
- 16.8MB・1.68GB・5GBのファイル転送
- 大容量ファイルのSHA-256一致
- Secure Dropの1回限りの取得
- Easy Dropの複数回取得
- 未認証アクセス・異なるOriginの拒否
- レート制限・同時取得制限
- 定期削除・中断残留データの回収

### 未確認点

大規模な負荷検証、長期間の連続運用、
第三者による独立したセキュリティ監査は未実施です。

本ソフトウェアは開発・検証段階にあり、
機密データの安全性や動作を保証するものではありません。
利用者自身の責任で運用してください。

## ライセンス

Camel Boxは [MIT License](LICENSE) で公開します。著作権表示とライセンス文を保持する条件で、利用・改変・再配布が可能です。Cloudflareの利用条件や料金は別途適用されます。

公式設定資料：
- https://developers.cloudflare.com/workers/platform/deploy-buttons/
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/r2/api/workers/workers-api-usage/
- https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- https://developers.cloudflare.com/r2/objects/upload-objects/

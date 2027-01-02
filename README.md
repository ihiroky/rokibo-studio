# Rokibo Studio

Rokibo のキーマップ、コンボ、トラックボール、ドングルのディスプレイを設定する Web アプリです。
[GitHub Pages](https://ihiroky.github.io/rokibo-studio/) で公開しています。対応ファームウェアは [zmk-config-rokibo_rev2](https://github.com/ihiroky/zmk-config-rokibo_rev2) で配布しています。

## ローカルで使う

```sh
pnpm dev
```

Chrome または Edge で `http://127.0.0.1:4173/` を開きます。
ヘッダーの「USB 接続」で右側 central または USB ドングルを選択し、「切断」で接続を終了します。
隣のプルダウンから「Bluetooth 接続」や「デモを試す」を選べます。Bluetooth 接続には Web Bluetooth 対応ブラウザと、Bluetooth 経由で Studio RPC を使えるファームウェアが必要です。USB が優先されている場合は、USB ケーブルを外すか、キーボードの入力先を Bluetooth に切り替えます。
「その他」では、対応ファームウェアの Bluetooth プロファイルの切り替え、名前変更、ペアリング解除と、USB／Bluetooth の入力の優先順位を変更できます。変更にはキーボードでのアンロックが必要です。接続していないプロファイルに切り替えると、キーボードが自動でロックします。ドングルは起動時に USB を優先します。

「その他」の「設定の初期化」は、キーマップ、キー動作、マクロ、コンボ、トラックボール、タッチパッド、ディスプレイの設定を消去し、ファームウェアの初期値に戻します。Bluetooth のペアリング、プロファイル名、入力の優先順位は残ります。ドングルから初期化する場合、センサーの設定を保存している右側が未接続なら、何も変更せずに中止します。

カーソル感度、スクロール倍率、スクロールレイヤーは1回の要求でまとめて保存し、失敗した場合は元の値を保ちます。これらの変更と、キー動作の保存には、[zmk-config-rokibo_rev2#47](https://github.com/ihiroky/zmk-config-rokibo_rev2/pull/47) 以降のファームウェアが必要です。CPI などセンサーの設定も同じように保存しますが、ドングルと右側の両方に [#48](https://github.com/ihiroky/zmk-config-rokibo_rev2/pull/48) 以降が必要です。
「トラックボール」では、最小報告間隔と、センサーが休止に移る時間・休止中の読み取り間隔も変更できます。
「操作中はセンサーを休止させない」を有効にすると、キーやボールの操作が約30秒なくなるまでセンサーを休止させません。
「タッチパッド」では、[zmk-module-virtual-touchpad](https://github.com/ihiroky/zmk-module-virtual-touchpad) によるスクロール、ズーム、スワイプの感度、向き、慣性を変更できます。`CONFIG_ZMK_VIRTUAL_TOUCHPAD_STUDIO_RPC=y` でビルドしたファームウェアが必要です。設定は接続中の機器に保存するため、右側とドングルで別の値になります。
「ディスプレイ」では、IPS 付きドングルの自動消灯、起動ロゴ、電池残量の色、キー表示の配列を変更できます。IPS 付きドングルのファームウェアが必要です。
「タッチパッド」と「ディスプレイ」の設定は、画面ごとに1回の要求でまとめて保存し、失敗した場合は元の値を保ちます。[zmk-config-rokibo_rev2#49](https://github.com/ihiroky/zmk-config-rokibo_rev2/pull/49) 以降のファームウェアが必要です。
カーソル感度、スクロール倍率、スクロールレイヤーの編集には、[zmk-module-runtime-input-processor](https://github.com/ihiroky/zmk-module-runtime-input-processor) の `rokibo__trackball` サブシステムを持つ Rokibo ファームウェアが必要です。キー動作の編集には zmk-module-runtime-behaviors の `ihiroky__runtime_behaviors` サブシステムが必要です。
キーマップでは、実機の物理配置からキーを選び、キー動作と引数を編集できます。
「適用」はページ内の下書きを更新し、「保存」でレイヤー名とキー割り当てを本体に書き込みます。
「Shift を文字に変換して表示」を有効にすると、たとえば Shift+2 を日本語 (JIS) では `"`、英語 (US) では `@` と表示します。
文字配列はホスト OS で使う配列に合わせて選択します。
キーの編集時は「Shift で入力する文字」から記号や大文字を直接選べます。

## マクロとコンボ

対応ファームウェアを入れた右側 central または USB ドングルに接続し、「マクロとコンボ」を開きます。DYA Studio の「Macro&Combo」と同じく、cormoran の Runtime Macro と Runtime Combo の2モジュールを1つの画面で編集し、まとめて保存します。デモでも同じ操作を試せます。

マクロは「マクロを追加」から作成し、タップ、押す、離す、待つの手順を並べます。保存すると、キーマップとコンボで「Runtime Macro」を選んでから、マクロを名前で指定できます。
マクロは1件ずつ、番号（スロット）を保って保存します。名前を変えても、割り当てたキーはそのまま使えます。途中で失敗すると、それまでに保存できた分を残して止まります。[zmk-config-rokibo_rev2#51](https://github.com/ihiroky/zmk-config-rokibo_rev2/pull/51) 以降のファームウェアが必要です。

コンボは次の手順で登録します。

1. 「コンボを追加」から名前を入力し、物理配列上で同時に押すキーを 2〜16 個選びます。
2. 対象レイヤーと発動時の動作を選びます。対象レイヤーを空にするとすべてのレイヤーで発動します。
3. 「適用」で下書きを更新し、「保存」でマクロとコンボの変更をまとめて機器に書き込みます。登録済みの項目は一覧から編集、無効化、削除できます。

判定時間、直前のキー入力による発動の抑制、動作を終了するタイミングは、共通設定またはコンボごとの詳細設定で調整できます。ファームウェアの初期設定では最大 8 件を登録できます。

コンボは1件ずつ、共通設定は3項目まとめて保存し、失敗した場合は元の値を保ちます。途中で失敗すると、それまでに保存できた分を残して止まります。[zmk-config-rokibo_rev2#50](https://github.com/ihiroky/zmk-config-rokibo_rev2/pull/50) 以降のファームウェアが必要です。

## キー動作

zmk-module-runtime-behaviors の Hold-Tap、Mod-Morph、Tap Dance を編集します。対応ファームウェアを入れた右側 central または USB ドングルに接続し、「キー動作」を開きます。デモでも同じ操作を試せます。

- Hold-Tap、Mod-Morph、Tap Dance は、一覧から定義を選んで判定ルールや動作を変更します。Mod-Tap と Layer-Tap は判定ルールだけを変更でき、タップ先と長押し先はキーマップで指定します。
- 「Hold-Tap を追加」などで新しい定義を作ります。保存した定義は、キーマップとコンボで選べます。Hold-Tap はファームウェアが用意した予備の定義のうち、空いている枠を使います。
- 定義には名前を付けられます。名前はキーマップ、コンボ、キー動作の画面に表示します。空欄にすると既定の名前に戻ります。
- Tap Dance と Mod-Morph は、キーマップで「Runtime Tap Dance」「Runtime Mod-Morph」を選んでから定義を指定します。割り当てたままの定義を削除すると、そのキーは何もしなくなります。
- キーマップ、コンボ、マクロのどれでも使っていない初期設定のままの定義は、一覧とキーマップの選択肢に表示しません。使っていない予備の Hold-Tap を削除すると、空き枠に戻ります。Mod-Tap と Layer-Tap は、キーマップの選択肢には常に表示します。
- 「適用」で下書きを更新し、「保存」で機器に書き込みます。「初期設定に戻す」はファームウェアの定義と名前に戻します。

## 配信

`main` への push で `.github/workflows/pages.yml` がテストを実行し、`index.html`・`src/`・`icons/` を GitHub Pages に配信します。初回はリポジトリの Settings → Pages で Source を「GitHub Actions」にします。
アセットは相対パス、メニューは URL のハッシュを使うため、`https://ihiroky.github.io/rokibo-studio/` とローカルのルートの両方で同じファイルを配信できます。

## テスト

```sh
pnpm test
```

テストでは Studio RPC を模したシリアルストリームを使い、設定の発見、読み出し、保存に送るメッセージを検証します。

## 謝辞

Rokibo Studio は [DYA Studio](https://github.com/cormoran/dya-studio/compare/main...te9no:dya-studio:main) やその周辺モジュールを参考に設計させてもらいました。メンテナの cormoran さん、DYA Studio の開発チームに感謝します。

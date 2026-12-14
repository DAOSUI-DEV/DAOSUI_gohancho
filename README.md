# ごはん帖（DAOSUI_gohancho）

食べ物や飲み物の写真を撮ってカロリーを記録し、齋藤・古谷・柿原の3人で「誰がどれだけ食べたか」を共有するアプリ。iPhone の Safari で開いて「ホーム画面に追加」して使う（Web アプリ）。URL を知っていれば Claude のアプリやログインなしで使える。

- 写真を撮る → **Claude（Sonnet 5.5）が料理と量をまとめて推定**（高精度モード。設定でAPIキーを入れた時）。料理名だけからの推定もできる
- 高精度モードを使わない時は、スマホの中のAIが料理の候補を出す（はらはちぶと同じ SigLIP・約300種）→ タップで追加
- 量は ×0.25〜×10 で調整
- 料理を探す：料理・コンビニの目安 約1,400品＋チェーン店のメニュー 996品＋日本食品標準成分表 2,538食品（はらはちぶのデータ）。成分表はグラムで入れる
- 自分で入力（kcal・P・F・C）もできる
- ひとつの料理を誰がどれだけ食べたか：3人それぞれ「なし・¼・⅓・½・⅔・全部」。各自のkcal・PFCに割合で入る
- ホーム（今日の3人＋みんなの記録）、きろく（人ごと・日ごとのリング・PFC・直近7日）、アルバム（写真の一覧・料理名で検索）、みんな（3人の比較・7日の表）
- いいね、編集、削除（3人全員の画面から消える）
- 同じ物を食べた時は、きろく画面の「○○と同じものを食べた人に付ける」で、その日の記録をまとめて別の人にも付けられる（同じ割合で付く）
- 「まとめて直す」：その日の記録 × 3人の割合を1画面で選び直せる（きろく・みんな画面から）
- 元に戻す：このスマホでした変更（記録・編集・削除・まとめて直す・ほかの人に付ける）の前の状態を、最近15回分だけスマホに残す。保存直後の「元に戻す」か、設定の「変更の履歴」から戻せる。ほかの人のスマホでした変更は出ない
- LINE で送る：料理名・kcal・誰が何割食べたかの文。写真つきで送る時は「共有」から LINE を選ぶ
- 1日の摂取目安（人ごと）は3人で共有

## しくみ（サーバーなし・費用ゼロ）

| 項目 | 設定 |
| --- | --- |
| 置き場所 | GitHub Pages（このリポジトリ）。ファイルを配るだけで、記録は置かない |
| グループ | 「グループを作る」で32バイトの鍵を作り、招待リンクの「#」より後ろにだけ入れる。「#」より後ろはサーバーにもGitHubにも届かない |
| 届け合い | 旅宴ゲームと同じ無料の公開MQTTサーバー（HiveMQ・EMQX・Eclipse）。中身は端末の中で AES-GCM（256bit）で暗号化してから送る。置き場所の名前（`g/<24桁>`）も鍵から作るので、名前・料理名・写真はサーバーに出ない |
| 保存 | 各スマホが全部の記録を手元（IndexedDB）に持つ。サーバーの保存（retained）は届け合うための置き場 |
| 書く時 | 3つのサーバー全部に置く。読むのは1つ（つながる順に HiveMQ → EMQX → Eclipse） |
| 消えていた時 | つないだ時、サーバーから消えていた記録（90日以内）は手元から置き直す。さらに「持っている記録の一覧」を送り合い、足りない分は持っている人が置き直す |
| ぶつかった時 | 記録は新しく書いた方が勝つ。いいねは人ごとに新しい方を使う（同時に押しても消えない） |
| 写真 | 長い辺480pxに縮めて（位置情報などの付加情報は消える）、記録に入れて暗号化して送る |
| 高精度モード | Anthropic の Claude API（`claude-sonnet-5-5`）をブラウザから直接呼ぶ（`anthropic-dangerous-direct-browser-access`）。写真は長い辺1024pxに縮めて送る（約1,000トークン、1枚あたり約1円の見込み）。APIキーはグループの設定に入れて、ほかの記録と同じく暗号化して3人で共有する。リポジトリには入らない。使いすぎ防止に1台1日60回まで |
| スマホの中の写真AI | 判定はスマホの中（Web Worker）。写真はどこにも送らない。初回だけ Hugging Face からAIのデータ（約230MB）をダウンロード |
| 外への通信 | このサイト、MQTTサーバー3つ、api.anthropic.com（高精度モードの時だけ）、Hugging Face（スマホの中のAIを準備する時だけ）。Content-Security-Policy でそれ以外をブロック |

### 注意

- 招待リンクを知っている人は、だれでもグループの記録を見たり書いたりできる。3人のトーク以外に貼らない
- 高精度モードのAPIキーも、招待リンクを知っている人なら使えてしまう。Claude Console で上限金額（Spend limits）を設定し、使い終わったらキーを削除する（設定の「オフにする」でグループからも消える）
- 公開MQTTサーバーは保存を保証しない。3人のスマホのどれかに残っていれば、開いた時に置き直される。全員がアプリを消すと記録も消える
- iPhone は Safari とホーム画面のアプリで保存場所が別。ホーム画面に追加したら、そのアプリで招待リンクをもう一度貼る
- LINE のトークでリンクを押すと Safari で開くように、リンクに `?openExternalBrowser=1` を付けている

## ファイル

```
index.html / app.css / manifest.webmanifest / sw.js（オフライン用）
js/      app（画面）・conf（メンバー・区分）・sync（暗号化と届け合い）・db（端末の中の保存）・claude（高精度モード）
         foods（食品の検索）・ai / ai-worker（写真判定）
data/    dishes.js・dishes-more.json・chains.json・foods.json・photo-labels.js（はらはちぶから）
vendor/  transformers（AIを動かすライブラリ）
mqtt.min.js（mqtt.js 5.15.1、旅宴ゲームから）
```

アプリを更新した時は `sw.js` の `CACHE` の番号を上げる（スマホに新しい版が届く）。

テスト用：`?net=local` で同じブラウザのタブ同士（BroadcastChannel）、`?broker=ws://…` で手元のMQTTサーバーにつなぐ。

## 公開のしかた（GitHub Pages）

1. このリポジトリを Public にする
2. Settings → Pages → Branch を `main` / `/(root)` にして Save
3. 数分後に `https://daosui-dev.github.io/DAOSUI_gohancho/` で開ける
4. 1人が「グループを作る」→「LINEで招待」で、3人のトークにリンクを送る

## 出典・ライセンス

- 食品の成分：日本食品標準成分表（八訂）増補2023年から引用（文部科学省）。料理・コンビニの値は成分表などをもとにした目安、チェーン店のメニューは各社が公開している栄養成分（出典と確認した日は `data/chains.json`）。データは DAOSUI_harahachibu のもの
- 写真判定のAI：Google SigLIP base patch16-224（Apache-2.0）。[Xenova/siglip-base-patch16-224](https://huggingface.co/Xenova/siglip-base-patch16-224) を各スマホが初回にダウンロード（このリポジトリには含めない）
- [Transformers.js](https://github.com/huggingface/transformers.js)（Apache-2.0）：`vendor/transformers/transformers.LICENSE.txt`
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)（MIT）：`vendor/transformers/ONNXRUNTIME.LICENSE.txt`
- [mqtt.js](https://github.com/mqttjs/MQTT.js) 5.15.1（MIT）：`mqtt.LICENSE.txt`

# Antigravity Quota Meter

Antigravity IDE のステータスバー右側にミニマルなアイコンを配置し、クリック時のポップアップ（QuickPick）で各モデルの**残り残量（%）**と**復活までのカウントダウン（`あと Xh Ym`）**を即座に確認できる VS Code 互換拡張機能です。

## 主な機能

- **ステータスバーを圧迫しないアイコン表示**: 通常時は `$(pulse)` アイコンのみを表示します。残量が低下（デフォルト `20%` 未満）または枯渇（`0%`）したモデルがある場合のみ、アイコンを警告色／エラー色で知らせます（設定で色変更の無効化も可能）。
- **1クリックで共有クォータプールごとの残量と復活時間を一覧**:
  - 残量割合（`remainingFraction`）と復活時刻（`resetTime`）を共有しているモデル群を自動的に1つのプール（例: `Gemini 4 / Orchestrator`, `Claude 5.5`）にまとめ、内訳付きでスッキリ表示
  - 視覚的プログレスバー＋パーセンテージ（例: `████░░░░░░  40%`）と残り時間（例: `あと 3h 30m`）
  - QuickPick 右上のボタンから「共有プールまとめ表示 ⇔ 全モデル個別表示」をワンクリック切替可能（リフレッシュボタン付き）
- **外部 API キー不要・ローカル完結**: ローカルマシン上で動作中の Antigravity Language Server (`127.0.0.1`) の `GetUserStatus` エンドポイントのみを参照します。外部ネットワーク通信やトークンのログ出力は一切行いません。

## 対応環境

- **OS**: macOS / Linux（ローカルプロセス検出に `ps` および `lsof` または `ss` を使用）
- **IDE**: Antigravity IDE（VS Code Engine `^1.85.0` 互換）

## インストール方法（VSIX から導入）

1. 本リポジトリで VSIX パッケージをビルドします（すでに `.vsix` ファイルがある場合は手順 2 へ）：
   ```bash
   npm install
   npm run build
   npm run package
   ```
   プロジェクト直下に `antigravity-quota-meter-0.2.3.vsix` が生成されます。
2. Antigravity IDE を開き、コマンドパレット（<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>）から **`Extensions: Install from VSIX...`** を実行します。
3. 生成された `antigravity-quota-meter-0.2.3.vsix` を選択してインストールします。
4. ステータスバー右側にパルスアイコンが表示されます。クリックすると各モデルの残量と復活時間が開きます。

## 設定項目（Settings）

| 設定キー | 型 | デフォルト | 説明 |
| :--- | :--- | :--- | :--- |
| `antigravityQuota.autoRefreshIntervalSeconds` | `number` | `120` | バックグラウンドでアイコンの警告状態を更新する間隔（秒、最小実効間隔 15 秒）。`0` にするとクリック時のみ取得します。 |
| `antigravityQuota.warningThresholdPercent` | `number` | `20` | 警告アイコン（黄色）に切り替える残量しきい値（`1`〜`99`%）。 |
| `antigravityQuota.colorizeStatusBarIcon` | `boolean` | `true` | 残量低下・枯渇時にステータスバーアイコンの色を変更するかどうか。 |
| `antigravityQuota.defaultViewMode` | `string` | `"grouped"` | QuickPick 初期表示モード（`"grouped"`: 共有プールまとめ表示 / `"individual"`: 全モデル個別表示）。 |

## コマンド

- `Antigravity Quota: モデル残量と復活時間を表示` (`antigravityQuota.showQuickPick`)
- `Antigravity Quota: 残量情報を今すぐ更新` (`antigravityQuota.refresh`)

## 開発・検証コマンド

```bash
npm run lint       # ESLint による静的解析
npm run typecheck  # TypeScript 型チェック (strict)
npm run test       # Vitest 単体テスト実行
npm run build      # esbuild による dist/extension.js バンドル
npm run package    # @vscode/vsce による .vsix パッケージ生成
```

## トラブルシューティング

- **「実行中の Antigravity Language Server が見つかりませんでした」と表示される場合**:
  - Antigravity IDE にログイン済みか、エージェント機能が有効になっているか確認してください。
  - QuickPick 内のエラー行、または右上の更新（リフレッシュ）ボタンをクリックするとエンドポイントキャッシュをクリアして再検出します。

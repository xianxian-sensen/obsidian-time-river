# 发布清单

按顺序做，做完就能进 Obsidian 官方市场。带 `TODO` 的地方必须换成你自己的。

## 1. 先把三处 TODO 换掉

| 文件 | 位置 | 换成 |
| --- | --- | --- |
| `manifest.json` | `author` | 你的 GitHub 用户名 |
| `manifest.json` | `authorUrl` | `https://github.com/你的用户名` |
| `LICENSE` | `Copyright (c) 2026 ...` | 你的名字或 ID |

作者名想用网名就用网名，别用真名。

## 2. 建仓库

在 GitHub 上新建 **`obsidian-time-river`**，不要勾 README / .gitignore / license（本地已经有了）。

然后本地（或手机上）：

```bash
cd obsidian-time-river
git init
git add .
git commit -m "feat: initial release of Time River"
git branch -M main
git remote add origin https://github.com/你的用户名/obsidian-time-river.git
git push -u origin main
```

推之前先 `git status` 看一眼，**确认 `data.json` 不在里面**。那个文件里有你的日记路径和正在跑的记录。

## 3. 打第一个版本

版本号三处必须一致：

- `manifest.json` 的 `version`
- `versions.json` 的键
- git tag

```bash
git tag -a 0.5.0 -m "0.5.0"
git push origin 0.5.0
```

推送 tag 后 GitHub Actions 会自动建 release，并把 `main.js`、`manifest.json`、`styles.css` 三个文件挂上去。去 Actions 页看它跑绿；跑红了就是 tag 和 manifest 版本不一致。

官方只认 release 里挂的这三个文件，源码本身随便你怎么放。

## 4. 提 PR 进市场

1. Fork `obsidianmd/obsidian-releases`
2. 编辑 `community-plugins.json`，在数组末尾加一条：

```json
{
  "id": "time-river",
  "name": "Time River",
  "author": "你的用户名",
  "description": "A one-tap time tracker for your daily note, modeled after aTimeLogger.",
  "repo": "你的用户名/obsidian-time-river"
}
```

3. 提 PR，标题用 `Add plugin: Time River`

## 5. 审核常见被打回的地方

- **id 跟别人重名**：`time-river` 目前没人用，但如果被打回，改 id 时要同步改 `manifest.json`、文件夹名、`VIEW_TYPE`、`PROTOCOL` 里的字符串。
- **description 末尾有句号**：官方要求描述不带结尾标点。
- **minAppVersion 写低了**：现在写 `1.4.0`。用到了 `vault.process`，低的版本没有。
- **发版后忘了改 versions.json**：每次发新版本，加一行 `"新版本号": "minAppVersion"`。
- **截图**：README 里建议放一张面板截图（手机竖屏最好看），现在还没放。

## 6. 发版之后

改完代码 → 改 `manifest.json` 的 version → 改 `versions.json` → 提交 → 打同号 tag → 推。用户那边 Obsidian 会自动提示更新。

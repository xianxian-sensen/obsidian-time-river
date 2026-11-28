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

## 4. 提交到官方目录

**注意：官方已经不用提 PR 了。** `obsidianmd/obsidian-releases` 现在关闭了 Pull Request（试过，API 直接 404），改成了网站提交。

1. 打开 [community.obsidian.md](https://community.obsidian.md)，用 Obsidian 账号登录
2. 在个人资料里绑定 GitHub 账号（用来证明仓库是你的）
3. 选 Add plugin，仓库填 `xianxian-sensen/obsidian-time-river`

会自动跑一轮检查，有问题会直接告诉你哪里要改。

## 5. 审核常见被打回的地方

- **id 重名**：`time-river` 目前没人用；改 id 要同步改 `manifest.json`、`versions.json`、`README`。
- **description 结尾不能有句号**：已经去掉了。
- **minAppVersion 写低了**：现在 1.4.0，因为用了 `vault.process`。
- **发版后忘了改 versions.json**：每次发新版本，加一行 `"新版本号": "minAppVersion"`。
- **README 没有截图**：建议放一张手机竖屏的面板截图，过审更快。

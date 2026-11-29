# Time River

A one-tap time tracker for your daily note, modeled after **aTimeLogger**.

Type what you're doing, hit enter, and Time River starts the clock. When you switch
to the next thing, the finished segment is written into your daily note as one plain
line of text — no forms, no timestamps to compute by hand.

```markdown
#### 🌊 河流
- @7:43-8:05  Morning routine
- @8:54-9:15  Emails
- @10:00-11:30  Deep work
```

Your data stays as **plain Markdown**. No database, no sync service, no lock-in —
if you ever uninstall the plugin, the notes are still readable and editable.

## Features

- **Type to start.** No preset categories. Whatever you type becomes the activity name.
- **Automatic gap detection.** When there's an unrecorded stretch, the panel shows it;
  one tap opens a form to fill it in.
- **Editable timeline.** Every entry can be retimed, renamed, or deleted, with up to 10 steps of undo.
- **Pause and resume.** Pause closes the segment you've already done and keeps the name on deck; resuming starts a fresh segment, so paused time never inflates your total.
- **Forgiving parser.** `@ 19:20 - 19:50`, full-width colons (`19：20`), em dashes, and `-@8:54-9:15` are all understood. New lines are always written back in the canonical `@H:mm-H:mm` form, so editing an old line normalizes it once.
- **Report view.** A 24-hour colored timeline plus a donut chart of where the day went.
- **No categories, no setup.** Colors are derived from the text itself: the same words
  always get the same color, different words usually get different ones. Nothing to
  configure, no keyword lists to maintain.
- **Write-check.** A red banner appears if a write fails, plus a *Test write* command that
  writes and immediately removes a line, so you can verify the pipeline in five seconds.
- **Embeddable.** Put a ` ```river ` block in any note to get the panel inline.
- **URI entry point.** `obsidian://time-river?do=start&name=Reading&minutes=20` lets a
  shortcut, a script, or another app start a segment without opening the panel.

## Install

### Beta (available now)
Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and add
`xianxian-sensen/obsidian-time-river` as a beta plugin.

### From the community plugin store
Not submitted yet. If it ever lands there, this section will say so.

### Manually
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release.
2. Put them in `<your-vault>/.obsidian/plugins/time-river/`.
3. Reload Obsidian, then enable **Time River** in *Settings → Community plugins*.

## Usage

1. Open the panel from the ribbon icon (clock), or run **Time River: Open panel**.
2. Type what you're doing and press enter. The card at the top starts counting.
3. Type the next thing (or press **Stop**) — the previous segment is written to today's note.
4. Missed a stretch? The panel offers to fill the gap.

The plugin writes into a section of your daily note whose heading contains a keyword
(default `河流`, change it in settings if you prefer another word).
Path, date format, and the section keyword are all configurable.

## Settings

| Setting | Meaning |
| --- | --- |
| Daily note folder / format | Must match Obsidian's core *Daily notes* settings. |
| Section keyword | Any heading containing this word is treated as the timeline section. |
| New-note template | Path to the template used when the plugin has to create today's note, e.g. `模板/日记.md`. Leave empty to use Templater's folder template. Templater is used when available, so template JS actually runs. |
| Minimum seconds | Segments shorter than this are not written (switching merges them into the next one). |
| Gap prompt (minutes) | Show the gap banner when unrecorded time exceeds this. |

## Commands

- **Open panel**
- **Start / switch (type)** — quick input without opening the panel
- **Stop current**
- **Add a past segment**
- **Undo last action**
- **Test write** — writes a line and deletes it, to verify the pipeline

## Development

There is no build step: `main.js` is the plugin itself, written in plain CommonJS.
Edit it, copy the three files into a test vault, reload Obsidian.

## License

MIT — see [LICENSE](LICENSE).

---

## 中文

给 Obsidian 日记用的「一点就开始」计时器，界面照着 aTimeLogger 做的。

面板里直接打字，回车就开始计时；换下一件事时，上一段自动写进当天日记的
「河流」小节，一行纯文本，格式和你手写的一模一样：

```markdown
- @8:54-9:15  刷视频
```

- 没有预设分类，你打什么就是什么
- 忘了切换会提示空档，点一下就能补
- 每条都能改时间、改文字、删掉，撤销最多退 10 步
- 能暂停：暂停先把已经做完的那段记上，继续时另起一段，暂停的时间不算进总时长
- 手写格式很宽松（带空格、全角冒号、长破折号都认），但新写的行统一成 `@H:mm-H:mm`
- 报表页有 24 小时时间轴和环形图
- 颜色由文字本身算出来，同一个词永远同一个色，不用配任何词表
- 日记里写 ` ```river ` 可以内嵌面板

数据全是纯 Markdown，卸载插件也能读。

# Time River

A one-tap time tracker for your daily note, modeled after **aTimeLogger**.

Type what you're doing, hit enter, and Time River starts the clock. When you switch
to the next thing, the finished segment is written into your daily note as one plain
line of text — no forms, no timestamps to compute by hand.

```markdown
#### 🌊 河流
- @7:43-8:05  Morning routine 22m
- @8:54-9:15  Emails 21m
- @10:00-11:30  Deep work 1h30m
```

Your data stays as **plain Markdown**. No database, no sync service, no lock-in —
if you ever uninstall the plugin, the notes are still readable and editable.

## Features

- **Type to start.** No preset categories. Whatever you type becomes the activity name.
- **Forgot to hit start?** In the idle state, flip the *⏮ 从更早开始* toggle under the
  input, pick the time you actually started, then press start: the segment begins already
  counting from that moment and keeps running. It only clamps to the start of the day; if
  it overlaps the previous entry the notice tells you by how many minutes.
- **Automatic gap detection.** When there's an unrecorded stretch, the panel shows it;
  one tap opens a form to fill it in.
- **Editable timeline.** Every entry can be retimed, renamed, or deleted, with up to 10 steps of undo.
- **Pause and resume.** Pause closes the segment you've already done and keeps the name on deck; resuming starts a fresh segment, so paused time never inflates your total.
- **Real duration at the end of a line.** If a session was paused somewhere else (an imported focus log, say), the start–end span is longer than the time you actually worked. Append the real length to the end of that line — `40m`, `40分`, `1h40m`, `1.5h` — and every total, bar and legend uses it instead of the span. The plugin also puts one on every new line it writes (equal to that line's span), so new and imported lines look the same; lines without it behave exactly as before.
- **Forgiving parser.** `@ 19:20 - 19:50`, full-width colons (`19：20`), em dashes, and `-@8:54-9:15` are all understood. New lines are always written back in the canonical `@H:mm-H:mm` form, so editing an old line normalizes it once.
- **Pomodoro.** A third tab holds a circular countdown with short and long breaks,
  pause/skip, a per-day count, and a list of the ones you've finished today. Lengths are your own: a grid of
  common durations (15 / 25 / 40 / 60 by default) — tap one to pick it, long-press it to
  change or delete, tap **+** to add another. Starting a pomodoro starts the river segment
  too, so a finished one lands in the diary as exactly one line. It rings (a short
  two-note chime plus a vibration on mobile) and counts down from timestamps, so locking
  the phone or leaving Obsidian doesn't drift it. If you're away when a pomodoro ends,
  the segment is closed at its end time instead of when you come back — the gap doesn't
  get counted as work.
- **Light on battery.** The panel only redraws when the data actually changes; daily notes
  are cached until their file mtime moves; the 1 s pomodoro tick and the 60 s refresh tick
  only exist while a pomodoro or a panel is open. Nothing runs in the background otherwise.
- **Month view.** Flip the report tab to 月: a month calendar where each day is a
  stacked bar of that day's activities (height = how long, colours = what), tap any day
  to open its detail, and a legend of where the month went. Only reads what it needs and
  caches by file mtime.
- **Report view, today or any past day.** A 24-hour colored timeline plus a donut chart
  of where the day went. `‹` `›` walk back through earlier days (and *back to today*
  jumps home): that day's timeline, the pomodoros you finished, and a list of its
  segments; tap a row to open that day's note. Reading the past never creates a note or
  edits old lines, and the day you stopped on is remembered.
- **No categories, no setup.** Colors are derived from the text itself: the same words
  always get the same color, different words usually get different ones. Nothing to
  configure, no keyword lists to maintain.
- **Write-check.** A red banner appears if a write fails, plus a *Test write* command that
  writes and immediately removes a line, so you can verify the pipeline in five seconds.
- **Embeddable.** Put a ` ```river ` block in any note to get the panel inline.
- **URI entry point.** `obsidian://time-river?do=start&name=Reading&minutes=20` lets a
  shortcut, a script, or another app start a segment without opening the panel.
  `obsidian://time-river?do=pomo&name=Writing&minutes=40` opens the panel and starts a
  pomodoro of that length (omit `minutes` to use the selected tile).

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
| Common pomodoro lengths | Comma-separated minutes; they become the tiles on the focus tab. Defaults `15, 25, 40, 60`. Long-press a tile to edit it. |
| Short / long break | Minutes per break. Defaults 5 / 15. |
| Pomodoros per long break | Default 4. |
| Link a pomodoro with its segment | On by default: pause / skip / stop / finishing a pomodoro also pauses or ends the matching segment, and stopping it from the timer tab stops the pomodoro too. One pomodoro ends up as one line in the diary. Turn it off to keep the two independent. |

## Commands

- **Open panel**
- **Start / switch (type)** — quick input without opening the panel
- **Stop current**
- **Pomodoro** — opens the focus tab
- **History** — opens the report tab to walk back through days
- **Add a past segment**
- **Undo last action**
- **Test write** — writes a line and deletes it, to verify the pipeline

## Changelog

**1.0.0 — 2026-11-29 16:25** (first stable release, published as [release 1.0.0](https://github.com/xianxian-sensen/obsidian-time-river/releases/tag/1.0.0))

- The ribbon label and the URI error notice now say **Time River** instead of 河流打点, matching the plugin name.
- Everything below is unchanged and stable: what 0.8.2 shipped is what 1.0.0 ships.

**0.8.2 — 2026-11-29** (folds in 0.8.0 and 0.8.1, which were never released on their own)

- Month view on the report tab: a month calendar where each day is a stacked bar of that day's activities; tap a day for its detail.
- Real duration at the end of a line (`40m`, `1h40m`): totals, bars and the legend use it instead of the start–end span.
- Every new line the plugin writes now carries its duration (`40m`), so paused segments count as the time actually worked.

**0.7.6 — 2026-11-29**

- Faster: one merged refresh, fingerprint-based skipping of unchanged redraws, mtime caching for daily notes, timers only while a panel or pomodoro is open.

**0.7.1 — 2026-11-29**

- Walk back through past days from the report tab; history is read-only, and the last day you looked at is remembered.

**0.7.0 — 2026-11-29**

- Pomodoro tab: circular countdown, short/long breaks, pause and skip, per-day count, custom durations, linked to the river segment.

**0.6.5**

- New daily notes are created through Templater, so the template actually runs.

**0.6.4**

- A segment is written to the day it started, even across midnight; the panel refreshes every 60 s without losing your scroll position.

**0.6.3**

- The stale-session threshold was lowered to 4 hours.

**0.6.2**

- Dropped the merging of adjacent segments with the same name.

**0.6.1**

- Moved the quote below the date bar so it is visible.

**0.6.0**

- Tolerant parsing, pause/resume, undo (10 steps), the stale-session prompt, and the first unit tests.

**0.5.1**

- A quiet quote at the bottom of the panel.

**0.5.0 — 2026-11-28**

- First release: type to start, plain-text segments, colors derived from the text hash, embedded ```river block, URI entry point.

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
- @8:54-9:15  刷视频 21m
```

- 没有预设分类，你打什么就是什么
- 忘了切换会提示空档，点一下就能补
- 每条都能改时间、改文字、删掉，撤销最多退 10 步
- 能暂停：暂停先把已经做完的那段记上，继续时另起一段，暂停的时间不算进总时长
- **行尾可以写真实时长**：在别处暂停过的记录（比如导进来的专注记录），开始结束的跨度比
  真正专注的时间长；在这种行的末尾补一段时长——`40m`、`40分`、`1h40m`、`1.5h`——总时长、
  彩条和图例就按它算，不再用跨度。插件自己写的新行也一律带上（等于这段的跨度），老的手写行不写也没影响
- 手写格式很宽松（带空格、全角冒号、长破折号都认），但新写的行统一成 `@H:mm-H:mm`
- **忘了点开始？** 空闲时输入框下面有个「⏮ 从更早开始」开关，打开后选真正的开始时间，
  再按开始：这一段就从那一刻算起并接着走；最早只能到当天 0 点，和上一段重叠时会提示
- **番茄钟**：第三个页签，圆环倒计时，支持长休息、暂停、跳过；一个番茄走完会在日记里
  刚好落一行，页面下面还列着今天收掉的番茄，每天记着你打了几个。番茄和那段河流是联动的：
  暂停、跳过、放弃都会同步到计时页，反过来在计时页结束那段，番茄也会跟着停。时长自己定：常用时间排成一块块（默认 15/25/40/60），
  点一下选中，长按改掉或删掉，按「＋」再加一个。锁屏或退出 Obsidian 也不会走偏，因为剩余
  时间是按时间戳算的，回来接着走；到点你没回来时，那一段按到点时间收，空档不算进工作。
  结束会响两声、手机震一下
- **月视图**：报表页切「月」，一个月的日历里每天一根堆叠彩条（高=当天多久，色=做了什么），
  点哪天就看哪天详情，下面还有这个月的图例
- **不费电**：数据没变就不重绘，当天日记按文件修改时间缓存，1 秒的番茄检查和 60 秒的刷新
  只在开着番茄或面板时才存在；不看它的时候什么都不跑
- 报表页有 24 小时时间轴和环形图，用「‹ ›」一天天往回翻就能看往日：那天的河流、环形图、
  收掉的番茄和做过的每一段都在，点一行跳到那天的日记（翻旧日子不会新建或改坏旧行）
- 颜色由文字本身算出来，同一个词永远同一个色，不用配任何词表
- 日记里写 ` ```river ` 可以内嵌面板

数据全是纯 Markdown，卸载插件也能读。

## 更新记录

**1.0.0 — 2026-11-29 16:25**（首个正式版，发布记录见 [release 1.0.0](https://github.com/xianxian-sensen/obsidian-time-river/releases/tag/1.0.0)）

- 列表里露出的「河流打点」改成插件名 **Time River**（ribbon 标题、URI 失败提示）。
- 下面各版的内容都保持不变；0.8.2 是什么样，1.0.0 就是什么样。

**0.8.2 — 2026-11-29**（0.8.0、0.8.1 没有单独发版，一起在这个版本里）

- 报表页新增月视图：一个月历，每天一根堆叠彩条，点哪天看那天详情。
- 行尾可以写真实时长（`40m`、`1h40m`），总时长、彩条和图例按它算，不再用开始到结束的跨度。
- 插件新写的每一行都带上自己的时长（等于这段的跨度），暂停过的记录不再把暂停时间算进总时长。

**0.7.6 — 2026-11-29**

- 变快：合并刷新、数据没变就跳过重建、当天日记按文件修改时间缓存、定时器只在开着面板或番茄时存在。

**0.7.1 — 2026-11-29**

- 报表页能用「‹ ›」一天天往回翻，只读，翻到哪天会记住。

**0.7.0 — 2026-11-29**

- 番茄钟：圆环倒计时、长短休息、暂停跳过、每日番茄数、自定义时长，并且和那一段河流联动。

**0.6.5**

- 新建当天日记走 Templater，模板里的脚本真的会跑。

**0.6.4**

- 一段计时写到它开始的那一天（跨零点也对）；面板每 60 秒刷新，滚动位置不丢。

**0.6.3**

- 超时未收的提醒阈值改到 4 小时。

**0.6.2**

- 去掉相邻同名段落的自动合并。

**0.6.1**

- 面板底部那句引文移到日期栏下面，不再被挡住。

**0.6.0**

- 宽松解析、暂停/继续、撤销 10 步、超时询问，以及第一批单元测试。

**0.5.1**

- 面板底部加一句安静的引文。

**0.5.0 — 2026-11-28**

- 第一个版本：打字即开始、一行纯文本、颜色由文字哈希算出、` ```river ` 内嵌块、URI 入口。


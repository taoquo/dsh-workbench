# 设计边界

DSH Workbench 的面板嵌在 DSH 宿主里运行，不自带配色与字体。品牌在门口，不在屋里：
标记、官网与文档用 taoque 家族的语言（见 `site/`），面板本身用宿主的。

## 来自宿主

| 项 | 宿主令牌 | 面板里的名字 |
|---|---|---|
| 表面 | `--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-module-platform` | `--wb-canvas`、`--wb-surface`、`--wb-surface-2` |
| 文字 | `--dsw-alias-label-primary` / `-secondary` / `-tertiary` | `--wb-ink`、`--wb-ink-soft`、`--wb-ink-faint` |
| 细线 | `--dsw-alias-border-l2`、`--dsw-alias-border-l4` | `--wb-line`、`--wb-line-strong` |
| 强调与链接 | `--dsw-alias-state-business-primary`、`--dsw-alias-link` | `--wb-accent`、`--wb-accent-text` |
| 状态色 | `--dsw-alias-state-*-primary`、`--dsw-alias-state-warn-label` | `--wb-st-*`、`--wb-ok`、`--wb-warn`、`--wb-danger` |
| 焦点环 | `--dsw-focus-ring-color`、`--dsw-focus-ring-width` | 直接用 |
| 圆角 | `--dsw-radius-xs` / `-sm` / `-md` / `-lg` / `-panel` | 直接用 |
| 字体 | `--dsw-font-family` | 直接用，面板不声明字体栈 |
| 滚动条 | 宿主的滚动条皮肤 | 不声明 `scrollbar-width` / `scrollbar-color` |

浅色与深色都由宿主解析：面板默认「跟随系统」；在设置里固定浅色或深色，是在 `.wb-root` 上重新声明
这些宿主令牌。每个 `var()` 的第二个值是宿主没有主题插件时的浅色回退。

位置：`client/src/200-styles.js` 开头 `.wb-root` 的别名表。

## 面板自己遵守的

- **结构**：卡片与列表靠细线定位，不靠阴影（家族 K9）；浮层才允许真实投影（K10）。
- **标记**：面板里不画家族标记。标记只在官网、分享卡与文档里出现。
- **文字**：界面文案中英双语，跟随宿主语言。
- **截图**：官网与文档里的面板截图来自合成场景，不含真实任务。

## 不做的

- 不在面板里使用家族色（纸色、朱红）或家族衬线。
- 不新增彩色、字体栈或标记几何。

## 出处

- 家族内核：`taoque/references/kernel.md`（K9、K10，以及已登记的偏离「品牌在门口，不在屋里」）
- 家族登记：`taoque/tokens.json` 的 `surfaces.workbench`、`mark.products.workbench`

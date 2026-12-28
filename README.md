# dsh-progressive-skills

面向 **DeepSeek Harness (`DSH >=0.4.0-alpha.1 <0.5.0`)** 的**按需工具门控（`tool_search`）+ 大 Skill 章节/资源渐进读取**插件。

> **English Summary**: On-demand tool-group gating (`tool_search`) and section/resource progressive reading (`skill_search`, `skill_load`, `skill_resource`) for DeepSeek Harness `>=0.4.0-alpha.1 <0.5.0`, plus an optional fallback publisher (`globalSkills`) for presets without a default-roots filesystem skill provider or native `skill` tool.

## 核心定位

- **首轮隐藏重型工具组**：将大组工具 schema 从 Agent 初始工具列表中移出，仅在需要时通过 `tool_search` 按组或精确工具名在下一模型步激活，减少初始上下文开销。
- **长 Skill 切片与附件读取**：在原生 `skill` 工具之上补充 `skill_search`、`skill_load(name, section)`（`*` 列目录，按标题/子串/序号取单节）和 `skill_resource(name, file)`（严格限制在技能目录内）。
- **与原生能力互补**：技能目录发现与开关管理交给 DSH 原生能力 / 项目级 `.dsh/skills/` / 技能管理 UI；`globalSkills` 默认留空，仅在缺少默认根目录 provider 或原生 `skill` 工具的预设上按需兜底。

## 默认工具分组

| 分组 | 前缀 | 说明 |
| --- | --- | --- |
| `univer-office` | `univer_` | 读写 `.univer` 与导入导出 Office |
| `firmware` | `stm32_`, `esp32_`, `firmware_` | STM32 / ESP32 固件工程、编译、烧录与调试 |
| `task-board` | `task_board_` | 任务看板管理与调度 |
| `office-mcp` | `mcp__powerpoint__`, `mcp__pptcom__`, `mcp__pptnet__`, `mcp__word__` | 本地 Word / PowerPoint MCP 工具 |

## 安装

从 GitHub 直接安装：

```bash
dsh plugin --profile desktop add github:ruomeng260/dsh-progressive-skills
```

或本地链接开发安装：

```bash
dsh plugin --profile desktop add link:<REPO_DIR>
```

## 自定义配置（在 profile 的 `cordis.patch.yml` 中覆盖）

```yaml
- id: progressive-skills
  config:
    skillTools: true
    toolSearch: true
    searchResults: 8
    globalSkills: []
    groups:
      - name: univer-office
        hint: 读写 .univer 文档、表格、演示、数据库、看板，导入导出 Office 文件
        prefixes: [ univer_ ]
```

详细说明见 [docs/DETAIL.md](./docs/DETAIL.md)。

## 测试

```powershell
Set-Location '<REPO_DIR>'
$env:DSH_INSTALL_DIR = '<DSH_INSTALL_DIR>/resources/app.asar'
$env:ELECTRON_RUN_AS_NODE = '1'
$dshTestExe = '<DSH_INSTALL_DIR>/<DSH_EXECUTABLE>'
& $dshTestExe (Join-Path $PWD 'test/selftest.mjs') | Out-Host
& $dshTestExe (Join-Path $PWD 'test/tool-search.mjs') | Out-Host
& $dshTestExe (Join-Path $PWD 'test/global-skills.mjs') | Out-Host
```

## License

MIT — see [LICENSE](./LICENSE).

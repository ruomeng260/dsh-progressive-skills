# 按需工具门控与大技能章节读取（v2.0.0）

适用宿主：`DSH 0.4.0-alpha.1`（`<0.5.0`）。

## 应用定位与边界分工

本插件聚焦两项与 DSH 原生能力互补的增强，不再充当“全局技能管理器”：

1. **按需工具门控（`tool_search`）**：首轮将重型工具组从 Agent 的可见工具集中隐藏，节省初始 schema token；任务需要时通过 `tool_search` 按组或精确工具名在下一模型步激活。
2. **大 Skill 渐进式章节与资源读取**：在原生 `skill` 工具之上补充 `skill_search`、`skill_load(name, section)` 与 `skill_resource(name, file)`，支持按目录/章节切片读取长文档与读取技能附件。

与现有能力的边界：
- **技能发现与目录管理**：交由 DSH 原生 skill 注册表、项目级 `.dsh/skills/` 分区和技能管理面板负责。
- **`globalSkills` 兜底**：默认留空；当你在自己的 profile `cordis.patch.yml` 中配置 `globalSkills` 时，仅在预设缺少默认根目录 `filesystem` provider 或原生 `skill` 工具时补发。

## 默认按需工具组

| 分组 | 前缀 | 说明 |
| --- | --- | --- |
| `univer-office` | `univer_` | 读写 `.univer` 文档、表格、演示、数据库、看板，导入导出 Office 文件 |
| `firmware` | `stm32_`, `esp32_`, `firmware_` | STM32 / ESP32 固件工程、`.ioc` 配置、编译、烧录、调试与观测 |
| `task-board` | `task_board_` | 任务看板创建、查询、状态更新、定时执行与依赖管理 |
| `office-mcp` | `mcp__powerpoint__`, `mcp__pptcom__`, `mcp__pptnet__`, `mcp__word__` | 本地 Word / PowerPoint MCP 办公工具组 |

> 注：自带按需加载器的插件（如 `dsh-chrome-use`）或自管视图工具的插件（如 `dsh-mnemon`）无需纳入隐藏分组。

## 模型工具

| 工具 | 行为 |
| --- | --- |
| `tool_search(query, activate?, group?)` | 自然语言查询激活得分最高的一组，精确工具名仅激活该项，`activate: false` 预览 |
| `skill_search(query, limit?)` | 在当前原生目录已公布的技能中查找，返回完整描述与适用条件 |
| `skill_load(name, section?)` | 省略 `section` 读全文，`*` 取目录，标题/唯一子串/序号读对应节及其子节 |
| `skill_resource(name, file, maxBytes?)` | 列出技能资源目录或读取文件，默认上限 48 KiB，严格限制在技能目录内 |

当某 Agent 没有原生 `skill` 工具时，插件自动通过 `agent.ctx.tools.restrict({ deny })` 隐藏 `skill_search` / `skill_load` / `skill_resource`，待 `skill` 挂载后自动恢复；卸载插件时释放全部限制。

## 0.4.0-alpha.1 兼容改动摘要

- `index.js`：移除已废弃的 `ctx.tools.executable(...)` 与 `ctx.tools.register(tool, { when })`，改用 `ctx.tools.getRegistration('skill', exec.agent)` 与 scoped `restrict({ deny })`。
- `lib/tool-search.js`：将 `ctx.tools.registered(...)` 替换为 `ctx.tools.getRegistration(...)`。
- `lib/global-skills.js`：将 `ctx.tools.get('skill', ...)` 替换为 `ctx.tools.getRegistration('skill', ...)`；去重条件扩展为检测任意非自身 `includeDefaultRoots === true` 的 provider，避免重复发布 `home/skills` 产生 warn。

## 运行测试

使用本机 DSH 运行时（Electron-as-node）执行测试，不连接模型服务、无需 API 凭据：

```powershell
Set-Location '<REPO_DIR>'
$env:DSH_INSTALL_DIR = '<DSH_INSTALL_DIR>/resources/app.asar'
$env:ELECTRON_RUN_AS_NODE = '1'
$dshTestExe = '<DSH_INSTALL_DIR>/<DSH_EXECUTABLE>'
& $dshTestExe (Join-Path $PWD 'test/selftest.mjs') | Out-Host
& $dshTestExe (Join-Path $PWD 'test/tool-search.mjs') | Out-Host
& $dshTestExe (Join-Path $PWD 'test/global-skills.mjs') | Out-Host
```
